/**
 * MoYun Calligraphy Service Worker (Versioned Offline Shell + Bounded Glyph Cache)
 */

const SHELL_CACHE = "moyun-shell-v2";
const DATA_CACHE = "moyun-data-v2";
const GLYPH_CACHE = "moyun-glyphs-v2";
const MAX_GLYPH_ENTRIES = 600;

const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/engine.js",
  "./js/store.js",
  "./js/app.js",
  "./manifest.json",
  "./data/idx/meta.json",
  "./data/masters.json",
  "./data/s2t.json",
  "./data/homographs.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  const valid = new Set([SHELL_CACHE, DATA_CACHE, GLYPH_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxEntries) {
      const excess = keys.length - maxEntries;
      for (let i = 0; i < excess; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch (_) {}
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Never intercept live GitHub API requests
  if (url.hostname === "api.github.com") return;

  // 1. Third-party calligraphy glyph GIFs & open-source WOFF2 fonts: Cache-First (bounded)
  const isGlyphOrFont =
    (url.hostname.includes("jsdelivr.net") || url.hostname === "raw.githubusercontent.com") &&
    /\.(gif|png|woff2|ttf|otf)$/i.test(url.pathname);
  if (isGlyphOrFont) {
    event.respondWith(
      caches.open(GLYPH_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const resp = await fetch(req);
        if (resp && resp.ok) {
          cache.put(req, resp.clone()).then(() => trimCache(GLYPH_CACHE, MAX_GLYPH_ENTRIES));
        }
        return resp;
      })
    );
    return;
  }

  // 2. Same-origin static assets & data shards: Stale-While-Revalidate (instant repeat load + fresh updates)
  if (url.origin === self.location.origin) {
    const targetCache = url.pathname.includes("/data/") ? DATA_CACHE : SHELL_CACHE;
    event.respondWith(
      caches.open(targetCache).then(async (cache) => {
        const hit = await cache.match(req);
        const netPromise = fetch(req)
          .then((resp) => {
            if (resp && resp.ok) cache.put(req, resp.clone());
            return resp;
          })
          .catch(() => null);
        return hit || (await netPromise) || new Response("Offline", { status: 503 });
      })
    );
  }
});
