// WebSocket and replay, on the local test database.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startServer, resetMatchData, pool, quietLog, sleep } from './helpers.js';
import { Simulator } from '../src/simulator/simulator.js';
import { MatchHub } from '../src/realtime/hub.js';
import { makeRandom } from '../src/cricket/random.js';
import { CommentaryService } from '../src/ai/commentary.js';

// Everything a test starts, so afterEach can stop it.
let started = [];

beforeEach(async () => {
  await resetMatchData();
  started = [];
});
afterEach(async () => {
  for (const item of started.reverse()) await item();
});

// A server with a hub (and a simulator if sim is given).
async function startMatchServer({ sim = null, db = pool, hub: hubOptions = {}, ws } = {}) {
  const hub = new MatchHub({ db, matchId: 'demo', simulator: sim, log: quietLog, pollMs: 100, ...hubOptions });
  await hub.init();
  hub.start();
  const server = await startServer({ simulators: sim ? { demo: sim } : {}, hubs: { demo: hub }, ws });
  started.push(async () => {
    hub.stop();
    if (sim) await sim.stop();
    await server.stop({ keepPool: true });
  });
  return { hub, ...server };
}

function makeSim(options = {}) {
  return new Simulator({ db: pool, matchId: 'demo', random: makeRandom(11), log: quietLog, ...options });
}

async function bowl(sim, count) {
  const balls = [];
  for (let i = 0; i < count; i++) balls.push(await sim.bowlNow());
  return balls;
}

// A test fan: connects and records every message with the time it arrived.
function connectFan(wsUrl, query, options) {
  const socket = new WebSocket(`${wsUrl}?${query}`, options);
  const fan = { socket, messages: [], balls: [], closed: null };
  socket.on('message', (data) => {
    const message = JSON.parse(data);
    message.receivedAt = Date.now();
    fan.messages.push(message);
    if (message.type === 'ball') fan.balls.push(message);
  });
  socket.on('close', (code) => {
    fan.closed = code;
  });
  socket.on('error', () => {});
  started.push(async () => socket.terminate());
  return fan;
}

