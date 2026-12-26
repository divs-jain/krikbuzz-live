// Predictions and leaderboard, on the local test database.

import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import {
  startServer, resetUsers, resetMatchData, request, pool, simulatorPool, quietLog, sleep,
} from './helpers.js';
import { Simulator } from '../src/simulator/simulator.js';
import { MatchHub } from '../src/realtime/hub.js';
import { PredictionScorer } from '../src/predictions/scorer.js';
import { createToken } from '../src/auth/token.js';
import { toPublicBall } from '../src/matches/ballJson.js';
import { makeRandom } from '../src/cricket/random.js';
import { endsOver } from '../../shared/predictions.js';

let base; // a normal server
let stopBase;
let cleanups = [];

before(async () => {
  ({ baseUrl: base, stop: stopBase } = await startServer());
});
after(async () => {
  await stopBase();
});
beforeEach(async () => {
  await resetMatchData();
  await resetUsers();
  cleanups = [];
});
afterEach(async () => {
  for (const fn of cleanups.reverse()) await fn();
});

// ── Helpers ─────────────────────────────────────────────────────────────────

// Users straight into the database (no slow password hashing), with a token each.
async function makeUsers(count, prefix = 'fan') {
  const users = [];
  for (let i = 0; i < count; i++) {
    const name = `${prefix}${String(i).padStart(2, '0')}`;
    const r = await pool.query(
      "INSERT INTO users (email, password_hash, name) VALUES ($1, 'x:y', $2) RETURNING id",
      [`${name}@example.com`, name]
    );
    users.push({ id: r.rows[0].id, name, token: createToken({ id: r.rows[0].id }) });
  }
  return users;
}

function predict(user, body, baseUrl = base) {
  return request(baseUrl, 'POST', '/api/matches/demo/predictions', { body, token: user.token });
}

// A crafted ball saved in `balls`; returns it as a public ball.
async function saveCraftedBall({ runNo = 1, innings = 1, over = 1, ballInOver = 1, ballIndex,
  runsBat = 0, extraType = null, extraRuns = 0, wickets = 0, runs = 0, legalBalls, target = null }) {
  const r = await pool.query(
    `INSERT INTO balls (match_id, run_no, innings, ball_index, over_no, ball_in_over, batting_team,
       bowling_team, bowler, striker, non_striker, runs_bat, extra_type, extra_runs, is_wicket,
       wicket_kind, player_out, free_hit, score_runs, score_wickets, score_legal_balls, target)
     VALUES ('demo', $1, $2, $3, $4, $5, 'A', 'B', 'Bowler', 'Bat1', 'Bat2', $6, $7, $8, false,
       null, null, false, $9, $10, $11, $12) RETURNING *`,
    [runNo, innings, ballIndex ?? (over - 1) * 6 + ballInOver - 1, over, ballInOver, runsBat, extraType,
      extraRuns, runs, wickets, legalBalls ?? (over - 1) * 6 + ballInOver, target]
  );
  return toPublicBall(r.rows[0]);
}

async function addLease() {
  await pool.query(
    "INSERT INTO simulator_leases (match_id, owner, renewed_at) VALUES ('demo', 'test', now()) ON CONFLICT DO NOTHING"
  );
}

// A real simulator (on its own pool, like production), bowled until over 2 of innings 1 ended.
async function simAtEndOfOver2() {
  const sim = new Simulator({ db: simulatorPool, matchId: 'demo', random: makeRandom(5), log: quietLog });
  cleanups.push(() => sim.stop());
  await sim.tryAcquire();
  let last;
  do last = await sim.bowlNow(); while (!(last.innings === 1 && last.over === 2 && endsOver(last, 30)));
  assert.equal(sim.upcoming[0].over_no, 3); // the next ball starts over 3
  return sim;
}

// A stand-in simulator for scorer tests: just the parts the scorer reads.
class FakeSim extends EventEmitter {
  constructor(balls = []) {
    super();
    this.matchId = 'demo';
    this.match = { overs_per_innings: 5 };
    this.balls = balls;
  }
  canServe() {
    return true;
  }
}

