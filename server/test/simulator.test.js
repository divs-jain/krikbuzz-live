// The simulator, on the local test database.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pool, resetMatchData, quietLog, sleep } from './helpers.js';
import { runMigrations } from '../src/db/migrate.js';
import { Simulator, DEFAULT_MS_PER_BALL } from '../src/simulator/simulator.js';
import { makeRandom } from '../src/cricket/random.js';

const sims = []; // every simulator made in a test, stopped afterwards

function makeSim(options = {}) {
  const sim = new Simulator({ db: pool, matchId: 'demo', random: makeRandom(7), log: quietLog, ...options });
  sims.push(sim);
  return sim;
}

async function bowl(sim, count) {
  const balls = [];
  for (let i = 0; i < count; i++) {
    const ball = await sim.bowlNow();
    assert.ok(ball, `ball ${i} was not bowled`);
    balls.push(ball);
  }
  return balls;
}

async function savedBalls() {
  const result = await pool.query('SELECT * FROM balls ORDER BY seq');
  return result.rows;
}

before(async () => {
  await runMigrations();
});
beforeEach(async () => {
  for (const sim of sims.splice(0)) await sim.stop();
  await resetMatchData();
});
after(async () => {
  for (const sim of sims.splice(0)) await sim.stop();
  await pool.end();
});

test('bowls planned balls in order; seq is an increasing JSON integer', async () => {
  const sim = makeSim();
  assert.equal(await sim.tryAcquire(), true);
  const balls = await bowl(sim, 10);

  balls.forEach((ball, i) => {
    assert.equal(Number.isInteger(ball.seq), true);
    assert.equal(ball.type, 'ball');
    if (i > 0) assert.ok(ball.seq > balls[i - 1].seq);
    assert.equal(ball.ballIndex, i);
    assert.equal(ball.runNo, 1);
    assert.equal(ball.innings, 1);
  });

  // Exactly the planned balls were bowled, in the planned order.
  const planned = await pool.query('SELECT * FROM planned_balls WHERE run_no = 1 AND innings = 1 ORDER BY ball_index LIMIT 10');
  assert.deepEqual(
    balls.map((b) => [b.ballIndex, b.runsBat, b.extraType, b.isWicket, b.score.runs]),
    planned.rows.map((p) => [p.ball_index, p.runs_bat, p.extra_type, p.is_wicket, p.score_runs])
  );
});

test('the next innings is planned while the current one is bowled', async () => {
  const sim = makeSim();
  await sim.tryAcquire();
  await bowl(sim, 1); // the first ball of innings 1 plans innings 2
  const planned = await pool.query('SELECT DISTINCT run_no, innings FROM planned_balls ORDER BY 1, 2');
  assert.deepEqual(planned.rows, [{ run_no: 1, innings: 1 }, { run_no: 1, innings: 2 }]);
});

test('after a restart the simulator continues the same innings', async () => {
  const first = makeSim();
  await first.tryAcquire();
  const before = await bowl(first, 10);
  await first.stop(); // the server restarts

  const second = makeSim({ random: makeRandom(999) }); // different randomness: must not matter
  assert.equal(await second.tryAcquire(), true);
  const afterRestart = await bowl(second, 10);

  const all = [...before, ...afterRestart];
  assert.deepEqual(all.map((b) => b.ballIndex), [...Array(20).keys()]); // 0..19, no gap, no repeat
  // Same balls as one run without a restart: they all come from the saved plan.
  const planned = await pool.query('SELECT runs_bat, extra_type, is_wicket FROM planned_balls WHERE run_no = 1 AND innings = 1 ORDER BY ball_index LIMIT 20');
  assert.deepEqual(
    all.map((b) => [b.runsBat, b.extraType, b.isWicket]),
    planned.rows.map((p) => [p.runs_bat, p.extra_type, p.is_wicket])
  );
});

test('a database error is retried with the same ball, never skipped', async () => {
  let failNextSave = false;
  const flakyDb = {
    query(sql, params) {
      if (failNextSave && sql.includes('INSERT INTO balls')) {
        failNextSave = false;
        return Promise.reject(new Error('connection reset'));
      }
      return pool.query(sql, params);
    },
  };
  const sim = makeSim({ db: flakyDb });
  await sim.tryAcquire();
  await bowl(sim, 3);

  failNextSave = true;
  assert.equal(await sim.bowlNow(), null); // the save failed: no ball
  const retried = await sim.bowlNow();
  assert.equal(retried.ballIndex, 3); // the same ball, not ball 4

  const rows = await savedBalls();
  assert.deepEqual(rows.map((r) => r.ball_index), [0, 1, 2, 3]);
});

