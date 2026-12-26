// MatchHub: sends every new ball of one match to every fan connected to this server.
//
// A "fan" here is one open WebSocket. Each fan is in one of two states:
//   joining - we are still sending it the balls it missed (the replay). New balls that are
//             bowled meanwhile are added to its `held` list, not sent yet.
//   live    - every new ball is sent to it at once.
//
// Rules that make sure a fan never gets a ball twice and never misses one:
//   1. A new fan starts listening (joins `fans`, state joining) BEFORE we read its missed balls.
//      So any ball bowled after that point is either in the replay or in `held`, or both.
//   2. Each fan remembers `lastSent`, the highest seq sent to it. A ball with seq <= lastSent
//      is skipped, which removes the overlap between the replay and `held`.
//   3. `held` is emptied, then the fan becomes live, with no `await` in between, so no ball
//      can arrive between the two steps.
//
// Where new balls come from:
//   - On the simulator leader: from its memory, at once (simulator.onBall calls pump()).
//   - On any other server: from the database, checked every pollMs while fans are connected.
//   pump() asks the same function in both cases, so a handover (leader changes) needs nothing
//   special: the hub just switches source at the next pump.

import { WebSocket } from 'ws';
import * as store from '../simulator/store.js';
import { toPublicBall } from '../matches/ballJson.js';

export class MatchHub {
  constructor({
    db,
    matchId,
    simulator = null, // the Simulator of this match on this server, if any
    pollMs = 400, // how often a server without the lease checks the database for new balls
    replayGroupSize = 50, // balls sent in one go during a replay
    replayBufferLow = 64 * 1024, // wait until less than this is waiting to be sent to the fan
    replayStallMs = 30_000, // close a replaying fan whose waiting data has not gone down for this long
    maxBufferedBytes = 1024 * 1024, // close a live fan with more than this waiting to be sent
    log = console,
  }) {
    Object.assign(this, {
      db, matchId, simulator, pollMs, replayGroupSize, replayBufferLow, replayStallMs,
      maxBufferedBytes, log,
    });
    this.fans = new Map(); // socket -> { socket, state, held, lastSent }
    this.lastSent = 0; // the highest seq this hub has broadcast
    this.stale = true; // true: lastSent may be behind (no fans were connected), check before use
    this.pumping = null; // the pump() that is running now, if any
    this.pumpAgain = false; // a new ball arrived while pumping: pump once more afterwards
    this.timer = null;
    this.jsonCache = new WeakMap(); // ball object -> its JSON text, so 50 fans cost one stringify
    if (simulator) simulator.onBall = () => this.pump();
  }

  // ── Starting and stopping ────────────────────────────────────────────────

  async init() {
    await this.syncLastSent();
  }