async function openPrediction(user, { runNo = 1, innings = 1, over }, bucket) {
  await pool.query(
    `INSERT INTO predictions (user_id, match_id, run_no, innings, over_no, bucket)
     VALUES ($1, 'demo', $2, $3, $4, $5)`,
    [user.id, runNo, innings, over, bucket]
  );
}

async function predictionRows() {
  const r = await pool.query(
    'SELECT user_id, over_no, status, over_runs, points FROM predictions ORDER BY user_id, over_no'
  );
  return r.rows;
}

async function totals() {
  const r = await pool.query('SELECT user_id, points, exact_hits, scored_count FROM prediction_totals ORDER BY user_id');
  return r.rows;
}

// ── POST /predictions ───────────────────────────────────────────────────────

test('bad input is 400, no login is 401, unknown match is 404', async () => {
  const [fan] = await makeUsers(1);
  const bad = [
    {}, { innings: 3, over: 1, bucket: '0-5' }, { innings: 1, over: 0, bucket: '0-5' },
    { innings: 1, over: 6, bucket: '0-5' }, { innings: 1, over: 1.5, bucket: '0-5' },
    { innings: '1', over: 1, bucket: '0-5' }, { innings: 1, over: 1, bucket: '5-10' },
  ];
  for (const body of bad) assert.equal((await predict(fan, body)).status, 400, JSON.stringify(body));
  const guest = await request(base, 'POST', '/api/matches/demo/predictions', { body: { innings: 1, over: 1, bucket: '0-5' } });
  assert.equal(guest.status, 401);
  const unknown = await request(base, 'POST', '/api/matches/nope/predictions', {
    body: { innings: 1, over: 1, bucket: '0-5' }, token: fan.token,
  });
  assert.equal(unknown.status, 404);
});

test('the server chooses the loop; one prediction per over, no changes later', async () => {
  const [fan] = await makeUsers(1);
  await addLease();
  await saveCraftedBall({ runNo: 7, over: 1, ballInOver: 2 });
  const res = await predict(fan, { innings: 1, over: 2, bucket: '6-10', runNo: 99 });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.prediction, {
    runNo: 7, innings: 1, over: 2, bucket: '6-10', status: 'open', overRuns: null, points: null,
  });
  const again = await predict(fan, { innings: 1, over: 2, bucket: '11+' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'You already predicted this over');
  assert.equal((await predict(fan, { innings: 1, over: 1, bucket: '0-5' })).status, 409); // started
});

test('two identical requests at the same moment: one 201, one 409', async () => {
  const [fan] = await makeUsers(1);
  await addLease();
  const body = { innings: 1, over: 3, bucket: '0-5' };
  const results = await Promise.all([predict(fan, body), predict(fan, body)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await predictionRows()).length, 1);
});

// ── The locking race ────────────────────────────────────────────────────────

test('race, ball first: a prediction during the ball save waits, then gets 409', async () => {
  const [fan] = await makeUsers(1);
  await addLease();
  await saveCraftedBall({ over: 2, ballInOver: 6 }); // over 2 just ended

  // Do what saveBall does (update the lease row, insert the ball), but keep it uncommitted.
  const ballTx = await pool.connect();
  await ballTx.query('BEGIN');
  await ballTx.query("UPDATE simulator_leases SET renewed_at = now() WHERE match_id = 'demo'");
  await ballTx.query(
    `INSERT INTO balls (match_id, run_no, innings, ball_index, over_no, ball_in_over, batting_team,
       bowling_team, bowler, striker, non_striker, runs_bat, extra_type, extra_runs, is_wicket,
       wicket_kind, player_out, free_hit, score_runs, score_wickets, score_legal_balls, target)
     VALUES ('demo', 1, 1, 12, 3, 0, 'A', 'B', 'Bowler', 'Bat1', 'Bat2', 0, 'wide', 1, false,
       null, null, false, 1, 0, 12, null)` // the first ball of over 3 is a wide: it still locks
  );

  let answered = false;
  const pending = predict(fan, { innings: 1, over: 3, bucket: '0-5' }).then((r) => {
    answered = true;
    return r;
  });
  await sleep(300);
  assert.equal(answered, false); // waiting for the lock
  await ballTx.query('COMMIT');
  ballTx.release();

  const res = await pending;
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'This over has already started');
  assert.equal((await predictionRows()).length, 0);
});

