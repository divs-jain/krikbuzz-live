// Match routes, on the local test database.
// Each check runs twice: on a server that runs the simulator (answers from memory)
// and on a server that doesn't (answers from the database).

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, resetUsers, resetMatchData, request, pool, quietLog } from './helpers.js';
import { Simulator } from '../src/simulator/simulator.js';
import { makeRandom } from '../src/cricket/random.js';

let sim;
let leader; // server with the simulator
let other; // server without it
let stopLeader;
let stopOther;

before(async () => {
  sim = new Simulator({ db: pool, matchId: 'demo', random: makeRandom(3), log: quietLog });
  ({ baseUrl: leader, stop: stopLeader } = await startServer({ simulators: { demo: sim } }));
  // No cache on this server, so each test sees its own balls at once.
  ({ baseUrl: other, stop: stopOther } = await startServer({ viewCacheMs: 0 }));
});
after(async () => {
  await sim.stop();
  await stopOther({ keepPool: true });
  await stopLeader();
});
beforeEach(async () => {
  await sim.stop();
  await resetMatchData();
  await resetUsers();
  assert.equal(await sim.tryAcquire(), true);
});

async function bowl(count) {
  const balls = [];
  for (let i = 0; i < count; i++) balls.push(await sim.bowlNow());
  return balls;
}

async function tokenFor(role) {
  const email = `${role}@example.com`;
  const res = await request(leader, 'POST', '/api/auth/signup', {
    body: { email, password: 'password123', name: role },
  });
  if (role === 'admin') await pool.query("UPDATE users SET role = 'admin' WHERE email = $1", [email]);
  return res.body.token;
}

test('GET /api/matches lists the demo match', async () => {
  const balls = await bowl(3);
  for (const base of [leader, other]) {
    const res = await request(base, 'GET', '/api/matches');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      matches: [{
        id: 'demo', title: 'Krikbuzz Demo Match', teams: ['Mumbai Meteors', 'Chennai Comets'],
        oversPerInnings: 5, status: 'live', runNo: 1, lastSeq: balls[2].seq,
      }],
    });
  }
});

test('GET /api/matches/:id/balls returns every ball after since, oldest first', async () => {
  const balls = await bowl(6);
  for (const base of [leader, other]) {
    const all = await request(base, 'GET', '/api/matches/demo/balls?since=0');
    assert.equal(all.status, 200);
    assert.deepEqual(all.body.balls.map((b) => b.seq), balls.map((b) => b.seq));
    assert.equal(all.body.oldestSeq, balls[0].seq);
    all.body.balls.forEach((b) => {
      assert.equal(b.type, 'ball');
      assert.equal(Number.isInteger(b.seq), true);
    });

    const later = await request(base, 'GET', `/api/matches/demo/balls?since=${balls[3].seq}`);
    assert.deepEqual(later.body.balls.map((b) => b.seq), [balls[4].seq, balls[5].seq]);

    const none = await request(base, 'GET', `/api/matches/demo/balls?since=${balls[5].seq}`);
    assert.deepEqual(none.body.balls, []);

    const noSince = await request(base, 'GET', '/api/matches/demo/balls');
    assert.equal(noSince.body.balls.length, 6); // missing since means 0
  }
});

test('memory and database give exactly the same answers', async () => {
  await bowl(20);
  const fromMemory = await request(leader, 'GET', '/api/matches/demo/balls?since=0');
  const fromDb = await request(other, 'GET', '/api/matches/demo/balls?since=0');
  assert.deepEqual(fromMemory.body, fromDb.body);

  const viewMemory = await request(leader, 'GET', '/api/matches/demo');
  const viewDb = await request(other, 'GET', '/api/matches/demo');
  assert.deepEqual(viewMemory.body, viewDb.body);
});

test('planned balls are never shown', async () => {
  const balls = await bowl(4);
  const planned = await pool.query('SELECT count(*)::int AS n FROM planned_balls');
  assert.ok(planned.rows[0].n > 30); // the rest of innings 1 and all of innings 2 are planned

  for (const base of [leader, other]) {
    const list = await request(base, 'GET', '/api/matches/demo/balls?since=0');
    assert.equal(list.body.balls.length, 4);
    const view = await request(base, 'GET', '/api/matches/demo');
    assert.ok(view.body.recentBalls.every((b) => b.ballIndex <= 3));
    assert.equal(view.body.lastSeq, balls[3].seq);
    assert.equal(view.body.live.score.runs, balls[3].score.runs);
  }
});

