// Offline-first service worker. The app shell is cached on install and replaced as a whole when a new
// version is published. Clips and photos are saved by the page (saveAll in app.js) under their full
// address including the content hash, so a re-recorded clip never plays from a stale copy.
const VERSION = "a578bdec8dc7";
// All apps of one GitHub Pages account share one origin and with it one cache storage. So every cache of
// this app carries its prefix, and only caches with this prefix are ever deleted here.
const PREFIX = "busguide-";
const SHELL_CACHE = PREFIX + "shell-" + VERSION;
const MEDIA_CACHE = PREFIX + "media-v1";
// The names this app used before it had a prefix; cleared away once.
const LEGACY = /^(shell-[0-9a-f]{12}|media-v1)$/;
const SHELL = [
  "./", "index.html", "app.js", "app.css",
  "data/places.json", "data/tours.json", "data/map.json", "data/meta.json",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
  "fonts/barlow-condensed-latin-700-normal.woff2", "fonts/barlow-latin-400-normal.woff2",
  "fonts/barlow-latin-600-normal.woff2",
];

self.addEventListener("install", event => {
  // "reload" skips the browser's HTTP cache, which could still hold the previous version.
  event.waitUntil(caches.open(SHELL_CACHE)
    .then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => (key.startsWith(PREFIX) || LEGACY.test(key)) && key !== SHELL_CACHE && key !== MEDIA_CACHE)
      .map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

// Audio elements ask for byte ranges (Safari insists on it), so a cached file is answered in slices.
async function rangeResponse(request, cached) {
  const buffer = await cached.arrayBuffer();
  const match = /bytes=(\d*)-(\d*)/.exec(request.headers.get("range"));
  const size = buffer.byteLength;
  if (!match || (match[1] === "" && match[2] === "")) {
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  }
  const start = match[1] === "" ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === "" || match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  }
  return new Response(buffer.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": cached.headers.get("Content-Type") || "audio/mpeg",
      "Content-Length": String(end - start + 1),
      "Content-Range": "bytes " + start + "-" + end + "/" + size,
      "Accept-Ranges": "bytes",
    },
  });
}

async function answer(request) {
  const url = new URL(request.url);
  if (/\/(audio|img)\//.test(url.pathname)) {
    // No ignoreSearch: the hash in the address decides whether the saved copy is the right one.
    const saved = await (await caches.open(MEDIA_CACHE)).match(request.url);
    if (saved) return request.headers.has("range") ? rangeResponse(request, saved) : saved;
    return fetch(request);
  }
  const shell = await caches.open(SHELL_CACHE);
  const cached = await shell.match(request.url);
  if (cached) return cached;
  try {
    return await fetch(request);
  } catch (error) {
    if (request.mode === "navigate") {
      const start = await shell.match("./");
      if (start) return start;
    }
    throw error;
  }
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  event.respondWith(answer(request));
});