  // Check for new balls every pollMs. On the leader this finds nothing new (onBall already
  // pumped), and costs no database query because it reads memory.
  start() {
    this.timer = setInterval(() => this.pump(), this.pollMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  // ── Where balls come from: simulator memory if it can serve, else the database ──

  async ballsAfter(seq) {
    if (this.simulator?.canServe()) return this.simulator.getBallsSince(seq);
    const rows = await store.loadBallsSince(this.db, this.matchId, seq);
    return { balls: rows.map(toPublicBall) };
  }

  async oldestSeq() {
    if (this.simulator?.canServe()) return this.simulator.oldestSeq;
    return store.loadOldestSeq(this.db, this.matchId);
  }

  async latestBall() {
    if (this.simulator?.canServe()) return this.simulator.balls.at(-1) ?? null;
    const row = await store.loadLastBall(this.db, this.matchId);
    return row ? toPublicBall(row) : null;
  }

  // While no fan was connected, nothing was broadcast, so lastSent may be old. Move it to the
  // newest saved ball (only forward), so a new fan is not sent a pile of old "new" balls.
  async syncLastSent() {
    const latest = await this.latestBall();
    if (latest && latest.seq > this.lastSent) this.lastSent = latest.seq;
    this.stale = false;
  }

  // ── New balls ────────────────────────────────────────────────────────────

  // Find balls newer than lastSent and broadcast them. Only one pump runs at a time; a call
  // made while one is running makes it run once more when it finishes.
  pump() {
    if (this.pumping) {
      this.pumpAgain = true;
      return this.pumping;
    }
    this.pumping = this.pumpLoop();
    return this.pumping;
  }

  async pumpLoop() {
    // Wait once first, so `this.pumping` is set before this function can finish.
    await null;
    try {
      do {
        this.pumpAgain = false;
        if (this.fans.size === 0) {
          this.stale = true; // nobody to send to: don't read anything
          break;
        }
        try {
          const { balls } = await this.ballsAfter(this.lastSent);
          for (const ball of balls) this.broadcast(ball);
        } catch (err) {
          this.log.error(`Hub: could not read new balls: ${err.message}`);
        }
      } while (this.pumpAgain);
    } finally {
      this.pumping = null;
    }
  }

  broadcast(ball) {
    if (ball.seq <= this.lastSent) return; // already broadcast
    this.lastSent = ball.seq;
    for (const fan of this.fans.values()) {
      if (fan.state === 'joining') fan.held.push(ball);
      else this.sendLive(fan, ball);
    }
  }

  json(ball) {
    let text = this.jsonCache.get(ball);
    if (text === undefined) {
      text = JSON.stringify(ball);
      this.jsonCache.set(ball, text);
    }
    return text;
  }

  // Sends one ball to a live fan. A fan that can't keep up is closed, so it doesn't use up
  // the server's memory; its browser reconnects with its last seq and catches up by replay.
  sendLive(fan, ball) {
    if (ball.seq <= fan.lastSent) return;
    if (fan.socket.readyState !== WebSocket.OPEN) return;
    if (fan.socket.bufferedAmount > this.maxBufferedBytes) {
      this.log.info('Hub: closing a fan that is too far behind');
      fan.socket.terminate();
      this.removeFan(fan.socket);
      return;
    }
    fan.socket.send(this.json(ball));
    fan.lastSent = ball.seq;
  }

  // ── A fan connects ───────────────────────────────────────────────────────

  // since: the last seq the fan has, or undefined if it wants new balls only.
  async addFan(socket, since) {
    // Step 1: start listening. From now on, new balls go to fan.held.
    const fan = { socket, state: 'joining', held: [], lastSent: since ?? 0 };
    this.fans.set(socket, fan);

    try {
      if (this.stale) await this.syncLastSent();

      // Step 2: read the missed balls.
      const latest = await this.latestBall();
      const newestSeq = Math.max(latest?.seq ?? 0, this.lastSent);
      let replay = [];
      if (since === undefined || since >= newestSeq) {
        // New balls only. A since ahead of the server (an old database, for example) also
        // starts from now: hello.lastSeq < since tells the browser to reload the scoreboard.
        fan.lastSent = newestSeq;
      } else {
        replay = (await this.ballsAfter(since)).balls;
      }

      // Tell the fan where it stands before the replay, so it can decide to reload instead.
      const oldestSeq = await this.oldestSeq();
      this.sendNow(fan, {
        type: 'hello',
        matchId: this.matchId,
        lastSeq: newestSeq,
        oldestSeq,
        runNo: latest?.runNo ?? null,
        // true when balls the fan asked for were already deleted (older than the 10 loops we keep)
        gap: since !== undefined && since > 0 && oldestSeq !== null && since < oldestSeq - 1,
      });

      // Step 3: send the replay, a small group at a time.
      if (!(await this.sendPaced(fan, replay))) return;

      // Step 4: send the held balls, until none are left (more may arrive while we send).
      while (fan.held.length > 0) {
        const held = fan.held;
        fan.held = [];
        if (!(await this.sendPaced(fan, held))) return;
      }

      // Step 5: live. No await since the loop above found `held` empty.
      fan.state = 'live';
    } catch (err) {
      this.log.error(`Hub: could not start a fan: ${err.message}`);
      socket.close(1011, 'Server error, please reconnect');
      this.removeFan(socket);
    }
  }

  removeFan(socket) {
    this.fans.delete(socket);
  }

  sendNow(fan, message) {
    if (fan.socket.readyState === WebSocket.OPEN) fan.socket.send(JSON.stringify(message));
  }

  // Sends balls in groups of replayGroupSize. After each group, waits until the data waiting
  // for this fan is below replayBufferLow. Returns false if the fan went away.
  async sendPaced(fan, balls) {
    for (let i = 0; i < balls.length; i += this.replayGroupSize) {
      if (!(await this.waitForRoom(fan))) return false;
      for (const ball of balls.slice(i, i + this.replayGroupSize)) {
        if (ball.seq <= fan.lastSent) continue;
        fan.socket.send(this.json(ball));
        fan.lastSent = ball.seq;
      }
    }
    return this.waitForRoom(fan);
  }

  // Waits until less than replayBufferLow bytes are waiting to be sent to the fan.
  // If that amount does not go down for replayStallMs, the fan has stopped reading: close it.
  async waitForRoom(fan) {
    const { socket } = fan;
    let lowest = socket.bufferedAmount;
    let lowestAt = Date.now();
    while (socket.readyState === WebSocket.OPEN && socket.bufferedAmount > this.replayBufferLow) {
      if (socket.bufferedAmount < lowest) {
        lowest = socket.bufferedAmount; // progress
        lowestAt = Date.now();
      } else if (Date.now() - lowestAt > this.replayStallMs) {
        this.log.info('Hub: closing a fan whose replay made no progress');
        socket.terminate();
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (socket.readyState !== WebSocket.OPEN) {
      this.removeFan(socket);
      return false;
    }
    return true;
  }
}
