const CACHE_NAME = "jellytag-pwa-v148";
const PRECACHE_URLS = [
  "/",
  "/static/manifest.json",
  "/static/favicon.svg?v=3",
  "/favicon.ico?v=3",
  "/static/icon-192.png",
  "/static/icon-maskable-192.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            fetch(url, { cache: "reload" }).then((res) => {
              if (res && res.ok) return cache.put(url, res);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Ne jamais mettre en cache les appels API ni les flux audio
  if (url.pathname.startsWith("/api/")) return;

  // Icônes et manifeste : Cache-First
  if (
    url.pathname.startsWith("/icon-") ||
    url.pathname.startsWith("/static/icon-") ||
    url.pathname === "/favicon.ico" ||
    url.pathname === "/static/favicon.webp" ||
    url.pathname === "/static/favicon.png" ||
    url.pathname === "/static/favicon.svg" ||
    url.pathname === "/static/manifest.json"
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  // Partage Web Share Target : toujours passer par le réseau / application
  if (
    url.pathname === "/" &&
    (url.searchParams.has("share_url") ||
      url.searchParams.has("share_text") ||
      url.searchParams.has("share_title"))
  ) {
    return;
  }

  // Pages et scripts applicatifs : Network-First avec repli hors-ligne propre
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => {
          if (cached) return cached;
          // Ne renvoie "/" en secours QUE pour une navigation HTML (jamais pour un fichier .js ou .css !)
          if (req.mode === "navigate") {
            return caches.match("/");
          }
          return Response.error();
        })
      )
  );
});