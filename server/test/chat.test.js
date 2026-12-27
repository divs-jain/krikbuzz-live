// Chat: order of checks, blocked words, AI moderation (fake AI), delivery across servers.

import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startServer, resetUsers, resetMatchData, request, pool, quietLog, sleep } from './helpers.js';
import { createToken } from '../src/auth/token.js';
import { MatchHub } from '../src/realtime/hub.js';
import { ChatBus } from '../src/realtime/chatBus.js';
import { hasBlockedWord } from '../src/chat/blockedWords.js';
import { MODELS } from '../src/ai/models.js';
import { FakeAi, down } from './fakeAi.js';

const DB_URL = process.env.DATABASE_URL;
let cleanups = [];
let stopFirst;

before(async () => {
  ({ stop: stopFirst } = await startServer()); // runs the migrations once
});
after(async () => {
  await stopFirst();
});
beforeEach(async () => {
  await resetMatchData();
  await resetUsers();
  await pool.query('TRUNCATE chat_messages RESTART IDENTITY');
  cleanups = [];
});
afterEach(async () => {
  for (const fn of cleanups.reverse()) await fn();
});

async function makeUser(name = 'fan') {
  const r = await pool.query(
    "INSERT INTO users (email, password_hash, name) VALUES ($1, 'x:y', $2) RETURNING id",
    [`${name}@example.com`, name]
  );
  return { id: r.rows[0].id, name, token: createToken({ id: r.rows[0].id }) };
}

async function server(ai = null) {
  const s = await startServer({ ai });
  cleanups.push(() => s.stop({ keepPool: true }));
  return s.baseUrl;
}

function post(base, user, text) {
  return request(base, 'POST', '/api/matches/demo/chat', { body: { text }, token: user?.token });
}

const okAi = () => new FakeAi(() => ({ verdict: 'ok' }));

test('order: login 401, then rate limit 429, then length 400', async () => {
  const base = await server(okAi());
  const fan = await makeUser();
  assert.equal((await post(base, null, 'hi')).status, 401);
  assert.equal((await post(base, fan, '')).status, 400);
  assert.equal((await post(base, fan, 'x'.repeat(301))).status, 400);
  assert.equal((await post(base, fan, 'x'.repeat(300))).status, 201);
  assert.equal((await post(base, fan, 'two')).status, 201);
  assert.equal((await post(base, fan, 'three')).status, 201);
  const sixth = await post(base, fan, 'x'.repeat(301)); // 5 tries used (the 400s count too)
  assert.equal(sixth.status, 429);
  assert.ok(Number(sixth.headers?.['retry-after'] ?? 1) >= 1);
  const other = await makeUser('other');
  assert.equal((await post(base, other, 'not limited')).status, 201); // per user
});

test('saved messages: GET returns the last 50, oldest first, names only', async () => {
  const base = await server(okAi());
  const fan = await makeUser();
  for (let i = 1; i <= 55; i++) {
    await pool.query("INSERT INTO chat_messages (match_id, user_id, text) VALUES ('demo', $1, $2)", [fan.id, `m${i}`]);
  }
  const res = await request(base, 'GET', '/api/matches/demo/chat');
  assert.equal(res.status, 200);
  assert.equal(res.body.messages.length, 50);
  assert.equal(res.body.messages[0].text, 'm6');
  assert.equal(res.body.messages.at(-1).text, 'm55');
  assert.deepEqual(Object.keys(res.body.messages[0]).sort(), ['createdAt', 'id', 'name', 'text']);
  assert.equal((await request(base, 'GET', '/api/matches/nope/chat')).status, 404);
});

test('blocked words: 422 without an AI call; Hindi and Hinglish abuse included', async () => {
  const ai = okAi();
  const base = await server(ai);
  const fan = await makeUser();
  for (const text of ['you are a f*cking idiot', 'CHUTIYA', 'teri maa ki', 'bhenchod umpire']) {
    assert.equal((await post(base, fan, text)).status, 422, text); // 4 messages: under the limit of 5
  }
  assert.equal(ai.calls.length, 0);
});

test('blocked words: letters typed with spaces, and abuse in Hindi script', () => {
  const abusive = [
    'f u c k you', 'F U C K   you', 'c h u t i y a', 'b i t c h', 'f.u.c.k off', 'f-u-c-k',
    'चूतिया', 'तू चूतिया है', 'मादरचोद अंपायर', 'भोसड़ीके', 'तेरी माँ की', 'साला कुत्ता', 'गांडू', 'चू-तिया!',
  ];
  for (const text of abusive) assert.equal(hasBlockedWord(text), true, text);
});