async function waitFor(check, timeoutMs = 5000, what = 'condition') {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

// Each seq once, in increasing order.
function assertInOrder(balls) {
  for (let i = 1; i < balls.length; i++) {
    assert.ok(balls[i].seq > balls[i - 1].seq, `seq ${balls[i].seq} came after ${balls[i - 1].seq}`);
  }
}

async function storedSeqs() {
  const result = await pool.query('SELECT seq FROM balls ORDER BY seq');
  return result.rows.map((r) => r.seq);
}

test('replay then live: missed balls first, then new ones, nothing twice', async () => {
  const sim = makeSim();
  await sim.tryAcquire();
  const { wsUrl } = await startMatchServer({ sim });
  const first = await bowl(sim, 10);

  const fan = connectFan(wsUrl, `matchId=demo&since=${first[2].seq}`);
  await waitFor(() => fan.balls.length === 7, 5000, 'replay');
  const hello = fan.messages[0];
  assert.equal(hello.type, 'hello');
  assert.equal(hello.lastSeq, first[9].seq);
  assert.equal(hello.runNo, 1);
  assert.equal(hello.gap, false);

  const more = await bowl(sim, 3);
  await waitFor(() => fan.balls.length === 10, 5000, 'live balls');
  assert.deepEqual(fan.balls.map((b) => b.seq), [...first.slice(3), ...more].map((b) => b.seq));
  assert.equal(fan.balls[0].type, 'ball');
  assert.ok(Number.isInteger(fan.balls[0].seq));
});

test('since missing: new balls only', async () => {
  const sim = makeSim();
  await sim.tryAcquire();
  const { wsUrl } = await startMatchServer({ sim });
  const old = await bowl(sim, 5);

  const fan = connectFan(wsUrl, 'matchId=demo');
  await waitFor(() => fan.messages.length >= 1, 5000, 'hello');
  assert.equal(fan.messages[0].lastSeq, old[4].seq);
  const fresh = await bowl(sim, 2);
  await waitFor(() => fan.balls.length === 2);
  assert.deepEqual(fan.balls.map((b) => b.seq), fresh.map((b) => b.seq));
});

test('since ahead of the server: hello shows a lower lastSeq, then new balls only', async () => {
  const sim = makeSim();
  await sim.tryAcquire();
  const { wsUrl } = await startMatchServer({ sim });
  const old = await bowl(sim, 3);

  const fan = connectFan(wsUrl, 'matchId=demo&since=999999');
  await waitFor(() => fan.messages.length >= 1);
  assert.equal(fan.messages[0].lastSeq, old[2].seq); // lower than 999999: the browser reloads
  const fresh = await bowl(sim, 1);
  await waitFor(() => fan.balls.length === 1);
  assert.equal(fan.balls[0].seq, fresh[0].seq);
});

test('since older than the stored balls: hello.gap is true', async () => {
  const sim = makeSim({ keepRuns: 1 });
  await sim.tryAcquire();
  const { wsUrl } = await startMatchServer({ sim });
  let last;
  do last = await sim.bowlNow(); while (last.runNo < 2); // loop 1 is deleted when loop 2 starts

  const fan = connectFan(wsUrl, 'matchId=demo&since=1');
  await waitFor(() => fan.messages.length >= 1);
  assert.equal(fan.messages[0].gap, true);
  assert.equal(fan.messages[0].oldestSeq, last.seq);
});

test('bad since and unknown match are refused with their own close codes', async () => {
  const { wsUrl } = await startMatchServer();
  for (const since of ['-1', 'abc', '1.5', '', '99999999999']) {
    const fan = connectFan(wsUrl, `matchId=demo&since=${since}`);
    await waitFor(() => fan.closed !== null, 2000, `close for since=${since}`);
    assert.equal(fan.closed, 4400);
    assert.equal(fan.messages[0].type, 'error');
  }
  const fan = connectFan(wsUrl, 'matchId=nope&since=0');
  await waitFor(() => fan.closed !== null);
  assert.equal(fan.closed, 4404);
  // A normal message comes first, for proxies that don't pass on the close (Render).
  assert.deepEqual(fan.messages.map(({ type, error }) => ({ type, error })), [{ type: 'error', error: 'Match not found' }]);
});

test('since=0 with 2,600 stored balls while balls keep coming: all of them, once, in order', async () => {
  const sim = makeSim({ keepRuns: 1000, msPerBall: 20 });
  await sim.tryAcquire();
  await bowl(sim, 2600);
  // Small groups and a small buffer limit, so the replay really has to wait for each fan.
  const { wsUrl } = await startMatchServer({
    sim,
    hub: { replayGroupSize: 50, replayBufferLow: 16 * 1024 },
  });

  sim.startTimer(); // a ball every 20 ms during the replays
  const fans = [];
  for (let i = 0; i < 5; i++) fans.push(connectFan(wsUrl, 'matchId=demo&since=0'));
  await waitFor(() => fans.every((f) => f.balls.length >= 2650), 15000, 'replays');
  sim.stopTimer();
  await sim.queue;
  await sleep(300);

  const stored = await storedSeqs();
  for (const fan of fans) {
    assert.equal(fan.closed, null);
    assertInOrder(fan.balls);
    assert.deepEqual(fan.balls.map((b) => b.seq), stored); // every stored ball, nothing missing
    // Balls bowled during the replay were held and then sent.
    assert.ok(fan.balls.at(-1).seq > fan.messages[0].lastSeq);
  }
});

test('the leader replays from memory: no database query', async () => {
  let queries = 0;
  // Counts queries on the balls table (the leaderboard read for a new fan is not a replay).
  const countingDb = {
    query: (sql, ...rest) => {
      if (/\bballs\b/.test(sql)) queries += 1;
      return pool.query(sql, ...rest);
    },
  };
  const sim = makeSim({ db: countingDb, keepRuns: 1000 });
  await sim.tryAcquire();
  await bowl(sim, 300);
  const { wsUrl } = await startMatchServer({ sim, db: countingDb });

  queries = 0;
  const fan = connectFan(wsUrl, 'matchId=demo&since=0');
  await waitFor(() => fan.balls.length === 300);
  await sleep(300); // a few hub polls too
  assert.equal(queries, 0);
});

test('fans of a server without the simulator get each ball within 1 second', async () => {
  const sim = makeSim({ msPerBall: 200 });
  await sim.tryAcquire();
  await startMatchServer({ sim });
  const other = await startMatchServer({ hub: { pollMs: 400 } }); // the real poll interval

  const fan = connectFan(other.wsUrl, 'matchId=demo&since=0');
  sim.startTimer();
  await sleep(3000);
  sim.stopTimer();
  await sim.queue;
  await sleep(600);

  assert.ok(fan.balls.length >= 10);
  assertInOrder(fan.balls);
  assert.deepEqual(fan.balls.map((b) => b.seq), await storedSeqs());
  const slowest = Math.max(...fan.balls.map((b) => b.receivedAt - Date.parse(b.bowledAt)));
  assert.ok(slowest < 1000, `slowest delivery ${slowest} ms`);
});

test('handover: fans on the old and the new leader get every ball once, within 1 second', async () => {
  const fast = { msPerBall: 200, handoverPollMs: 10 };
  const a = makeSim(fast);
  const b = makeSim(fast);
  const serverA = await startMatchServer({ sim: a, hub: { pollMs: 400 } });
  a.start();
  await sleep(500);
  const fanA = connectFan(serverA.wsUrl, 'matchId=demo&since=0');

  const serverB = await startMatchServer({ sim: b, hub: { pollMs: 400 } });
  const fanB = connectFan(serverB.wsUrl, 'matchId=demo&since=0');
  b.start(); // asks a to hand over
  await sleep(1500);
  assert.equal(b.isLeader, true);
  assert.equal(a.isLeader, false);
  await b.stop();
  // a takes the lead back when b lets go and would bowl again: stop it too, so no ball is
  // saved just before we compare (a fan can't have a ball bowled 3 ms ago).
  await a.stop();
  await sleep(600);

  const stored = await storedSeqs();
  for (const fan of [fanA, fanB]) {
    assertInOrder(fan.balls);
    assert.deepEqual(fan.balls.map((x) => x.seq), stored);
    const live = fan.balls.filter((x) => x.seq > fan.messages[0].lastSeq);
    const slowest = Math.max(...live.map((x) => x.receivedAt - Date.parse(x.bowledAt)));
    assert.ok(slowest < 1000, `slowest delivery ${slowest} ms`);
  }
});

test('handover with real commentary: 5 fans on the old server keep getting every ball, new fans can join', async () => {
  const fast = { msPerBall: 200, handoverPollMs: 10 };
  const a = makeSim(fast);
  const b = makeSim(fast);
  // The real CommentaryService (no AI: templates). After the handover the old server's
  // simulator forgets the match, and commentary must still work there.
  const commentary = new CommentaryService({ db: pool, ai: null, simulator: a, budget: null, log: quietLog });
  const serverA = await startMatchServer({ sim: a, hub: { pollMs: 200, commentary } });
  a.start();
  await sleep(500);
  const fans = Array.from({ length: 5 }, () => connectFan(serverA.wsUrl, 'matchId=demo&since=0'));

  const serverB = await startMatchServer({ sim: b, hub: { pollMs: 200 } });
  b.start(); // asks a to hand over
  await waitFor(() => b.isLeader && !a.isLeader, 3000, 'handover');
  const handoverSeq = (await storedSeqs()).at(-1);
  await sleep(1500); // b bowls several balls; a's fans get them from the database
  const late = connectFan(serverA.wsUrl, 'matchId=demo&since=0'); // a new fan on the old server
  await sleep(800);
  await b.stop();
  await a.stop(); // a would take the lead back and bowl again
  await sleep(600);

  const stored = await storedSeqs();
  assert.ok(stored.filter((seq) => seq > handoverSeq).length >= 4, 'b bowled after the handover');
  for (const fan of [...fans, late]) {
    assert.equal(fan.closed, null, 'fan still connected');
    assertInOrder(fan.balls);
    assert.deepEqual(fan.balls.map((x) => x.seq), stored);
    const lines = new Set(fan.messages.filter((m) => m.type === 'commentary').map((m) => m.seq));
    for (const seq of stored) assert.ok(lines.has(seq), `commentary for ball ${seq}`);
  }
});

test('an error in commentary or for one fan never stops balls for the others', async () => {
  const sim = makeSim();
  await sim.tryAcquire();
  const broken = { hasFans: null, onFirstFan() {}, lineFor() { throw new Error('commentary broke'); }, summaryFor() { throw new Error('x'); } };
  const { wsUrl, hub } = await startMatchServer({ sim, hub: { commentary: broken } });
  const good = connectFan(wsUrl, 'matchId=demo');
  const other = connectFan(wsUrl, 'matchId=demo');
  await waitFor(() => good.messages.length >= 1 && other.messages.length >= 1);
  // One fan whose socket throws on send.
  const badSocket = { readyState: WebSocket.OPEN, bufferedAmount: 0, send() { throw new Error('send failed'); }, terminate() {} };
  hub.fans.set(badSocket, { socket: badSocket, state: 'live', held: [], lastSent: 0 });
  const balls = await bowl(sim, 3);
  await waitFor(() => good.balls.length === 3 && other.balls.length === 3, 2000, 'balls for the good fans');
  for (const fan of [good, other]) {
    assert.deepEqual(fan.balls.map((x) => x.seq), balls.map((x) => x.seq));
    assert.equal(fan.messages.filter((m) => m.type === 'commentary' && m.source === 'template').length, 3);
  }
});

test('the first replay after a restart (about 580 balls with commentary) never blocks the server for long', async () => {
  const sim = makeSim({ keepRuns: 1000 });
  await sim.tryAcquire();
  await bowl(sim, 590);
  // A fresh CommentaryService, like after a restart: no line is decided yet.
  const commentary = new CommentaryService({ db: pool, ai: null, simulator: sim, budget: null, log: quietLog });
  const { wsUrl } = await startMatchServer({ sim, hub: { commentary } });

  // Measure the longest time the event loop was busy (a timer that should fire every 2 ms).
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 2);
  const fan = connectFan(wsUrl, 'matchId=demo&since=0');
  await waitFor(() => fan.balls.length === 590, 10_000, 'the whole replay');
  clearInterval(timer);
  assert.equal(fan.messages.filter((m) => m.type === 'commentary').length, 590);
  assert.ok(longest < 60, `the server was busy for ${Math.round(longest)} ms in one go`);
});

