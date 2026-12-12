/* Mind Map service worker.
   App shell: cache-first, so the app opens offline. Sync and AI (/api/) always
   go to the network and are never cached (v1.7.1 fix: a cached /api/ answer let
   a device upload stale data). On activate it removes only Mind Map's own older
   caches ('mindmap-v<N>'), never other caches on the same origin (v1.9, from
   the Observatory build). Error responses are never cached. */
const CACHE = 'mindmap-observatory-v6';
const OWNED_CACHE = /^mindmap-observatory(-v\d+)?$/;
const SCOPE_PATH = (() => { try { return new URL(self.registration.scope).pathname; } catch (e) { return '/'; } })();
const SHELL = ['./', './index.html', './fonts.css', './styles.css', './seed.js', './articles.js', './mm-validate.js', './app.js', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png',
  './vendor/pdfjs/pdf.min.js', './vendor/pdfjs/pdf.worker.min.js'];  // v1.8: PDF import works offline
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => OWNED_CACHE.test(k) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;            // other origins: network, untouched
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith(SCOPE_PATH + 'api/')) return;  // sync + AI: always the network, never cached
  if (!url.pathname.startsWith(SCOPE_PATH)) return;            // out of scope: browser default
  e.respondWith(
    caches.open(CACHE).then(cache =>
      cache.match(e.request).then(hit => hit || fetch(e.request).then(res => {
        if (res.ok) { const copy = res.clone(); cache.put(e.request, copy); }
        return res;
      }).catch(() => cache.match('./index.html')))
    )
  );
});