test('an insert that adds no row is not treated as a new ball', async () => {
  const sim = makeSim();
  await sim.tryAcquire();
  await bowl(sim, 2);

  // Someone else saves ball 2 first (for example an old copy of this server).
  await pool.query(`INSERT INTO balls (match_id, run_no, innings, ball_index, over_no, ball_in_over,
      batting_team, bowling_team, bowler, striker, non_striker, runs_bat, extra_type, extra_runs,
      is_wicket, wicket_kind, player_out, free_hit, score_runs, score_wickets, score_legal_balls, target)
    SELECT match_id, run_no, innings, ball_index, over_no, ball_in_over, batting_team, bowling_team,
      bowler, striker, non_striker, runs_bat, extra_type, extra_runs, is_wicket, wicket_kind,
      player_out, free_hit, score_runs, score_wickets, score_legal_balls, target
    FROM planned_balls WHERE run_no = 1 AND innings = 1 AND ball_index = 2`);

  assert.equal(await sim.bowlNow(), null); // nothing inserted: no ball reported
  assert.equal(sim.isLeader, true); // still the leader
  const next = await sim.bowlNow();
  assert.equal(next.ballIndex, 3); // continues after the ball that was already saved

  const rows = await savedBalls();
  assert.deepEqual(rows.map((r) => r.ball_index), [0, 1, 2, 3]); // ball 2 saved once
  assert.equal(sim.balls.length, 4); // memory matches the database
});

test('timer ball and admin balls at the same moment run one at a time', async () => {
  const sim = makeSim({ msPerBall: DEFAULT_MS_PER_BALL });
  await sim.tryAcquire();

  sim.startTimer(); // the timer's first ball fires at once...
  const admin = await Promise.all([sim.bowlNow(), sim.bowlNow(), sim.bowlNow()]); // ...with 3 admin balls
  await sleep(100); // let the timer's ball finish
  sim.stopTimer();
  await sim.queue;

  assert.ok(admin.every((ball) => ball !== null), 'every admin request bowled a ball');
  const rows = await savedBalls();
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.ball_index), [0, 1, 2, 3]);
  assert.equal(new Set(admin.map((b) => b.seq)).size, 3); // three different balls
});

test('only one simulator can hold the lead', async () => {
  const a = makeSim();
  const b = makeSim();
  assert.equal(await a.tryAcquire(), true);
  assert.equal(await b.tryAcquire(), false);
  assert.equal(await b.bowlNow(), null); // b is not the leader: it bowls nothing
  await bowl(a, 3);
  assert.equal((await savedBalls()).length, 3);
});

test('a graceful stop hands over at once', async () => {
  const a = makeSim();
  const b = makeSim();
  await a.tryAcquire();
  await bowl(a, 3);
  await a.stop();
  assert.equal(await b.tryAcquire(), true);
  const next = await b.bowlNow();
  assert.equal(next.ballIndex, 3);
});

test('a leader that stops saving balls is replaced, and stops itself if it wakes up', async () => {
  const a = makeSim({ leaseTimeoutMs: 300 });
  const b = makeSim({ leaseTimeoutMs: 300 });
  await a.tryAcquire();
  await bowl(a, 5);

  // a "freezes": it saves no more balls but still thinks it is the leader (it never released).
  assert.equal(a.isLeader, true);
  assert.equal(await b.tryAcquire(), false); // too soon: a's last ball was just saved
  await sleep(400); // longer than the lease timeout
  assert.equal(await b.tryAcquire(), true); // b takes over
  const bBall = await b.bowlNow();
  assert.equal(bBall.ballIndex, 5); // continues where a stopped

  // a wakes up and tries to bowl: its save finds it no longer owns the lease.
  assert.equal(await a.bowlNow(), null);
  assert.equal(a.isLeader, false);

  await bowl(b, 2);
  const rows = await savedBalls();
  assert.deepEqual(rows.map((r) => r.ball_index), [0, 1, 2, 3, 4, 5, 6, 7]); // nothing twice
});

test('backup: a leader that freezes is replaced after the timeout, with timers running', async () => {
  const a = makeSim({ msPerBall: 30, leaseTimeoutMs: 300, acquireEveryMs: 50 });
  const b = makeSim({ msPerBall: 30, leaseTimeoutMs: 300, acquireEveryMs: 50, handoverPollMs: 20 });
  a.start();
  await sleep(150);
  a.stopTimer(); // a "freezes" without releasing the lease, so it never sees a handover request
  b.start(); // asks a to hand over; a never answers
  await sleep(700);
  assert.equal(b.isLeader, true); // b took over through the timeout

  const rows = await savedBalls();
  const gaps = rows.slice(1).map((r, i) => r.bowled_at - rows[i].bowled_at);
  assert.ok(Math.max(...gaps) < 300 + 300, `longest gap ${Math.max(...gaps)} ms`); // timeout + one retry
  assert.deepEqual(rows.map((r) => r.ball_index), rows.map((_, i) => i)); // nothing twice, no gap
});