test('ping/pong: a connection that stops answering is closed', async () => {
  const { wsUrl } = await startMatchServer({ ws: { pingMs: 100 } });
  const silent = connectFan(wsUrl, 'matchId=demo', { autoPong: false });
  const normal = connectFan(wsUrl, 'matchId=demo');
  await waitFor(() => silent.closed !== null, 2000, 'silent fan closed');
  assert.equal(silent.closed, 1006); // terminated: no closing handshake
  await sleep(300);
  assert.equal(normal.closed, null);
});

test('a fan that stops reading during a replay is closed; other fans stay on time', async () => {
  const sim = makeSim({ keepRuns: 1000, msPerBall: 100 });
  await sim.tryAcquire();
  await bowl(sim, 5000);
  const { wsUrl, hub, realtime } = await startMatchServer({
    sim,
    hub: { replayBufferLow: 16 * 1024, replayStallMs: 500 },
  });
  // The network buffers of the operating system are about 1 MB on a Mac but can grow to several
  // MB on Linux, so a paused browser alone may not make the replay stuck. To be the same on every
  // computer, the server side of the paused fan is also held with cork(): everything sent to it
  // then stays in Node's send buffer (bufferedAmount), as when the network is full.
  realtime.wss.on('connection', (socket, req) => {
    if (req.url.includes('since=0')) socket._socket.cork();
  });

  const normal = connectFan(wsUrl, 'matchId=demo');
  await waitFor(() => normal.messages.length >= 1);
  const paused = connectFan(wsUrl, 'matchId=demo&since=0');
  paused.socket.on('open', () => paused.socket._socket.pause()); // stop reading from the network
  sim.startTimer();
  // The paused browser can't notice the close (it reads nothing), so check on the server:
  // only the normal fan is left.
  await waitFor(() => hub.fans.size === 2, 2000, 'paused fan connected');
  await waitFor(() => hub.fans.size === 1, 5000, 'paused fan closed');
  assert.equal([...hub.fans.keys()][0].readyState, WebSocket.OPEN);
  await sleep(500);
  sim.stopTimer();
  await sim.queue;

  assert.ok(normal.balls.length >= 5);
  const slowest = Math.max(...normal.balls.map((b) => b.receivedAt - Date.parse(b.bowledAt)));
  assert.ok(slowest < 1000, `slowest delivery ${slowest} ms`);
});

