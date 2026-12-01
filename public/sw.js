const IS_PRECACHED_BUILD = Boolean(self.__CACHE_VERSION);
const CACHE_VERSION = self.__CACHE_VERSION || 'designer-shell-dev-v2';
const PRECACHE_URLS = Array.isArray(self.__PRECACHE_MANIFEST)
  ? self.__PRECACHE_MANIFEST
  : ['/', '/index.html', '/manifest.json', '/favicon.ico'];

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then(async (cache) => {
        const batchSize = 8;
        for (let i = 0; i < PRECACHE_URLS.length; i += batchSize) {
          const batch = PRECACHE_URLS.slice(i, i + batchSize);
          await Promise.all(
            batch.map((url) =>
              fetch(url, { cache: 'reload' })
                .then((res) => {
                  if (res && res.ok) {
                    return cache.put(url, res);
                  }
                })
                .catch(() => {})
            )
          );
        }
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('designer-shell-') && key !== CACHE_VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__/auth/')) return;
  if (url.pathname === '/sw.js') return;
  if (
    url.pathname === '/symbolicate' ||
    url.pathname === '/logs' ||
    url.pathname === '/status' ||
    url.pathname.endsWith('.hot-update.js') ||
    url.pathname.endsWith('.hot-update.json')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put('/index.html', clone)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_VERSION);
          return (
            (await cache.match('/index.html')) ||
            (await cache.match('/')) ||
            new Response('Offline', { status: 503, statusText: 'Offline' })
          );
        })
    );
    return;
  }

  const isDevDynamicBundle =
    !IS_PRECACHED_BUILD || url.pathname.endsWith('.bundle') || url.pathname.startsWith('/node_modules/');

  if (isDevDynamicBundle) {
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        try {
          const response = await fetch(request);
          if (response && response.ok && response.type === 'basic') {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch (err) {
          const cached = await cache.match(request);
          if (cached) return cached;
          throw err;
        }
      })
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_VERSION).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      } catch (err) {
        if (cached) return cached;
        throw err;
      }
    })
  );
});
