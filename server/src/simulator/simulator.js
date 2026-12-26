// The simulator: bowls the demo match forever, one ball about every 2.5 seconds.
//
// How it works:
//   - Each innings is generated in advance and saved in planned_balls (private).
//   - "Bowling" a ball = copying the next planned ball into balls (public).
//   - Only the server holding the lease bowls (see store.acquireLease).
//   - The leader keeps the current loop's balls and the upcoming planned balls in memory.
//     It reads the database only when it takes the lead, or after an error.
//   - Timer balls and admin "bowl" requests go through one queue, so they never run together.

import { randomUUID } from 'node:crypto';
import * as store from './store.js';
import { generateInnings } from '../cricket/generate.js';
import { getTeam } from '../cricket/teams.js';
import { toPublicBall, toPlannedRow } from '../matches/ballJson.js';
import { buildMatchView, resultFromInningsEnds } from '../matches/view.js';

export const DEFAULT_MS_PER_BALL = 2500;

// The innings that comes after { run_no, innings }: innings 2, or innings 1 of the next loop.
function followingInnings(position) {
  return position.innings === 1
    ? { runNo: position.run_no, innings: 2 }
    : { runNo: position.run_no + 1, innings: 1 };
}

export class Simulator {
  constructor({
    db,
    matchId,
    random = Math.random,
    msPerBall = DEFAULT_MS_PER_BALL,
    retryMs = 500, // wait after a failed ball before trying the same ball again
    leaseTimeoutMs = 10_000, // take over from a leader that saved no ball for this long
    acquireEveryMs = 1000, // how often a waiting server tries to take the lead
    speedResetMs = 120_000, // a faster speed set by the admin lasts this long
    keepRuns = 40, // loops of balls to keep
    log = console,
  }) {
    Object.assign(this, { db, matchId, random, retryMs, leaseTimeoutMs, acquireEveryMs, speedResetMs, keepRuns, log });
    this.baseMsPerBall = msPerBall;
    this.owner = randomUUID(); // this server's name in the lease table
    this.running = false; // true between start() and stop()
    this.isLeader = false; // true while we hold the lease
    this.needsReload = true; // memory must be (re)loaded from the database
    this.queue = Promise.resolve(); // the one-at-a-time queue for bowling
    this.timer = null;
    this.speed = null; // { msPerBall, until } while an admin speed is active
    this.onBall = null; // step 4: called with every new ball, after it is saved
    this.clearMemory();
  }

  clearMemory() {
    this.match = null;
    this.loopBalls = []; // public balls of the current loop, oldest first
    this.upcoming = []; // planned rows not yet bowled, in order
    this.lastPlanned = null; // the last planned row (which innings is planned furthest ahead)
    this.previousResult = null;
    this.oldestSeq = null;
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
    if (!this.isLeader) this.log.info('Simulator: took the lead');
    this.isLeader = true;
    this.needsReload = true;
    await this.reload();
    return true;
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
    } catch (err) {
      this.log.error(`Simulator: could not take the lead: ${err.message}`);
    }
    if (!this.running) return;
    if (got) this.scheduleBowl(0);
    else this.scheduleStandby(this.acquireEveryMs);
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

      const saved = await store.saveBall(this.db, this.matchId, this.owner, next);
      if (!saved) {
        // Nothing was inserted: not a new ball. Find out why.
        await this.handleNotSaved();
        return null;
      }

      this.upcoming.shift();
      const ball = toPublicBall({ ...next, ...saved });
      if (ball.innings === 1 && ball.ballIndex === 0) {
        // A new loop starts: remember how the last one ended, then start a fresh list.
        this.previousResult = this.loopResult() ?? this.previousResult;
        this.loopBalls = [];
      }
      this.loopBalls.push(ball);
      if (this.oldestSeq === null) this.oldestSeq = ball.seq;
      this.view = null;
      this.onBall?.(ball);
      return ball;
    } catch (err) {
      this.log.error(`Simulator: ball failed, will retry the same ball: ${err.message}`);
      this.needsReload = true; // memory may be out of date: read the database next time
      return null;
    }
  }

  async handleNotSaved() {
    const owner = await store.loadLeaseOwner(this.db, this.matchId);
    if (owner !== this.owner) {
      this.loseLead();
    } else {
      // We still lead, so the ball was already saved (by an older copy of us, or a test).
      // Reload to find the real next ball.
      this.needsReload = true;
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
      this.oldestSeq = await store.deleteOldRuns(this.db, this.matchId, next.run_no - this.keepRuns + 1);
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
  }

  // Load everything the leader keeps in memory.
  async reload() {
    this.clearMemory();
    this.match = await store.loadMatch(this.db, this.matchId);
    if (!this.match) throw new Error(`match ${this.matchId} not found`);

    const last = await store.loadLastBall(this.db, this.matchId);
    if (last) {
      this.loopBalls = (await store.loadRunBalls(this.db, this.matchId, last.run_no)).map(toPublicBall);
      const ends = (await store.loadInningsEnds(this.db, this.matchId, last.run_no - 1)).map(toPublicBall);
      this.previousResult = resultFromInningsEnds(ends[0], ends[1]);
    }
    this.upcoming = await store.loadUpcoming(this.db, this.matchId, last);
    this.lastPlanned = await store.loadLastPlanned(this.db, this.matchId);
    this.oldestSeq = await store.loadOldestSeq(this.db, this.matchId);
    this.needsReload = false;
  }

  loopResult() {
    const first = this.loopBalls.filter((b) => b.innings === 1).at(-1);
    const second = this.loopBalls.filter((b) => b.innings === 2).at(-1);
    return resultFromInningsEnds(first, second);
  }

  // ── Reading (for the routes) ─────────────────────────────────────────────

  // True when the in-memory data can answer requests.
  canServe() {
    return this.isLeader && !this.needsReload && this.match !== null;
  }

  getView() {
    if (!this.view) this.view = buildMatchView(this.match, this.loopBalls, this.previousResult);
    return this.view;
  }

  // Balls after `since` from memory, or null if memory doesn't go back that far.
  getBallsSince(since) {
    if (this.loopBalls.length === 0 || since < this.loopBalls[0].seq - 1) return null;
    return { balls: this.loopBalls.filter((b) => b.seq > since), oldestSeq: this.oldestSeq };
  }
}
