// The contract from CLAUDE.md, every route in one place, checked for its exact shape.
// (Each feature's own test file checks its rules in detail.)

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startServer, resetMatchData, resetUsers, pool, quietLog, request } from './helpers.js';
import { FakeAi } from './fakeAi.js';
import { Simulator } from '../src/simulator/simulator.js';
import { MatchHub } from '../src/realtime/hub.js';
import { makeRandom } from '../src/cricket/random.js';

let server;
let sim;
let hub;
let fanToken;
let adminToken;
let firstBalls;

before(async () => {
  await resetMatchData();
  await resetUsers();
  sim = new Simulator({ db: pool, matchId: 'demo', random: makeRandom(21), log: quietLog });
  await sim.tryAcquire();
  hub = new MatchHub({ db: pool, matchId: 'demo', simulator: sim, log: quietLog, pollMs: 100 });
  await hub.init();
  hub.start();
  // The fake AI says every chat message is fine and picks "score" for every question.
  const ai = new FakeAi((args) => (args.model.id.includes('qwen') ? { function: 'score', args: {} } : { verdict: 'ok' }));
  server = await startServer({ simulators: { demo: sim }, hubs: { demo: hub }, ai });
  firstBalls = [await sim.bowlNow(), await sim.bowlNow(), await sim.bowlNow()];
});

after(async () => {
  hub.stop();
  await sim.stop();
  await server.stop({ keepPool: true });
});

const call = (method, path, options) => request(server.baseUrl, method, path, options);

test('GET /api/health -> { status: "ok" }', async () => {
  const res = await call('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok' });
});

test('POST /api/auth/signup and /login -> { token, user }, Bearer token, no hash', async () => {
  let res = await call('POST', '/api/auth/signup', { body: { email: 'Fan@Example.com', password: 'secret-pass-1', name: 'Fan' } });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body).sort(), ['token', 'user']);
  assert.equal(res.body.user.email, 'fan@example.com');
  assert.equal(res.body.user.role, 'fan');
  assert.equal(JSON.stringify(res.body).includes('hash'), false);

  res = await call('POST', '/api/auth/login', { body: { email: 'fan@example.com', password: 'secret-pass-1' } });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body).sort(), ['token', 'user']);
  fanToken = res.body.token;

  res = await call('GET', '/api/auth/me', { token: fanToken });
  assert.equal(res.body.user.email, 'fan@example.com');

  await call('POST', '/api/auth/signup', { body: { email: 'admin@example.com', password: 'secret-pass-2', name: 'Admin' } });
  await pool.query("UPDATE users SET role = 'admin' WHERE email = 'admin@example.com'");
  adminToken = (await call('POST', '/api/auth/login', { body: { email: 'admin@example.com', password: 'secret-pass-2' } })).body.token;
});

test('GET /api/matches lists the demo match', async () => {
  const res = await call('GET', '/api/matches');
  assert.equal(res.status, 200);
  assert.ok(res.body.matches.some((m) => m.id === 'demo'));
});

test('GET /api/matches/:id/balls?since=<seq> -> { balls }, every ball after seq, integer seq', async () => {
  const res = await call('GET', `/api/matches/demo/balls?since=${firstBalls[0].seq}`);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.balls));
  assert.deepEqual(res.body.balls.map((b) => b.seq), firstBalls.slice(1).map((b) => b.seq));
  for (const b of res.body.balls) {
    assert.equal(b.type, 'ball');
    assert.ok(Number.isInteger(b.seq));
  }
});

test('WebSocket /ws?matchId=<id>&since=<seq>: missed and new balls, type "ball", increasing seq', async () => {
  const socket = new WebSocket(`${server.wsUrl}?matchId=demo&since=${firstBalls[0].seq}`);
  const balls = [];
  socket.on('message', (data) => {
    const m = JSON.parse(data);
    if (m.type === 'ball') balls.push(m);
  });
  await new Promise((resolve) => socket.on('open', resolve));
  await new Promise((r) => setTimeout(r, 200));
  await sim.bowlNow();
  await new Promise((r) => setTimeout(r, 300));
  socket.close();
  assert.equal(balls.length, 3); // 2 missed + 1 new
  assert.equal(balls[0].seq, firstBalls[1].seq);
  for (let i = 1; i < balls.length; i++) assert.ok(balls[i].seq > balls[i - 1].seq);
  assert.ok(balls.every((b) => Number.isInteger(b.seq)));
});

