// Offline shell. API calls always go to the network and are never cached.
const CACHE = 'budget-__VERSION__';
const SHELL = ['/', '/index.html', '/css/app.css', '/js/app.js', '/js/parser.mjs', '/js/period.mjs', '/js/surplus.mjs', '/js/accounts.mjs', '/js/rules.mjs', '/js/deals.mjs', '/js/merchant.mjs', '/js/budgets.mjs', '/js/subscriptions.mjs', '/js/smart.mjs', '/js/lux.mjs', '/js/theme.js',
  '/vendor/chart.umd.js', '/vendor/lucide.min.js', '/manifest.webmanifest', '/icon-192.png', '/icon-180.png',
  '/fonts/plex-arabic-400.woff2', '/fonts/plex-arabic-500.woff2', '/fonts/plex-arabic-600.woff2', '/fonts/plex-arabic-700.woff2',
  '/fonts/inter-400.woff2', '/fonts/inter-500.woff2', '/fonts/inter-600.woff2', '/fonts/inter-700.woff2', '/fonts/reemkufi-arabic-600.woff2', '/fonts/cormorant-500.woff2', '/fonts/cormorant-600.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // pages: network first so updates show; assets: cache first
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put('/', copy)); return r; }).catch(() => caches.match('/')));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
