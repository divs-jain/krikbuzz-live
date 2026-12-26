// The simulator: bowls the demo match forever, one ball about every 2.5 seconds.
//
// How it works:
//   - Each innings is generated in advance and saved in planned_balls (private).
//   - "Bowling" a ball = copying the next planned ball into balls (public).
//   - Only the server holding the lease bowls (see store.acquireLease).
//   - Handover: a newly started server asks the leader once to hand over. The leader sees the
//     request in the reply to its next save, hands the lease over and goes back to waiting.
//     The new server bowls the next ball on time. Backups: the SIGTERM release, and taking
//     over after leaseTimeoutMs without a saved ball.
//   - The leader keeps ALL stored balls (up to keepRuns loops) and the upcoming planned balls
//     in memory. It loads them once when it takes the lead; after an error it reads only
//     what is new. Replays and the scoreboard are served from this memory.
//   - Timer balls and admin "bowl" requests go through one queue, so they never run together.

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as store from './store.js';
import { generateInnings } from '../cricket/generate.js';
import { getTeam } from '../../../shared/cricket/teams.js';
import { toPublicBall, toPlannedRow } from '../matches/ballJson.js';
import { buildMatchView, loopResult } from '../../../shared/matchView.js';
import { matchInfo } from '../matches/view.js';

export const DEFAULT_MS_PER_BALL = 2500;

// The innings that comes after { run_no, innings }: innings 2, or innings 1 of the next loop.
function followingInnings(position) {
  return position.innings === 1
    ? { runNo: position.run_no, innings: 2 }
    : { runNo: position.run_no + 1, innings: 1 };
}

// Events (EventEmitter): 'ball' after each new ball is saved, 'lead' when this server takes the
// lead, 'planned' when an innings has been planned.
export class Simulator extends EventEmitter {
  constructor({
    db,
    matchId,
    random = Math.random,
    msPerBall = DEFAULT_MS_PER_BALL,
    retryMs = 500, // wait after a failed ball before trying the same ball again
    leaseTimeoutMs = 10_000, // take over from a leader that saved no ball for this long
    acquireEveryMs = 1000, // how often a waiting server tries to take the lead
    handoverPollMs = 200, // how often it tries while its handover request is waiting
    handoverFreshMs = 30_000, // a handover request older than this is ignored
    speedResetMs = 120_000, // a faster speed set by the admin lasts this long
    keepRuns = 10, // loops of balls to keep (about 590 balls, 25 minutes, 290 KB): small, so replays are fast
    log = console,
  }) {
    super();
    Object.assign(this, {
      db, matchId, random, retryMs, leaseTimeoutMs, acquireEveryMs, handoverPollMs, handoverFreshMs,
      speedResetMs, keepRuns, log,
    });
    this.baseMsPerBall = msPerBall;
    this.owner = randomUUID(); // this server's name in the lease table
    this.running = false; // true between start() and stop()
    this.isLeader = false; // true while we hold the lease
    this.needsReload = true; // memory must be (re)loaded from the database
    this.queue = Promise.resolve(); // the one-at-a-time queue for bowling
    this.timer = null;
    this.speed = null; // { msPerBall, until } while an admin speed is active
    this.startupDone = false; // the handover request happens once, at the first standby tick
    this.handoverAskedAt = null; // Date.now() when our handover request was stored
    this.acquired = null; // { dbNow, localMs } from the last time we took the lead
    this.clearMemory();
  }

  clearMemory() {
    this.match = null;
    this.balls = []; // every stored ball (public objects), oldest first
    this.ballsLoaded = false; // false: the next reload loads all stored balls
    this.upcoming = []; // planned rows not yet bowled, in order
    this.lastPlanned = null; // the last planned row (which innings is planned furthest ahead)
    this.view = null; // cached scoreboard, rebuilt after each new ball
  }

  // ── Starting and stopping ────────────────────────────────────────────────

  // Start waiting for the lead; once we have it, bowl forever.
  start() {
    this.running = true;
    this.scheduleStandby(0);
  }

  // Start bowling now (we must already be the leader). Used by start() and by tests.
  startTimer() {
    this.running = true;
    this.scheduleBowl(0);
  }

  stopTimer() {
    this.running = false;
    clearTimeout(this.timer);
  }

  // Stop bowling. By default, also give up the lease so another server can take over at once.
  async stop({ release = true } = {}) {
    this.stopTimer();
    await this.queue; // let a ball that is being saved finish
    if (release && this.isLeader) {
      try {
        await store.releaseLease(this.db, this.matchId, this.owner);
        this.log.info('Simulator: released the lead');
      } catch (err) {
        this.log.error(`Simulator: could not release the lead: ${err.message}`);
      }
    }
    this.isLeader = false;
  }

  // ── Taking the lead ──────────────────────────────────────────────────────

