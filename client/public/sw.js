// Service worker: a script the browser runs in the background for this site. It sees every
// request the page makes, so it can answer from a saved copy when there is no network.
//
// Rule: NETWORK FIRST. Always ask the server; use the saved copy only when that fails
// (offline). Only these are ever saved:
//   - the app itself (the page, its JS/CSS files and icons), so it opens offline,
//   - the scoreboard GET /api/matches/<id>, so the last score can be shown offline.
// Never saved: login, signup, chat, predictions, Ask, the leaderboard, /balls, anything that
// is not a GET, and the WebSocket (service workers do not see WebSockets).

const CACHE = 'krikbuzz-v2';
const SCOREBOARD = /^\/api\/matches\/[^/]+$/;

self.addEventListener('install', () => self.skipWaiting()); // use a new version at once
self.addEventListener('activate', (event) => {
  // Delete caches of older versions, then control open pages.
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
    const key = event.request.mode === 'navigate' ? '/' : event.request;
    try {
      const response = await fetch(event.request);
      if (response.ok) {
        const copy = response.clone();
        if (SCOREBOARD.test(url.pathname)) {
          // Remember when it was saved, so the page can say "last updated".
          const data = await copy.json();
          await cache.put(key, new Response(JSON.stringify({ ...data, offlineSavedAt: Date.now() }), {
            headers: { 'Content-Type': 'application/json' },
          }));
        } else {
          await cache.put(key, copy);
        }
      }
      return response;
    } catch {
      const saved = await cache.match(key);
      if (saved) return saved;
      throw new Error('offline and not saved');
    }
  })());
});