test('race, prediction first: the ball waits for it, and the prediction counts', async () => {
  const [fan] = await makeUsers(1);
  const sim = await simAtEndOfOver2();
  const slow = await startServer({ predictionTestDelayMs: 400 });
  cleanups.push(() => slow.stop({ keepPool: true }));

  const pending = predict(fan, { innings: 1, over: 3, bucket: '6-10' }, slow.baseUrl);
  await sleep(100); // the prediction now holds the lock
  const start = Date.now();
  const ball = await sim.bowlNow(); // the first ball of over 3
  const waited = Date.now() - start;
  const res = await pending;

  assert.equal(res.status, 201);
  assert.equal(ball.over, 3);
  assert.ok(waited >= 200, `the ball should have waited, waited ${waited} ms`);
  const row = await pool.query('SELECT created_at FROM predictions');
  assert.ok(row.rows[0].created_at < new Date(ball.bowledAt));
});

test('race, burst: 50 predictions as the first ball is bowled; all accepted ones came first', async () => {
  const fans = await makeUsers(50);
  const sim = await simAtEndOfOver2();

  const requests = fans.map((fan, i) => sleep(i % 10).then(() => predict(fan, { innings: 1, over: 3, bucket: '0-5' })));
  await sleep(5);
  const start = Date.now();
  const ball = await sim.bowlNow();
  const ballMs = Date.now() - start;
  const results = await Promise.all(requests);

  const statuses = results.map((r) => r.status);
  assert.ok(statuses.every((s) => s === 201 || s === 409), statuses.join(','));
  const accepted = await pool.query('SELECT created_at FROM predictions');
  assert.equal(accepted.rows.length, statuses.filter((s) => s === 201).length);
  for (const r of accepted.rows) assert.ok(r.created_at < new Date(ball.bowledAt));
  assert.ok(ballMs < 100, `the ball took ${ballMs} ms`);
});

test('a connection closed by the idle timeout: 503, the server keeps running, the ball is saved', async () => {
  const [fan] = await makeUsers(1);
  const sim = await simAtEndOfOver2();
  const stuck = await startServer({ predictionTestDelayMs: 1500 }); // longer than the 1 s idle timeout
  cleanups.push(() => stuck.stop({ keepPool: true }));

  const pending = predict(fan, { innings: 1, over: 3, bucket: '0-5' }, stuck.baseUrl);
  await sleep(100);
  const ball = await sim.bowlNow(); // waits until the database closes the stuck connection
  const res = await pending;

  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'Could not save your prediction, please try again');
  assert.equal(ball.over, 3);
  assert.equal((await predictionRows()).length, 0);
  // The server is still running and its database connections still work.
  assert.equal((await request(stuck.baseUrl, 'GET', '/api/health')).status, 200);
  assert.equal((await request(stuck.baseUrl, 'GET', '/api/matches/demo/leaderboard')).status, 200);
  assert.equal((await predict(fan, { innings: 1, over: 4, bucket: '0-5' })).status, 201);
});

// ── Scoring ─────────────────────────────────────────────────────────────────

test('a full over is scored with all its runs, extras included', async () => {
  const [a, b, c] = await makeUsers(3);
  const over1 = [];
  for (let n = 1; n <= 6; n++) over1.push(await saveCraftedBall({ over: 1, ballInOver: n, runsBat: 1 }));
  over1.splice(2, 0, await saveCraftedBall({ over: 1, ballInOver: 2, ballIndex: 50, extraType: 'wide', extraRuns: 1 }));
  for (const [user, bucket] of [[a, '6-10'], [b, '0-5'], [c, '11+']]) await openPrediction(user, { over: 1 }, bucket);

  const sim = new FakeSim(over1);
  await new PredictionScorer({ db: pool, simulator: sim, log: quietLog }).settle();
  assert.deepEqual((await predictionRows()).map((r) => [r.status, r.over_runs, r.points]), [
    ['scored', 7, 10], ['scored', 7, 3], ['scored', 7, 3],
  ]);
});