  // Tries to take the lease. On success, loads everything from the database.
  async tryAcquire() {
    const got = await store.acquireLease(this.db, this.matchId, this.owner, this.leaseTimeoutMs);
    if (!got) return false;
    const newLeader = !this.isLeader;
    if (newLeader) {
      // Newly the leader: anything in memory may be out of date, so load it all again.
      this.log.info('Simulator: took the lead');
      this.clearMemory();
    }
    this.isLeader = true;
    this.needsReload = true;
    this.handoverAskedAt = null;
    this.acquired = { dbNow: got.dbNow, localMs: Date.now() };
    await this.reload();
    if (newLeader) this.emit('lead');
    return true;
  }

  // How long to wait before our first ball, so it comes msPerBall after the last saved ball.
  // Both times are from the database clock. After a crash the last ball is old: bowl at once.
  firstBallDelay() {
    const lastBall = this.balls.at(-1);
    if (!lastBall || !this.acquired) return 0;
    const sinceLastBall = this.acquired.dbNow - lastBall.bowledAt + (Date.now() - this.acquired.localMs);
    return Math.max(0, this.msPerBall() - sinceLastBall);
  }

  // While our handover request is waiting, check often so we can bowl the next ball on time.
  standbyDelay() {
    const waiting = this.handoverAskedAt !== null && Date.now() - this.handoverAskedAt < this.handoverFreshMs;
    return waiting ? this.handoverPollMs : this.acquireEveryMs;
  }

