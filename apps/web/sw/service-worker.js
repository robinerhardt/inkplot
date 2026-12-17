// SPDX-License-Identifier: AGPL-3.0-only
/*
 * InkPlot's service worker keeps the app itself available without a connection to the server.
 * It never touches /api/: documents and handwriting live in the app's own offline store
 * (IndexedDB), from which the app syncs them with the server. The build fills in the list of
 * files and the version (see the inkplot-service-worker plugin in vite.config.ts).
 */
/* global __INKPLOT_PRECACHE__ -- replaced by the build with the list of files */
const VERSION = '__INKPLOT_VERSION__';
const PRECACHE = __INKPLOT_PRECACHE__;
const SHELL = `inkplot-shell-${VERSION}`;
/** pdf.js character maps and image decoders: kept once used, not before. */
const RUNTIME = 'inkplot-runtime';

const scope = () => new URL(self.registration.scope);

// A new version waits until no page of the old one is open (no skipWaiting): an open page keeps
// the files it was built with, including parts it loads later. Pages load the newest index.html
// from the server anyway (see the fetch handler), so a reload shows a new version at once.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(PRECACHE.map((url) => new Request(new URL(url, scope()), { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('inkplot-shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const base = scope();
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  const path = url.pathname.slice(base.pathname.length);
  if (path.startsWith('api/')) return;

  if (req.mode === 'navigate') {
    // Network first, so that a new version shows at once; the cached app when the server is away.
    event.respondWith(fetch(req).catch(() => caches.match(new URL('index.html', base).href).then((r) => r ?? Response.error())));
    return;
  }
  if (path.startsWith('pdfjs/')) {
    event.respondWith(
      caches.open(RUNTIME).then((cache) =>
        cache.match(req).then(
          (hit) =>
            hit ??
            fetch(req).then((res) => {
              if (res.ok) void cache.put(req, res.clone());
              return res;
            }),
        ),
      ),
    );
    return;
  }
  event.respondWith(caches.match(req).then((hit) => hit ?? fetch(req)));
});