test('short over: the innings ends mid-over, the runs made are scored; later overs are void', async () => {
  const [fan] = await makeUsers(1);
  const balls = [];
  for (let n = 1; n <= 6; n++) balls.push(await saveCraftedBall({ innings: 2, over: 1, ballInOver: n, runsBat: 1, runs: n, target: 9 }));
  balls.push(await saveCraftedBall({ innings: 2, over: 2, ballInOver: 1, runsBat: 4, runs: 10, target: 9 })); // target reached
  await openPrediction(fan, { innings: 2, over: 2 }, '0-5');
  await openPrediction(fan, { innings: 2, over: 3 }, '0-5');
  await openPrediction(fan, { innings: 2, over: 5 }, '11+');

  await new PredictionScorer({ db: pool, simulator: new FakeSim(balls), log: quietLog }).settle();
  assert.deepEqual((await predictionRows()).map((r) => [r.over_no, r.status, r.over_runs, r.points]), [
    [2, 'scored', 4, 10], [3, 'void', null, 0], [5, 'void', null, 0],
  ]);
  assert.deepEqual(await totals(), [{ user_id: fan.id, points: 10, exact_hits: 1, scored_count: 1 }]);
});

test('a void over: new predictions for it are refused', async () => {
  const [fan] = await makeUsers(1);
  await addLease();
  await saveCraftedBall({ over: 3, ballInOver: 2, wickets: 10 }); // all out in over 3
  const res = await predict(fan, { innings: 1, over: 4, bucket: '0-5' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'This over will not be bowled');
});

test('after a restart: the new leader scores finished overs exactly once', async () => {
  const [a, b] = await makeUsers(2);
  const balls = [];
  for (const over of [1, 2]) for (let n = 1; n <= 6; n++) balls.push(await saveCraftedBall({ over, ballInOver: n, runsBat: 2 }));
  await openPrediction(a, { over: 1 }, '11+');
  await openPrediction(a, { over: 2 }, '6-10');
  await openPrediction(b, { over: 3 }, '0-5'); // not bowled yet: stays open

  const sim = new FakeSim(balls);
  const scorer = new PredictionScorer({ db: pool, simulator: sim, log: quietLog });
  sim.emit('lead'); // what a new leader does
  await scorer.queue;
  await scorer.settle(); // again: changes nothing
  const other = new PredictionScorer({ db: pool, simulator: sim, log: quietLog });
  await Promise.all([scorer.settle(), other.settle()]); // two servers at once: still nothing new

  assert.deepEqual((await predictionRows()).map((r) => [r.over_no, r.status, r.points]), [
    [1, 'scored', 10], [2, 'scored', 3], [3, 'open', null],
  ]);
  assert.deepEqual(await totals(), [{ user_id: a.id, points: 13, exact_hits: 1, scored_count: 2 }]);
});

test('end to end: a real simulator and scorer score a prediction when its over ends', async () => {
  const [fan] = await makeUsers(1);
  const sim = await simAtEndOfOver2();
  const scorer = new PredictionScorer({ db: pool, simulator: sim, log: quietLog });
  assert.equal((await predict(fan, { innings: 1, over: 3, bucket: '6-10' })).status, 201);
  let last;
  do last = await sim.bowlNow(); while (!endsOver(last, 30));
  await scorer.queue;

  const runs = sim.balls.filter((x) => x.runNo === 1 && x.innings === 1 && x.over === 3)
    .reduce((s, x) => s + x.runsBat + x.extraRuns, 0);
  const [row] = await predictionRows();
  assert.equal(row.status, 'scored');
  assert.equal(row.over_runs, runs);
  const mine = await request(base, 'GET', '/api/matches/demo/predictions/mine', { token: fan.token });
  assert.equal(mine.body.predictions[0].status, 'scored');
  assert.equal(mine.body.me.points, row.points);
});

// ── Leaderboard ─────────────────────────────────────────────────────────────

test('leaderboard: points, then exact hits; equal fans share a rank; top 20; my rank', async () => {
  const fans = await makeUsers(25);
  const rows = fans.map((f, i) => [f.id, 100 - i * 2, 1]); // fan00 100, fan01 98 ...
  rows[1] = [fans[1].id, 98, 3]; // fan01 and fan02 equal on points; fan01 has more exact hits
  rows[2] = [fans[2].id, 98, 1];
  rows[3] = [fans[3].id, 98, 1]; // fan02 and fan03 equal on both
  for (const [id, points, exact] of rows) {
    await pool.query(
      `INSERT INTO prediction_totals (user_id, match_id, points, exact_hits, scored_count, last_scored_at)
       VALUES ($1, 'demo', $2, $3, 5, now())`,
      [id, points, exact]
    );
  }
  const res = await request(base, 'GET', '/api/matches/demo/leaderboard', { token: fans[24].token });
  assert.equal(res.status, 200);
  assert.equal(res.body.leaderboard.length, 20);
  assert.deepEqual(res.body.leaderboard.slice(0, 5).map((r) => [r.rank, r.name, r.points]), [
    [1, 'fan00', 100], [2, 'fan01', 98], [3, 'fan02', 98], [3, 'fan03', 98], [5, 'fan04', 92],
  ]);
  assert.deepEqual(res.body.me, { rank: 25, points: 52, exactHits: 1 });
  // Names and numbers only: no emails, ids or buckets.
  assert.deepEqual(Object.keys(res.body.leaderboard[0]).sort(), ['exactHits', 'name', 'points', 'predictions', 'rank']);
  const guest = await request(base, 'GET', '/api/matches/demo/leaderboard');
  assert.equal(guest.body.me, null);
});

test('leaderboard over the WebSocket: after hello, then only when it changes', async () => {
  const [fan] = await makeUsers(1);
  const sim = new Simulator({ db: simulatorPool, matchId: 'demo', random: makeRandom(5), log: quietLog });
  cleanups.push(() => sim.stop());
  await sim.tryAcquire();
  const hub = new MatchHub({ db: pool, matchId: 'demo', simulator: sim, log: quietLog, leaderboardCheckMs: 50 });
  await hub.init();
  const server = await startServer({ simulators: { demo: sim }, hubs: { demo: hub } });
  cleanups.push(() => server.stop({ keepPool: true }));

  const messages = [];
  const socket = new WebSocket(`${server.wsUrl}?matchId=demo`);
  socket.on('message', (data) => messages.push(JSON.parse(data)));
  cleanups.push(() => socket.terminate());
  const boards = () => messages.filter((m) => m.type === 'leaderboard');
  while (boards().length < 1) await sleep(10);
  assert.equal(messages[0].type, 'hello');
  assert.deepEqual(boards()[0].top, []);

  async function bowlToOverEnd() {
    let last;
    do last = await sim.bowlNow(); while (!endsOver(last, 30));
    await sleep(200);
  }
  await bowlToOverEnd(); // nothing changed: no new message
  assert.equal(boards().length, 1);

  await pool.query(
    `INSERT INTO prediction_totals (user_id, match_id, points, exact_hits, scored_count, last_scored_at)
     VALUES ($1, 'demo', 10, 1, 1, now())`,
    [fan.id]
  );
  await bowlToOverEnd();
  assert.equal(boards().length, 2);
  assert.deepEqual(boards()[1].top, [{ rank: 1, name: 'fan00', points: 10, exactHits: 1, predictions: 1 }]);
  await bowlToOverEnd();
  assert.equal(boards().length, 2);
});
