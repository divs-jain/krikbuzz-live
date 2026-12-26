// The service worker (client/public/sw.js), run in a fake browser: offline after one visit,
// and a new version after an update.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../../client/public/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://krikbuzz.test';

// A fake browser: one site whose files can change (an update) and a network that can fail.
function fakeBrowser() {
  const site = { online: true, files: {} };
  const page = (js, css) => `<!DOCTYPE html><html><head><link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/icon-192.png" /><script type="module" crossorigin src="${js}"></script>
    <link rel="stylesheet" crossorigin href="${css}"></head><body><div id="root"></div></body></html>`;
  site.build = (version) => {
    site.files = {
      '/': page(`/assets/index-${version}.js`, `/assets/index-${version}.css`),
      [`/assets/index-${version}.js`]: `console.log("${version}")`,
      [`/assets/index-${version}.css`]: `body{color:red} /* ${version} */`,
      '/fonts/plus-jakarta-sans-latin-wght.woff2': 'font',
      '/icon-192.png': 'icon', '/icon-512.png': 'icon', '/manifest.webmanifest': '{}',
      '/api/matches/demo': JSON.stringify({ match: { id: 'demo' }, lastSeq: version === 'v1' ? 10 : 20 }),
    };
  };
  const keyOf = (k) => new URL(typeof k === 'string' ? k : k.url, ORIGIN).href;
  const stores = new Map();
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async put(key, response) { store.set(keyOf(key), response.clone()); },
        async match(key) { return store.get(keyOf(key))?.clone(); },
        keys: async () => [...store.keys()],
      };
    },
    keys: async () => [...stores.keys()],
    async delete(name) { return stores.delete(name); },
  };
  async function fetch(input) {
    if (!site.online) throw new TypeError('Failed to fetch');
    const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname;
    if (!(path in site.files)) return new Response('not found', { status: 404 });
    return new Response(site.files[path], { status: 200 });
  }
  const handlers = {};
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(SOURCE, { self, caches, fetch, Response, URL, JSON, Date, Promise, Set, console });

  async function event(type, extra = {}) {
    let done = null;
    const e = { ...extra, waitUntil: (p) => { done = p; }, respondWith: (p) => { done = p; } };
    handlers[type](e);
    return done;
  }
  const get = (path, mode = 'cors') => event('fetch', { request: { url: ORIGIN + path, method: 'GET', mode } });
  return { site, stores, event, get };
}

test('service worker: offline works after one visit (page, JS, CSS, font and scoreboard saved at install)', async () => {
  const { site, stores, event, get } = fakeBrowser();
  site.build('v1');
  await event('install');
  await event('activate');
  const saved = await stores.get('krikbuzz-v3') ? [...stores.get('krikbuzz-v3').keys()].map((k) => new URL(k).pathname) : [];
  for (const path of ['/', '/assets/index-v1.js', '/assets/index-v1.css', '/fonts/plus-jakarta-sans-latin-wght.woff2', '/api/matches/demo']) {
    assert.ok(saved.includes(path), `${path} saved at install`);
  }

  site.online = false; // the page has asked for nothing yet, and now there is no network
  assert.match(await (await get('/match/demo', 'navigate')).text(), /index-v1\.js/);
  assert.equal(await (await get('/assets/index-v1.js')).text(), 'console.log("v1")');
  assert.equal(await (await get('/fonts/plus-jakarta-sans-latin-wght.woff2')).text(), 'font');
  const scoreboard = await (await get('/api/matches/demo')).json();
  assert.equal(scoreboard.lastSeq, 10);
  assert.ok(scoreboard.offlineSavedAt > 0, 'the saved scoreboard says when it was saved');
});

test('service worker: a new build appears after an update, and old saved files are deleted', async () => {
  const { site, stores, event, get } = fakeBrowser();
  site.build('v1');
  await event('install');
  stores.set('krikbuzz-v2', new Map()); // files saved by an older service worker
  await event('activate');
  assert.deepEqual([...stores.keys()], ['krikbuzz-v3']);

  site.build('v2'); // a deploy: new page, new JS and CSS names
  assert.match(await (await get('/', 'navigate')).text(), /index-v2\.js/, 'online: always the new page');
  assert.equal(await (await get('/assets/index-v2.js')).text(), 'console.log("v2")');
  site.online = false;
  assert.match(await (await get('/', 'navigate')).text(), /index-v2\.js/, 'offline: the newest page seen');
});

test('service worker: login, chat, predictions and the WebSocket are never saved', async () => {
  const { site, stores, event, get } = fakeBrowser();
  site.build('v1');
  await event('install');
  for (const path of ['/api/auth/me', '/api/matches/demo/chat', '/api/matches/demo/leaderboard', '/ws']) {
    assert.equal(await get(path), null, `${path} is left to the browser`);
  }
  const saved = [...stores.get('krikbuzz-v3').keys()].map((k) => new URL(k).pathname);
  assert.ok(!saved.some((p) => p.startsWith('/api/auth') || p.endsWith('/chat')));
});