test('GET /api/matches/:id is the scoreboard', async () => {
  const balls = await bowl(8);
  const res = await request(leader, 'GET', '/api/matches/demo');
  assert.equal(res.status, 200);
  const { live } = res.body;
  const last = balls.at(-1);
  assert.deepEqual(live.score, last.score);
  assert.equal(live.innings, 1);
  assert.equal(live.battingTeam, 'Mumbai Meteors');
  assert.equal(live.target, null);
  assert.equal(typeof live.striker, 'string');
  assert.ok(Array.isArray(live.batters) && live.batters.length >= 2);
  assert.ok(Array.isArray(live.thisOver) && live.thisOver.length >= 1);
  assert.equal(res.body.recentBalls.length, 8);
});

test('unknown match gets 404, bad since gets 400', async () => {
  for (const base of [leader, other]) {
    assert.equal((await request(base, 'GET', '/api/matches/nope')).status, 404);
    assert.deepEqual((await request(base, 'GET', '/api/matches/nope/balls')).body, { error: 'Match not found' });
    for (const bad of ['-1', 'abc', '1.5', '99999999999', '']) {
      const res = await request(base, 'GET', `/api/matches/demo/balls?since=${bad}`);
      assert.equal(res.status, 400, `since=${bad}`);
      assert.deepEqual(res.body, { error: 'since must be a whole number, 0 or more' });
    }
  }
});

test('simulate: fan 403, admin bowl returns the next ball, speed is checked', async () => {
  await bowl(2);
  const fan = await tokenFor('fan');
  const admin = await tokenFor('admin');

  const asFan = await request(leader, 'POST', '/api/matches/demo/simulate', { token: fan, body: { action: 'bowl' } });
  assert.equal(asFan.status, 403);

  const bowled = await request(leader, 'POST', '/api/matches/demo/simulate', { token: admin, body: { action: 'bowl' } });
  assert.equal(bowled.status, 200);
  assert.equal(bowled.body.ball.ballIndex, 2);
  assert.equal(bowled.body.ball.type, 'ball');

  const fast = await request(leader, 'POST', '/api/matches/demo/simulate', { token: admin, body: { action: 'speed', msPerBall: 1000 } });
  assert.equal(fast.status, 200);
  assert.equal(fast.body.msPerBall, 1000);
  assert.ok(Date.parse(fast.body.resetsAt) > Date.now());

  for (const body of [{ action: 'speed', msPerBall: 499 }, { action: 'speed', msPerBall: 2501 }, { action: 'speed', msPerBall: '1000' }]) {
    const res = await request(leader, 'POST', '/api/matches/demo/simulate', { token: admin, body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  const badAction = await request(leader, 'POST', '/api/matches/demo/simulate', { token: admin, body: { action: 'pause' } });
  assert.deepEqual(badAction.body, { error: 'action must be "bowl" or "speed"' });

  const unknown = await request(leader, 'POST', '/api/matches/nope/simulate', { token: admin, body: { action: 'bowl' } });
  assert.equal(unknown.status, 404);

  const notLeader = await request(other, 'POST', '/api/matches/demo/simulate', { token: admin, body: { action: 'bowl' } });
  assert.equal(notLeader.status, 503);
});

test('a server without the simulator reads the database at most once a second', async () => {
  const { baseUrl, stop } = await startServer({ viewCacheMs: 1000 });
  try {
    await bowl(2);
    const first = await request(baseUrl, 'GET', '/api/matches/demo');
    await bowl(1);
    const cached = await request(baseUrl, 'GET', '/api/matches/demo');
    assert.equal(cached.body.lastSeq, first.body.lastSeq); // same answer within the second
    await new Promise((r) => setTimeout(r, 1100));
    const fresh = await request(baseUrl, 'GET', '/api/matches/demo');
    assert.ok(fresh.body.lastSeq > first.body.lastSeq);
  } finally {
    await stop({ keepPool: true });
  }
});
