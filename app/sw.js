// Offline support: serve the app shell from cache, refresh it in the background.
const CACHE = 'waterrest-v11';
const SHELL = ['./', 'index.html', 'app.js', 'puzzles.json', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'storage.js', 'firebase.js', 'firebase-config.js',
  'engine/index.js', 'engine/types.js', 'engine/engine.js', 'engine/analysis.js', 'engine/view.js', 'engine/conventions.js', 'engine/puzzles.js', 'engine/rating.js', 'engine/rollout.js', 'engine/search.js', 'archive.json', 'why.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(e.request);
      const fresh = fetch(e.request).then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => cached);
      return cached || fresh;
    }),
  );
});