// ── Handover: a newly started server asks the leader to hand over ─────────────

function gapsOf(rows) {
  return rows.slice(1).map((r, i) => r.bowled_at - rows[i].bowled_at);
}
function assertNoMissingOrDuplicate(rows) {
  const keys = rows.map((r) => `${r.run_no}/${r.innings}/${r.ball_index}`);
  assert.equal(new Set(keys).size, keys.length, 'a ball was saved twice');
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1];
    const r = rows[i];
    const next = r.ball_index === p.ball_index + 1 && r.innings === p.innings && r.run_no === p.run_no;
    const newInnings = r.ball_index === 0 && (r.innings === 2 ? p.innings === 1 : r.run_no === p.run_no + 1);
    assert.ok(next || newInnings, `ball missing between ${keys[i - 1]} and ${keys[i]}`);
  }
}

test('handover at the real 2.5 s speed: no gap over 3 s, nothing missing or twice', async () => {
  const a = makeSim();
  const b = makeSim();
  a.start();
  await sleep(3000); // a leads and has bowled a couple of balls
  b.start(); // a new server starts, as in a Render deploy
  await sleep(6000);

  assert.equal(b.isLeader, true);
  assert.equal(a.isLeader, false); // a went back to waiting
  const rows = await savedBalls();
  assert.ok(rows.length >= 3);
  const gaps = gapsOf(rows);
  assert.ok(Math.max(...gaps) <= 3000, `longest gap ${Math.max(...gaps)} ms`);
  assert.ok(Math.min(...gaps) >= 2000, `shortest gap ${Math.min(...gaps)} ms`); // on time, not early
  assertNoMissingOrDuplicate(rows);
});

test('handover with fast timers: every gap close to the interval', async () => {
  const fast = { msPerBall: 100, handoverPollMs: 10 };
  const a = makeSim(fast);
  const b = makeSim(fast);
  a.start();
  await sleep(400);
  b.start();
  await sleep(600);

  assert.equal(b.isLeader, true);
  const rows = await savedBalls();
  const gaps = gapsOf(rows);
  assert.ok(Math.max(...gaps) < 160, `longest gap ${Math.max(...gaps)} ms`);
  assertNoMissingOrDuplicate(rows);
});

test('the lead never bounces back: the old leader does not ask again', async () => {
  const fast = { msPerBall: 50, handoverPollMs: 10, acquireEveryMs: 20 };
  const a = makeSim(fast);
  const b = makeSim(fast);
  a.start();
  await sleep(200);
  b.start();
  await sleep(1500); // plenty of time for a to ask back, if it wrongly did

  assert.equal(b.isLeader, true);
  assert.equal(a.isLeader, false);
  const lease = await pool.query('SELECT owner, handover_to FROM simulator_leases');
  assert.deepEqual(lease.rows, [{ owner: b.owner, handover_to: null }]);
  assertNoMissingOrDuplicate(await savedBalls());
});

test('a stale handover request (older than 30 s) is ignored', async () => {
  const a = makeSim();
  await a.tryAcquire();
  await bowl(a, 2);
  await pool.query(
    "UPDATE simulator_leases SET handover_to = 'gone-server', handover_requested_at = now() - interval '31 seconds'"
  );
  await bowl(a, 2);
  assert.equal(a.isLeader, true); // did not hand over to a server that asked long ago
  const lease = await pool.query('SELECT owner FROM simulator_leases');
  assert.equal(lease.rows[0].owner, a.owner);
});

test('if the new leader dies right after the handover, the old one takes back over', async () => {
  const options = { msPerBall: 50, leaseTimeoutMs: 300, acquireEveryMs: 50, handoverPollMs: 10 };
  const a = makeSim(options);
  const b = makeSim(options);
  a.start();
  await sleep(200);
  b.start();
  await sleep(300);
  assert.equal(b.isLeader, true);

  b.stopTimer(); // b dies without releasing
  await sleep(800);
  assert.equal(a.isLeader, true); // a took back over through the timeout
  assertNoMissingOrDuplicate(await savedBalls());
});

test('a server that starts when nobody leads takes the lead directly, without asking', async () => {
  const a = makeSim({ msPerBall: 50 });
  a.start();
  await sleep(200);
  assert.equal(a.isLeader, true);
  const lease = await pool.query('SELECT handover_to FROM simulator_leases');
  assert.equal(lease.rows[0].handover_to, null);
});

