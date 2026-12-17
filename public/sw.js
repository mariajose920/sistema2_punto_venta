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

// Avisos (notificaciones push): se muestran aunque la app esté cerrada
self.addEventListener("push", (event) => {
  let datos = {};
  try { datos = event.data ? event.data.json() : {}; } catch (e) { datos = { titulo: "Balague Group", cuerpo: event.data ? event.data.text() : "" }; }
  const titulo = datos.titulo || "Balague Group";
  event.waitUntil(
    self.registration.showNotification(titulo, {
      body: datos.cuerpo || "",
      icon: "/icons/icon-192x192.png",
      badge: "/icons/icon-192x192.png",
      tag: datos.tag || "aviso",
      renotify: false,
      data: { url: datos.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destino = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((ventanas) => {
      for (const v of ventanas) {
        if (v.url.startsWith(self.location.origin) && "focus" in v) {
          v.navigate(destino).catch(() => {});
          return v.focus();
        }
      }
      return self.clients.openWindow(destino);
    })
  );
});