test('normal cricket words and names are not blocked', () => {
  const fine = [
    'What a shot!', 'Clean bowled, middle stump', 'Out for a duck', 'Maiden over', 'Classic cover drive',
    'Googly from Kuldeep', 'Scunthorpe', 'Randiv bowls', 'Dickwella keeping', 'Passing the strike',
    'chakka maar diya', 'kya baat hai', 'chhod do yaar', 'maa ki dua', 'gend ko maaro', 'assist', 'Shitij hits a six',
    'kamaal ka over', 'bc that was close', 'we are tardy today', 'swan kerala fans', 'a b c d', 'i a m here',
    'क्या शॉट है', 'चौका मार दिया', 'माँ की दुआ', 'गेंद को मारो', 'कमाल का ओवर',
  ];
  for (const text of fine) assert.equal(hasBlockedWord(text), false, text);
});

test('AI moderation: abusive is 422; the main model, then the backup, then words decide', async () => {
  const fan = await makeUser();
  const abusive = new FakeAi(() => ({ verdict: 'abusive' }));
  assert.equal((await post(await server(abusive), fan, 'you useless idiot')).status, 422);

  const backupOnly = new FakeAi(({ model }) => (model.id === MODELS.moderation.id ? down() : { verdict: 'abusive' }));
  assert.equal((await post(await server(backupOnly), fan, 'nasty words')).status, 422);
  assert.deepEqual(backupOnly.calls.map((c) => c.model.id), [MODELS.moderation.id, MODELS.moderationBackup.id]);

  const bothDown = new FakeAi(down);
  assert.equal((await post(await server(bothDown), fan, 'great over')).status, 201);
  assert.equal((await post(await server(null), fan, 'no AI at all')).status, 201);
});

test('slow AI: the whole moderation stays under 2.5 seconds, then the words decide', async () => {
  const slow = new FakeAi(() => ({ verdict: 'abusive' }), { delayMs: () => 5000 });
  const base = await server(slow);
  const fan = await makeUser();
  const start = Date.now();
  const res = await post(base, fan, 'hello all');
  const took = Date.now() - start;
  assert.equal(res.status, 201);
  assert.ok(took < 2500, `took ${took} ms`);
  assert.equal(slow.calls.length, 2); // main timed out at 1.5 s, the backup got the rest
});

test('chat bus: a message that arrives as a notification and in the catch-up read is sent once', () => {
  const sent = [];
  const hub = { broadcastChat: (m) => sent.push(m.id) };
  const bus = new ChatBus({ connectionString: DB_URL, ssl: false, db: pool, hubs: { demo: hub }, log: quietLog });
  const message = { id: 7, matchId: 'demo', name: 'fan', text: 'hi', createdAt: new Date().toISOString() };
  bus.deliver(message); // the catch-up read after a reconnect
  bus.deliver({ ...message }); // the notification of the same message
  bus.deliver({ ...message, id: 6 }); // an older id that committed later is still sent
  assert.deepEqual(sent, [7, 6]);
});

test('a message posted on one server reaches fans on another server (handover)', async () => {
  const fan = await makeUser();
  const servers = [];
  const busLog = [];
  for (let i = 0; i < 2; i++) {
    const hub = new MatchHub({ db: pool, matchId: 'demo', log: quietLog });
    await hub.init();
    const s = await startServer({ hubs: { demo: hub }, ai: okAi() });
    const bus = new ChatBus({ connectionString: DB_URL, ssl: false, db: pool, hubs: { demo: hub },
      log: { info: () => {}, error: (m) => busLog.push(`${Date.now() % 100000} bus ${i}: ${m}`) } });
    await bus.start();
    cleanups.push(async () => { await bus.stop(); await s.stop({ keepPool: true }); });
    servers.push({ ...s, bus });
  }
  const got = [];
  const socket = new WebSocket(`${servers[1].wsUrl}?matchId=demo`);
  socket.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'chat') got.push({ ...m, at: Date.now() });
  });
  cleanups.push(() => socket.terminate());
  await new Promise((r) => socket.on('open', r));
  await sleep(200);

  const sentAt = Date.now();
  assert.equal((await post(servers[0].baseUrl, fan, 'hello from server A')).status, 201);
  while (got.length === 0 && Date.now() - sentAt < 2000) await sleep(10);
  assert.equal(got.length, 1);
  assert.equal(got[0].text, 'hello from server A');
  assert.equal(got[0].name, 'fan');
  assert.ok(got[0].at - sentAt < 1000);

  // The listening connection of server B is cut: it reconnects and catches up.
  await pool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'LISTEN chat'");
  await sleep(100);
  assert.equal((await post(servers[0].baseUrl, fan, 'sent while B was reconnecting')).status, 201);
  // The bus retries every second until it is back, so allow several tries (a busy machine).
  const until = Date.now() + 15_000;
  while (got.length < 2 && Date.now() < until) await sleep(20);
  await sleep(500); // a message delivered twice would arrive now
  assert.deepEqual(got.map((m) => m.text), ['hello from server A', 'sent while B was reconnecting'], busLog.join('\n'));
});