test('a whole loop: innings 1, the chase, then the next loop, with no pause', async () => {
  const sim = makeSim();
  await sim.tryAcquire();
  const balls = [];
  while (balls.length === 0 || balls.at(-1).runNo === 1) {
    balls.push(await sim.bowlNow());
  }
  const inn1 = balls.filter((b) => b.runNo === 1 && b.innings === 1);
  const inn2 = balls.filter((b) => b.runNo === 1 && b.innings === 2);
  const next = balls.at(-1);

  assert.equal(inn2[0].target, inn1.at(-1).score.runs + 1);
  assert.notEqual(inn1[0].battingTeam, inn2[0].battingTeam);
  assert.deepEqual([next.runNo, next.innings, next.ballIndex], [2, 1, 0]);
  assert.equal(next.battingTeam, inn2[0].battingTeam); // teams take turns to bat first

  const view = sim.getView();
  assert.match(view.previousResult, /won by|tied/);
  assert.equal(view.live.runNo, 2);
});

test('keeps only the last N loops and never resets seq', async () => {
  const sim = makeSim({ keepRuns: 2 });
  await sim.tryAcquire();
  let last;
  do {
    last = await sim.bowlNow();
  } while (!(last.runNo === 4 && last.innings === 1));

  const runs = await pool.query('SELECT DISTINCT run_no FROM balls ORDER BY 1');
  assert.deepEqual(runs.rows.map((r) => r.run_no), [3, 4]);
  const plannedRuns = await pool.query('SELECT min(run_no) AS oldest FROM planned_balls');
  assert.equal(plannedRuns.rows[0].oldest, 3);

  const oldest = await pool.query('SELECT min(seq) AS seq FROM balls');
  assert.ok(oldest.rows[0].seq > 1); // the deleted balls' seqs are not reused
  assert.equal(sim.oldestSeq, oldest.rows[0].seq);
  // Memory holds exactly the stored balls: old loops were removed there too.
  const stored = await pool.query('SELECT seq FROM balls ORDER BY seq');
  assert.deepEqual(sim.balls.map((b) => b.seq), stored.rows.map((r) => r.seq));
  const next = await sim.bowlNow();
  assert.ok(next.seq > last.seq);
});

test('timer bowls about every msPerBall, and admin speed resets after its time', async () => {
  const sim = makeSim({ msPerBall: 20, speedResetMs: 100 });
  await sim.tryAcquire();
  sim.startTimer();
  await sleep(300);
  sim.stopTimer();
  await sim.queue;
  const count = (await savedBalls()).length;
  assert.ok(count >= 8 && count <= 16, `bowled ${count} balls in 300 ms at 20 ms each`);

  assert.equal(sim.msPerBall(), 20);
  const result = sim.setSpeed(5);
  assert.equal(result.msPerBall, 5);
  assert.equal(sim.msPerBall(), 5);
  await sleep(150);
  assert.equal(sim.msPerBall(), 20); // back to normal
});

test('the real default is 2,500 ms per ball and 10 loops kept', () => {
  const sim = makeSim();
  assert.equal(sim.msPerBall(), 2500);
  assert.equal(sim.keepRuns, 10);
  assert.equal(sim.leaseTimeoutMs, 10_000);
  assert.equal(sim.speedResetMs, 120_000);
});

test('the leader loads every stored ball once when it takes the lead', async () => {
  const first = makeSim();
  await first.tryAcquire();
  let last;
  do {
    last = await first.bowlNow();
  } while (last.runNo < 3); // more than one loop
  await first.stop();

  const second = makeSim();
  await second.tryAcquire();
  const stored = await pool.query('SELECT seq FROM balls ORDER BY seq');
  assert.deepEqual(second.balls.map((b) => b.seq), stored.rows.map((r) => r.seq));
  assert.deepEqual(second.getBallsSince(0).balls.map((b) => b.seq), stored.rows.map((r) => r.seq));
  assert.equal(second.getView().live.runNo, 3);
  assert.match(second.getView().previousResult, /won by|tied/);
});

test('by default, exactly the last 10 loops are kept, in the database and in memory', async () => {
  const sim = makeSim(); // default keepRuns
  await sim.tryAcquire();
  let last;
  do last = await sim.bowlNow(); while (last.runNo < 12);

  const runs = await pool.query('SELECT DISTINCT run_no FROM balls ORDER BY run_no');
  assert.deepEqual(runs.rows.map((r) => r.run_no), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const stored = await pool.query('SELECT seq FROM balls ORDER BY seq');
  assert.deepEqual(sim.balls.map((b) => b.seq), stored.rows.map((r) => r.seq));
  assert.equal(sim.balls[0].runNo, 3);
});
