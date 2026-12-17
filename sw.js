// Keeps the app's own files on the phone, so it opens with no signal. Videos and tags aren't handled here.
const CACHE = 'pbcs-3a72fe1f7b', FILES = ["index.html", "engine.js", "shell.js", "review.js", "scorekeeper.js", "guide.js", "mobile.js", "phone.js", "base.css", "review.css", "mobile.css", "phone.css", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pbcs-') && k !== CACHE).map(k => caches.delete(k))))));
addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => (e.request.mode === 'navigate' ? await c.match('index.html') : await c.match(e.request, { ignoreSearch: true })) || fetch(e.request)));
});