test('a live fan too far behind is closed', async () => {
  const hub = new MatchHub({ db: pool, matchId: 'demo', log: quietLog, maxBufferedBytes: 1000 });
  let terminated = false;
  const socket = { readyState: WebSocket.OPEN, bufferedAmount: 5000, terminate: () => { terminated = true; }, send() {} };
  hub.fans.set(socket, { socket, state: 'live', held: [], lastSent: 0 });
  hub.broadcast({ type: 'ball', seq: 1, ballInOver: 1, extraType: null, target: null,
    score: { runs: 0, wickets: 0, legalBalls: 1 } });
  assert.equal(terminated, true);
  assert.equal(hub.fans.size, 0);
});

test('shutdown closes fans with 1012, and big incoming messages are refused (1009)', async () => {
  const server = await startMatchServer();
  const chatty = connectFan(server.wsUrl, 'matchId=demo');
  await waitFor(() => chatty.messages.length >= 1);
  chatty.socket.send('x'.repeat(2000));
  await waitFor(() => chatty.closed !== null);
  assert.equal(chatty.closed, 1009);

  const fan = connectFan(server.wsUrl, 'matchId=demo');
  await waitFor(() => fan.messages.length >= 1);
  const before = fan.messages.length;
  await server.realtime.close();
  await waitFor(() => fan.closed !== null);
  assert.equal(fan.closed, 1012);
  // "restarting" comes before the close, so the browser can reconnect even if the close is lost.
  assert.deepEqual(fan.messages.slice(before).map((m) => m.type), ['restarting']);
});

test('the browser rebuilds exactly the server scoreboard from loopBalls plus new balls', async () => {
  const { buildMatchView } = await import('../../shared/matchView.js');
  const sim = makeSim();
  await sim.tryAcquire();
  const { baseUrl } = await startMatchServer({ sim });
  let last;
  do last = await sim.bowlNow(); while (last.runNo < 2 || last.innings < 2); // into loop 2, innings 2

  const res = await fetch(`${baseUrl}/api/matches/demo`);
  const { commentary, ...view } = await res.json(); // commentary is added by the route, not the builder
  assert.equal(commentary.length, view.recentBalls.length);
  const head = view.loopBalls.slice(0, -5);
  const rebuilt = buildMatchView(view.match, head, view.previousResult);
  // Then the last 5 balls arrive one by one, as over the WebSocket.
  let browser = rebuilt;
  for (let i = head.length; i < view.loopBalls.length; i++) {
    browser = buildMatchView(view.match, view.loopBalls.slice(0, i + 1), view.previousResult);
  }
  assert.deepEqual(browser, view);
});
