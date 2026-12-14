// Keeps the app available offline. Same-origin files are fetched fresh when online (so a deploy is picked up
// straight away) and served from the cache when there is no signal. Dropbox, map tiles and other sites are never cached here.
const CACHE = 'lorpflow-v1';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => caches.match('index.html'))); return; } // OAuth redirects carry ?code=
  const big = u.pathname.includes('/vendor/'); // large, versioned libraries: cache first
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(r);
    if (big && hit) return hit;
    try { const res = await fetch(r); if (res.ok) c.put(r, res.clone()); return res; } catch (err) { if (hit) return hit; throw err; }
  }));
});
