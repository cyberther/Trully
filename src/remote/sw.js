// Telecomanda se deschide și când Trully nu răspunde la adresa veche (calculatorul a primit alt IP, de exemplu):
// pagina vine din memoria telefonului, apoi își caută singură Trully în rețea. Cererile de date nu trec pe aici.
const CACHE = 'trully-remote-v1';
const SHELL = ['./', 'remote.css', 'remote.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const scope = new URL(self.registration.scope);
const isShell = (url) => url.origin === scope.origin && url.pathname.startsWith(scope.pathname)
  && SHELL.some((p) => url.pathname === new URL(p, scope).pathname);

// întâi rețeaua (pagina e mereu cea din versiunea de Trully care rulează), memoria doar dacă nu răspunde în 3 s
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !isShell(url)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { signal: AbortSignal.timeout(3000), cache: 'no-store' });
      if (res.ok) cache.put(e.request, res.clone()).catch(() => {});
      return res;
    } catch (_) {
      return (await cache.match(e.request, { ignoreSearch: true })) || Response.error();
    }
  })());
});