test('POST /api/matches/:id/predictions { innings, over, bucket } and GET /leaderboard', async () => {
  const last = sim.balls.at(-1);
  // The over after the current one (the current one has started already).
  const res = await call('POST', '/api/matches/demo/predictions', {
    token: fanToken, body: { innings: last.innings, over: last.over + 1, bucket: '6-10' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.prediction.bucket, '6-10');
  const bad = await call('POST', '/api/matches/demo/predictions', {
    token: fanToken, body: { innings: last.innings, over: last.over + 1, bucket: '7' },
  });
  assert.equal(bad.status, 400);

  const board = await call('GET', '/api/matches/demo/leaderboard');
  assert.equal(board.status, 200);
  assert.ok(Array.isArray(board.body.leaderboard));
});

test('POST /api/matches/:id/chat { text } (login required)', async () => {
  assert.equal((await call('POST', '/api/matches/demo/chat', { body: { text: 'hi' } })).status, 401);
  const res = await call('POST', '/api/matches/demo/chat', { token: fanToken, body: { text: 'Great over!' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.message.text, 'Great over!');
});

test('POST /api/matches/:id/ask { question } -> { answer }', async () => {
  const res = await call('POST', '/api/matches/demo/ask', { body: { question: "What's the score?" } });
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.answer, 'string');
  assert.match(res.body.answer, /\d+\/\d+ after/);
});

test('POST /api/matches/:id/simulate is admin only', async () => {
  assert.equal((await call('POST', '/api/matches/demo/simulate', { body: { action: 'bowl' } })).status, 401);
  assert.equal((await call('POST', '/api/matches/demo/simulate', { token: fanToken, body: { action: 'bowl' } })).status, 403);
  const res = await call('POST', '/api/matches/demo/simulate', { token: adminToken, body: { action: 'bowl' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.ball.type, 'ball');
});

test('a null character (\\u0000) in any text or in the match id gives 400, never 500', async () => {
  const NUL = '\u0000';
  const cases = [
    ['POST', '/api/auth/signup', { body: { email: `nul${NUL}@example.com`, password: 'longenough1', name: 'Nul' } }],
    ['POST', '/api/auth/signup', { body: { email: 'nul2@example.com', password: `long${NUL}enough1`, name: 'Nul' } }],
    ['POST', '/api/auth/signup', { body: { email: 'nul3@example.com', password: 'longenough1', name: `N${NUL}ul` } }],
    ['POST', '/api/auth/login', { body: { email: `fan${NUL}@example.com`, password: 'x' } }],
    ['POST', '/api/matches/demo/chat', { token: fanToken, body: { text: `hi${NUL}` } }],
    ['POST', '/api/matches/demo/ask', { body: { question: `score${NUL}?` } }],
    ['POST', '/api/matches/demo/predictions', { token: fanToken, body: { innings: 1, over: 2, bucket: `0-5${NUL}` } }],
    ['POST', '/api/matches/demo/simulate', { token: adminToken, body: { action: `bowl${NUL}` } }],
    ['GET', '/api/matches/demo/balls?since=0%00', {}],
  ];
  for (const id of ['de%00mo', '%00']) {
    for (const path of ['', '/balls?since=0', '/leaderboard', '/chat']) cases.push(['GET', `/api/matches/${id}${path}`, {}]);
    cases.push(['POST', `/api/matches/${id}/chat`, { token: fanToken, body: { text: 'hi' } }]);
    cases.push(['POST', `/api/matches/${id}/ask`, { body: { question: 'score?' } }]);
    cases.push(['POST', `/api/matches/${id}/predictions`, { token: fanToken, body: { innings: 1, over: 2, bucket: '0-5' } }]);
  }
  for (const [method, path, options] of cases) {
    const res = await call(method, path, options);
    assert.equal(res.status, 400, `${method} ${path} ${JSON.stringify(options.body ?? {})}`);
  }
  // The WebSocket: an unknown match id, the connection is refused (no database call).
  const ws = new WebSocket(`${server.wsUrl}?matchId=de%00mo`);
  const outcome = await new Promise((resolve) => {
    ws.on('unexpected-response', (req, res) => resolve(res.statusCode));
    ws.on('close', (code) => resolve(code));
    ws.on('error', () => {});
  });
  assert.notEqual(outcome, 1011, 'not a server error');
});
