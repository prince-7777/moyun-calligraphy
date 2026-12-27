/**
 * MoYun Calligraphy Service Worker v7
 * Strategy designed for instant normal-refresh freshness + fast glyph caching:
 * - HTML / JS / CSS / mutable JSON -> Network-First (cache: 'no-cache'), offline fallback to cache
 *   => ONE single normal F5 / pull-to-refresh ALWAYS loads the latest deployed version!
 * - Immutable index shards (/data/idx/*) & CDN glyph GIFs / WOFF2 fonts -> Cache-First (bounded)
 *   => Instant repeat rendering & zero wasted bandwidth.
 */

const SHELL_CACHE = "moyun-shell-v10";
const SHARD_CACHE = "moyun-shards-v1";
const GLYPH_CACHE = "moyun-glyphs-v2";
const MAX_GLYPH_ENTRIES = 600;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  const valid = new Set([SHELL_CACHE, SHARD_CACHE, GLYPH_CACHE]);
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

  // 1. Third-party calligraphy glyph GIFs & open-source WOFF2/TTF fonts: Cache-First (bounded)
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

  if (url.origin !== self.location.origin) return;

  // 2. Heavy immutable glyph index shards (/data/idx/*.json): Cache-First for instant load
  if (url.pathname.includes("/data/idx/")) {
    event.respondWith(
      caches.open(SHARD_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const resp = await fetch(req);
        if (resp && resp.ok) cache.put(req, resp.clone());
        return resp;
      })
    );
    return;
  }

  // 3. App code & mutable data (HTML / CSS / JS / masters / masterworks / roadmap / s2t / issues):
  //    Network-First with no-cache revalidation so ONE normal refresh ALWAYS gets the latest version!
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      try {
        const fresh = await fetch(req.url, { cache: "no-cache" });
        if (fresh && fresh.ok) {
          cache.put(req, fresh.clone());
          return fresh;
        }
        const hit = await cache.match(req);
        return hit || fresh;
      } catch (_) {
        const hit = await cache.match(req);
        return hit || new Response("Offline", { status: 503 });
      }
    })
  );
});
