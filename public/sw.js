// STRATA service worker: makes the app installable (Chrome needs a fetch handler) and lets it
// work offline.
//
//   - Install keeps the offline page, the manifest, and every logo and icon, so the app never
//     opens offline with broken images.
//   - Build assets and images are cache-first. Build asset names change on every rebuild, so
//     this is safe; images are matched without their query string (Next adds a hash to icons).
//   - Page navigations are network-first: online they are always fresh, and each answer is
//     kept for offline. Offline, the kept copy, then the offline page.
//   - "warm" (sent by the page once it is idle and online) saves the pages a reader may want
//     offline before they visit them: the public pages in the sitemap, every book and free
//     reading, and the journal, highlights and settings shells, with their build assets. At
//     most once a day.
//
// No page's HTML holds anything private: sign-in and every reader's data load in the browser,
// from Firestore, which keeps its own offline copy. Paid reading text is never in a page and
// is cached by the page itself, per account (lib/offline.ts, cache "strata-content-...").
// Cross-origin requests (Firebase, Stripe, fonts elsewhere) are left untouched. Bump CACHE to
// invalidate everything on a breaking change.
const CACHE = "strata-v3";
const KEEP_PREFIX = "strata-content"; // the page's own cache of paid readings
const OFFLINE_URL = "/offline";
const WARM_STAMP = "/__offline/warmed";
const WARM_EVERY_MS = 24 * 60 * 60 * 1000;
const PRECACHE = [
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/strata-logo.svg",
  "/strata-icon.png",
  "/strata-logo-app.png",
  "/icon.svg",
  "/apple-icon.png",
];
// Signed-in pages whose shells load the reader's data in the browser.
const SHELLS = ["/journal", "/highlights", "/settings"];

const STATIC_EXT = /\.(?:svg|png|jpe?g|webp|gif|ico|avif|woff2?|webmanifest)$/i;

function isStatic(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname.startsWith("/images/") ||
    STATIC_EXT.test(url.pathname)
  );
}

// One at a time with a fresh copy, so one missing file never fails the whole install.
async function keepAll(cache, urls) {
  await Promise.all(
    urls.map((url) =>
      cache.add(new Request(url, { cache: "reload" })).catch(() => {}),
    ),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => keepAll(cache, PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE && !key.startsWith(KEEP_PREFIX))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function cacheFirst(request, url) {
  const cache = await caches.open(CACHE);
  const ignoreSearch = !url.pathname.startsWith("/_next/");
  const cached = await cache.match(request, { ignoreSearch });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic") {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    // A note's link carries ?daily=..., a scene ?s=2: the page is the same without them.
    return (
      (await cache.match(request, { ignoreVary: true })) ||
      (await cache.match(request, { ignoreSearch: true, ignoreVary: true })) ||
      (await cache.match(OFFLINE_URL)) ||
      Response.error()
    );
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // leave Firebase, Stripe, fonts alone
  if (url.pathname.startsWith("/api/")) return; // always live

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }
  if (isStatic(url)) {
    event.respondWith(cacheFirst(request, url));
  }
});

// ---------------------------------------------------------------------------
// Warming: save the pages a reader may open offline before they visit them.
// ---------------------------------------------------------------------------

async function pagesToWarm() {
  const paths = new Set(["/", ...SHELLS]);
  try {
    const xml = await (await fetch("/sitemap.xml", { cache: "no-store" })).text();
    for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const path = new URL(match[1].trim()).pathname;
      // Blog posts are long and rarely read offline; the blog index is enough.
      if (path.startsWith("/blog/")) continue;
      paths.add(path);
    }
  } catch {
    // No sitemap: the home page and the shells are still worth keeping.
  }
  return [...paths];
}

async function warmPage(cache, path) {
  const response = await fetch(path, { credentials: "same-origin" });
  if (!response.ok || response.type !== "basic") return;
  const html = await response.clone().text();
  await cache.put(path, response);
  // The build assets and pictures the page needs, so it renders and runs offline. Pictures
  // include a reading's illustrations, named in its data before anyone opens them.
  const assets = new Set();
  for (const match of html.matchAll(
    /\/(?:_next\/static|images|icons)\/[^"'\s)\\,]+/g,
  )) {
    assets.add(match[0]);
  }
  for (const asset of assets) {
    if (await cache.match(asset)) continue;
    await cache.add(asset).catch(() => {});
  }
}

async function warm() {
  const cache = await caches.open(CACHE);
  const stamp = await cache.match(WARM_STAMP);
  if (stamp) {
    const at = Number(await stamp.text());
    if (Date.now() - at < WARM_EVERY_MS) return;
  }
  const paths = await pagesToWarm();
  // A few at a time, so warming never crowds out what the reader is doing.
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const path = paths[next++];
      await warmPage(cache, path).catch(() => {});
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  await cache.put(WARM_STAMP, new Response(String(Date.now())));
}

let warming = null;

self.addEventListener("message", (event) => {
  if (event.data === "warm") {
    warming = warming || warm().finally(() => {
      warming = null;
    });
    event.waitUntil(warming);
  }
});

// The daily note. The server sends one encrypted push a day; the payload carries only the
// lock-screen verse, its reference, and where a tap should land. Nothing private rides in it.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" ? data.title : "STRATA";
  const body = typeof data.body === "string" ? data.body : "";
  const url =
    typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: typeof data.tag === "string" ? data.tag : "strata-daily",
      data: { url },
    }),
  );
});

// A tap opens the note's passage. If STRATA is already open, reuse that window rather than
// stacking a second one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    event.notification.data?.url || "/",
    self.location.origin,
  );
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (
            new URL(client.url).origin === self.location.origin &&
            "navigate" in client
          ) {
            return client
              .navigate(target.href)
              .then((c) => (c || client).focus());
          }
        }
        return self.clients.openWindow(target.href);
      }),
  );
});
