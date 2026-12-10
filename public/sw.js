const CACHE_NAME = 'posmaster-v2';

const STATIC_ASSETS = [
  '/',
  '/login',
];

// Instalar service worker
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch(() => {
        console.log('Some static assets failed to cache');
      });
    })
  );
  self.skipWaiting();
});

// Activar service worker
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Interceptar peticiones
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);

  // No cachear peticiones a Supabase
  if (url.hostname.includes('supabase')) {
    event.respondWith(
      fetch(event.request).catch(() => {
        return new Response(JSON.stringify({ error: 'offline' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
    return;
  }

  // Las respuestas de la API nunca se guardan
  if (url.pathname.startsWith('/api/')) return;

  const guardar = (response) => {
    if (response && response.status === 200 && response.type === 'basic') {
      const copia = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copia));
    }
    return response;
  };

  // Archivos con nombre único e íconos: primero la memoria
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(event.request).then((guardada) => guardada || fetch(event.request).then(guardar))
    );
    return;
  }

  // Páginas y datos: primero la versión nueva; la memoria solo si no hay internet
  event.respondWith(
    fetch(event.request)
      .then(guardar)
      .catch(() => caches.match(event.request).then((guardada) => guardada || new Response('', { status: 503 })))
  );
});

// Handle messages from clients
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
