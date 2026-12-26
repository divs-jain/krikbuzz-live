// Service worker: a script the browser runs in the background for this site. It sees every
// request the page makes, so it can answer from a saved copy when there is no network.
//
// Rule: NETWORK FIRST. Always ask the server; use the saved copy only when that fails
// (offline). Only these are ever saved:
//   - the app itself (the page, its JS/CSS files, the font and icons), so it opens offline,
//   - the scoreboard GET /api/matches/<id>, so the last score can be shown offline.
// Never saved: login, signup, chat, predictions, Ask, the leaderboard, /balls, anything that
// is not a GET, and the WebSocket (service workers do not see WebSockets).
//
// Offline after ONE visit: when the service worker installs, it saves the page, every file
// the page links to (their names change with each build, so we read them from the page), the
// font and the scoreboard. It does not wait for the page to ask for them.
//
// A new version after an update: the page is always fetched from the network first, so a new
// build appears as soon as the browser is online. A new sw.js deletes the old saved files.

const CACHE = 'krikbuzz-v3';
const SCOREBOARD = /^\/api\/matches\/[^/]+$/;
const MATCH_ID = 'demo';
const ALWAYS = ['/fonts/plus-jakarta-sans-latin-wght.woff2', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest'];

// Every file path the page links to: <script src="/assets/..."> and <link href="/...">.
function linkedFiles(html) {
  const paths = [...html.matchAll(/(?:src|href)="(\/[^"]*)"/g)].map((m) => m[1]);
  return paths.filter((p) => !p.startsWith('/api/') && !p.startsWith('/ws'));
}

// Saves the scoreboard with the time it was saved, so the page can say "last updated".
async function saveScoreboard(cache, key, response) {
  const data = await response.json();
  await cache.put(key, new Response(JSON.stringify({ ...data, offlineSavedAt: Date.now() }), {
    headers: { 'Content-Type': 'application/json' },
  }));
}

async function saveEverything() {
  const cache = await caches.open(CACHE);
  const page = await fetch('/', { cache: 'no-store' });
  if (!page.ok) return;
  const html = await page.clone().text();
  await cache.put('/', page);
  const files = [...new Set([...linkedFiles(html), ...ALWAYS])];
  await Promise.all(files.map(async (path) => {
    const response = await fetch(path, { cache: 'no-store' }).catch(() => null);
    if (response?.ok) await cache.put(path, response);
  }));
  const scoreboard = await fetch(`/api/matches/${MATCH_ID}`, { cache: 'no-store' }).catch(() => null);
  if (scoreboard?.ok) await saveScoreboard(cache, `/api/matches/${MATCH_ID}`, scoreboard);
}

self.addEventListener('install', (event) => {
  // Use the new version at once. If saving fails (offline during install), the app still
  // works online and saves files as they are used.
  event.waitUntil(saveEverything().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  // Delete saved files of older versions, then control open pages.
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function shouldSave(request, url) {
  if (request.method !== 'GET' || url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return SCOREBOARD.test(url.pathname);
  return !url.pathname.startsWith('/ws');
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!shouldSave(event.request, url)) return; // the browser handles it normally

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Pages (navigations) share one saved copy of the app, whatever the address.
    const key = event.request.mode === 'navigate' ? '/' : url.pathname;
    try {
      const response = await fetch(event.request);
      if (response.ok) {
        if (SCOREBOARD.test(url.pathname)) await saveScoreboard(cache, key, response.clone());
        else await cache.put(key, response.clone());
      }
      return response;
    } catch {
      const saved = await cache.match(key);
      if (saved) return saved;
      throw new Error('offline and not saved');
    }
  })());
});
