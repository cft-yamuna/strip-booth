/*
 * Garden After Dark — Strip Photobooth
 * Service worker: precaches the app shell and serves the booth offline.
 *
 * Bump CACHE_NAME when the fixed assets in CORE_ASSETS change so installed
 * booths pick up the new files.
 */
const CACHE_NAME = "strip-booth-v1";

const CORE_ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon-180.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/theme/bcg-logo.png",
  "/theme/garden-logo.png",
  "/theme/result-print.png",
  "/theme/result-home.png",
  "/theme/strip-template.png",
  "/theme/garden-booth-background.webp",
  "/theme/garden-start-background.webp",
  "/fonts/cormorant-400.ttf",
  "/fonts/cormorant-500.ttf",
  "/fonts/cormorant-600.ttf",
  "/fonts/great-vibes.ttf",
];

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Strip Booth is offline</title>
    <style>
      html, body { height: 100%; margin: 0; }
      body {
        display: grid;
        place-items: center;
        background: #04222b;
        color: #f7f4ea;
        font-family: Georgia, serif;
        text-align: center;
        padding: 24px;
      }
      h1 { font-size: clamp(28px, 5vw, 56px); margin: 0 0 12px; }
      p { color: rgba(240, 246, 244, 0.76); font-size: 18px; margin: 0; }
    </style>
  </head>
  <body>
    <main>
      <h1>Reconnecting&hellip;</h1>
      <p>The booth could not reach the photo server. Check the connection and reload.</p>
    </main>
  </body>
</html>`;

function isBypassed(url) {
  if (url.pathname === "/sw.js") return true;
  // Vite dev server internals must never be served from the cache.
  if (url.pathname.startsWith("/@")) return true;
  const params = url.searchParams;
  return params.has("t") || params.has("import") || params.has("direct");
}

function isImmutable(url) {
  return ["/assets/", "/fonts/", "/icons/", "/theme/"].some((prefix) =>
    url.pathname.startsWith(prefix)
  );
}

async function warmShell(cache) {
  try {
    const response = await fetch("/", { cache: "reload" });
    if (!response.ok) return;

    const html = await response.clone().text();
    await cache.put("/", response);

    const urls = new Set();
    for (const match of html.matchAll(/(?:src|href)="(\/[^"]*)"/g)) {
      urls.add(match[1]);
    }

    await Promise.allSettled(
      [...urls].map(async (path) => {
        const url = new URL(path, self.location.origin);
        if (url.pathname === "/" || isBypassed(url)) return;
        const asset = await fetch(url.href, { cache: "reload" });
        if (asset.ok) await cache.put(url.href, asset);
      })
    );
  } catch (error) {
    // Offline installs still work from whatever was cached.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.allSettled(
        CORE_ASSETS.map(async (asset) => {
          const response = await fetch(asset, { cache: "reload" });
          if (response.ok) await cache.put(asset, response);
        })
      );
      await warmShell(cache);
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

async function handleNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put("/", response.clone());
    return response;
  } catch (error) {
    const cached =
      (await cache.match(request)) ||
      (await cache.match("/")) ||
      (await cache.match("/index.html"));

    return (
      cached ||
      new Response(OFFLINE_HTML, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      })
    );
  }
}

async function handleCacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    return new Response("", { status: 504, statusText: "Offline" });
  }
}

async function handleNetworkFirstAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    return cached || new Response("", { status: 504, statusText: "Offline" });
  }
}

function handleStaleWhileRevalidate(event) {
  const cachePromise = caches.open(CACHE_NAME);
  const networkUpdate = cachePromise.then(async (cache) => {
    const response = await fetch(event.request);
    if (response.ok) await cache.put(event.request, response.clone());
    return response;
  });

  event.waitUntil(networkUpdate.catch(() => {}));
  event.respondWith(
    (async () => {
      const cache = await cachePromise;
      const cached = await cache.match(event.request);
      if (cached) return cached;

      try {
        return await networkUpdate;
      } catch (error) {
        return new Response("", { status: 504, statusText: "Offline" });
      }
    })()
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (isBypassed(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (isImmutable(url)) {
    event.respondWith(handleCacheFirst(request));
    return;
  }

  // Vite serves source modules from /src during development. Keep those fresh
  // but still usable offline.
  if (url.pathname.startsWith("/src/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(handleNetworkFirstAsset(request));
    return;
  }

  // Everything else (dev modules, manifest) revalidates in the background.
  handleStaleWhileRevalidate(event);
});
