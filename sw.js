// Our own files: always the newest when the server is reachable, else the saved copy.
// Hand-tracking library and model: versioned URLs that never change, so saved once.
const APP = "chirotone-app-v1";
const TRACKING = "chirotone-tracking-v1";
const SHELL = [
  "./", "style.css", "manifest.webmanifest",
  "js/app.js", "js/hands.js", "js/synth.js", "js/tracker.js", "js/bitcrusher.js",
  "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
];
const TRACKING_URLS = [
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@",
  "https://storage.googleapis.com/mediapipe-models/",
];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(APP).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))));
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith("chirotone-") && k !== APP && k !== TRACKING) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  if (TRACKING_URLS.some((u) => request.url.startsWith(u))) e.respondWith(savedFirst(e));
  else if (new URL(request.url).origin === self.location.origin) e.respondWith(newestFirst(e));
});

function save(e, name, response) {
  if (response.ok || response.type === "opaque") {
    const copy = response.clone();
    e.waitUntil(caches.open(name).then((c) => c.put(e.request, copy)).catch(() => {}));
  }
  return response;
}
async function savedFirst(e) {
  return (await caches.match(e.request)) ?? save(e, TRACKING, await fetch(e.request));
}
async function newestFirst(e) {
  try {
    const response = await fetch(e.request, e.request.mode === "navigate" ? {} : { cache: "no-cache" });
    if (!response.ok) return response;
    // Otherwise the browser may reuse its own copy without asking us, and mix old files with new.
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-cache");
    return save(e, APP, new Response(response.body, { status: response.status, headers }));
  } catch (err) {
    const hit = await caches.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}
