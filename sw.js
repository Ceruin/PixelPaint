// PixelPaint service worker: network-first (always the latest version when online, revalidated
// with the server), falling back to the last cached copy offline. Only plain URLs are kept: a URL
// with a query (the update check's version.js?<time>) would add a new entry every time, and the
// offline fallback ignores queries anyway.
const CACHE = 'pixelpaint';
const queried = r => new URL(r.url).search !== '';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(Promise.all([self.clients.claim(),
  caches.open(CACHE).then(c => c.keys().then(ks => Promise.all(ks.filter(queried).map(k => c.delete(k)))))])));   // tidy what older versions kept
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(fetch(req, { cache: 'no-cache' })
    .then(res => { if (res.ok && !queried(req)) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; })
    .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r ?? Response.error())));
});
