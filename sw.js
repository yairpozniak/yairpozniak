// Network first, so every open gets the newest version; the cache is only
// for when there is no internet. Bump VERSION on every release.
const VERSION = 'v0.13.1';
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'js/app.js', 'js/dates.js', 'js/holidays.js', 'js/planner.js', 'js/store.js', 'js/icons.js', 'js/content.js', 'js/parse.js', 'js/extract.js', 'js/sync.js', 'icons/favicon-64.png', 'icons/icon-192.png', 'assets/logo-full.webp', 'assets/mascot.webp'];

self.addEventListener('install', e => {
  self.skipWaiting();
  // cache: 'reload' skips the browser's own cache, so we never store an old file.
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const own = req.url.startsWith(self.location.origin);
  const font = req.url.includes('fonts.g');
  if (!own && !font) return;
  e.respondWith(
    fetch(own ? new Request(req, { cache: 'no-cache' }) : req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || (req.mode === 'navigate' ? caches.match('index.html') : undefined)))
  );
});

// Reminders arrive as data messages from the reminder job; we show them ourselves.
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data?.text() }; }
  const d = m.data || m.notification || m;
  e.waitUntil(self.registration.showNotification(d.title || 'תכנוני', {
    body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/favicon-64.png',
    lang: 'he', dir: 'rtl', tag: d.tag || 'tichnuni', renotify: true, silent: false, data: { url: d.url || './' },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    return open ? open.focus() : self.clients.openWindow(e.notification.data?.url || './');
  }));
});