  scheduleStandby(delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.standbyTick(), delay);
  }

  async standbyTick() {
    if (!this.running) return;
    let got = false;
    try {
      got = await this.tryAcquire();
      // Only once, at startup: if another server leads, ask it to hand over. A server that has
      // handed over (or started as leader) never asks again, so the lead can't bounce back and forth.
      if (!got && !this.startupDone) {
        if (await store.requestHandover(this.db, this.matchId, this.owner, this.handoverFreshMs)) {
          this.handoverAskedAt = Date.now();
          this.log.info('Simulator: asked the current leader to hand over');
        }
      }
    } catch (err) {
      this.log.error(`Simulator: could not take the lead: ${err.message}`);
    }
    this.startupDone = true;
    if (!this.running) return;
    if (got) this.scheduleBowl(this.firstBallDelay());
    else this.scheduleStandby(this.standbyDelay());
  }

  loseLead() {
    this.log.info('Simulator: another server has the lead, stopping');
    this.isLeader = false;
    this.needsReload = true;
    this.clearMemory();
  }

  // ── The timer ────────────────────────────────────────────────────────────

  scheduleBowl(delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.bowlTick(), delay);
  }

  async bowlTick() {
    if (!this.running) return;
    const started = Date.now();
    const ball = await this.bowlNow();
    if (!this.running) return;

    if (!this.isLeader) {
      this.scheduleStandby(this.acquireEveryMs); // lost the lead: wait to take it again
      return;
    }
    // Success: wait the rest of the interval. Failure: try the same ball again soon.
    const wait = ball ? this.msPerBall() - (Date.now() - started) : this.retryMs;
    this.scheduleBowl(Math.max(0, wait));
  }

  msPerBall() {
    if (this.speed && Date.now() < this.speed.until) return this.speed.msPerBall;
    this.speed = null; // expired: back to normal
    return this.baseMsPerBall;
  }

  // Admin: bowl faster for a while (the route checks the allowed range).
  setSpeed(msPerBall) {
    this.speed = { msPerBall, until: Date.now() + this.speedResetMs };
    return { msPerBall, resetsAt: new Date(this.speed.until).toISOString() };
  }

  // ── Bowling ──────────────────────────────────────────────────────────────

  // Bowl the next ball. Timer and admin both call this. The queue makes calls run one
  // after another: each call waits for the previous one to finish.
  // Resolves to the new public ball, or null if no ball was bowled.
  bowlNow() {
    const result = this.queue.then(() => this.bowlOnce());
    this.queue = result.catch(() => {}); // a failed call must not block the queue
    return result;
  }

  async bowlOnce() {
    if (!this.isLeader) return null;
    try {
      if (this.needsReload) await this.reload();
      if (this.upcoming.length === 0) await this.planNextInnings();

      const next = this.upcoming[0];
      if (next.ball_index === 0) await this.prepareInnings(next);

      const { leased, saved, handoverTo } = await store.saveBall(
        this.db, this.matchId, this.owner, next, this.handoverFreshMs
      );
      if (!leased) {
        this.loseLead(); // another server owns the lease now: stop bowling
        return null;
      }
      if (!saved) {
        // We still lead, but this ball was already saved (by an older copy of us, or a test).
        // Not a new ball: reload to find the real next ball.
        this.needsReload = true;
        return null;
      }

      this.upcoming.shift();
      const ball = toPublicBall({ ...next, ...saved });
      this.balls.push(ball);
      this.view = null;
      this.emit('ball', ball); // listeners (hub, scorer) only queue work: they never delay us
      if (handoverTo && handoverTo !== this.owner) await this.handOver(handoverTo);
      return ball;
    } catch (err) {
      this.log.error(`Simulator: ball failed, will retry the same ball: ${err.message}`);
      this.needsReload = true; // memory may be out of date: read the database next time
      return null;
    }
  }

  // A new server asked for the lead: give it the lease right after our ball, then wait.
  // Errors are caught here: the ball is already saved, so it must still count as bowled.
  async handOver(to) {
    try {
      if (await store.transferLease(this.db, this.matchId, this.owner, to)) {
        this.log.info('Simulator: handed the lead to a newly started server');
        this.isLeader = false;
        this.needsReload = true;
        this.clearMemory();
      }
    } catch (err) {
      this.log.error(`Simulator: handover failed, keeping the lead: ${err.message}`);
    }
  }

  // Before the first ball of an innings: plan the innings after it, so it is ready in time.
  // At the start of a loop, also delete loops older than keepRuns.
  async prepareInnings(next) {
    const planned = this.lastPlanned;
    if (planned.run_no === next.run_no && planned.innings === next.innings) {
      await this.planInnings(followingInnings(next));
    }
    if (next.innings === 1) {
      // Delete old loops from the database, then from memory.
      const firstRunToKeep = next.run_no - this.keepRuns + 1;
      await store.deleteOldRuns(this.db, this.matchId, firstRunToKeep);
      this.balls = this.balls.filter((b) => b.runNo >= firstRunToKeep);
    }
  }

  // Used when nothing is planned ahead (a new, empty database).
  async planNextInnings() {
    const position = this.lastPlanned ? followingInnings(this.lastPlanned) : { runNo: 1, innings: 1 };
    await this.planInnings(position);
  }

  async planInnings({ runNo, innings }) {
    // Teams take turns to bat first: team A in odd loops, team B in even loops.
    const [first, second] = runNo % 2 === 1
      ? [this.match.team_a, this.match.team_b]
      : [this.match.team_b, this.match.team_a];
    const batting = innings === 1 ? first : second;
    const bowling = innings === 1 ? second : first;
    // Innings 1 is fully planned before innings 2, so its final score is already known.
    const target = innings === 2 ? this.lastPlanned.score_runs + 1 : null;

    const { balls } = generateInnings({
      battingTeam: getTeam(batting),
      bowlingTeam: getTeam(bowling),
      target,
      maxLegalBalls: this.match.overs_per_innings * 6,
      random: this.random,
    });
    const rows = balls.map((b) => toPlannedRow(this.matchId, runNo, innings, b));

    const inserted = await store.insertPlan(this.db, rows);
    if (inserted !== rows.length) {
      // This innings was already planned (by another server). Use the saved plan instead.
      this.needsReload = true;
      throw new Error(`innings ${runNo}/${innings} was already planned`);
    }
    this.upcoming.push(...rows);
    this.lastPlanned = rows.at(-1);
    this.emit('planned', { runNo, innings }); // the commentary service may write lines for it
  }

  // Load what the leader keeps in memory. When we take the lead: every stored ball (once).
  // After an error: only balls newer than the ones in memory (we are the only writer).
  async reload() {
    this.view = null;
    this.match = await store.loadMatch(this.db, this.matchId);
    if (!this.match) throw new Error(`match ${this.matchId} not found`);

    if (!this.ballsLoaded) {
      this.balls = (await store.loadBallsSince(this.db, this.matchId, 0)).map(toPublicBall);
      this.ballsLoaded = true;
    } else {
      const newest = this.balls.at(-1)?.seq ?? 0;
      const newer = (await store.loadBallsSince(this.db, this.matchId, newest)).map(toPublicBall);
      this.balls.push(...newer);
    }

    const last = this.balls.at(-1);
    const position = last && { run_no: last.runNo, innings: last.innings, ball_index: last.ballIndex };
    this.upcoming = await store.loadUpcoming(this.db, this.matchId, position);
    this.lastPlanned = await store.loadLastPlanned(this.db, this.matchId);
    this.needsReload = false;
  }

  // The balls of the current loop: the end of this.balls with the same runNo as the last ball.
  loopBalls() {
    const last = this.balls.at(-1);
    if (!last) return [];
    let start = this.balls.length - 1;
    while (start > 0 && this.balls[start - 1].runNo === last.runNo) start -= 1;
    return this.balls.slice(start);
  }

  // ── Reading (for the routes) ─────────────────────────────────────────────

  // True when the in-memory data can answer requests.
  canServe() {
    return this.isLeader && !this.needsReload && this.match !== null;
  }

  getView() {
    if (!this.view) {
      const loop = this.loopBalls();
      const previous = loop.length ? this.balls.filter((b) => b.runNo === loop[0].runNo - 1) : [];
      this.view = buildMatchView(matchInfo(this.match), loop, loopResult(previous));
    }
    return this.view;
  }

  get oldestSeq() {
    return this.balls[0]?.seq ?? null;
  }

  // Every stored ball after `since`, from memory (call only when canServe() is true).
  getBallsSince(since) {
    // Walk back from the newest ball: a replay usually starts near the end.
    let start = this.balls.length;
    while (start > 0 && this.balls[start - 1].seq > since) start -= 1;
    return { balls: this.balls.slice(start), oldestSeq: this.oldestSeq };
  }
}
