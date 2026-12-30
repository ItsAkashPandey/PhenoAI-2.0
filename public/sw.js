// Keeps the site's hashed scripts, styles and fonts, and its photos, in the browser, so a
// second visit does not ask for them again. Pages and data always come from the network.
const CACHE = 'phenoai-files-1';
const KEEP = 260;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('phenoai-files-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

async function stored(request, revalidate) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  const fetchAndKeep = async () => {
    const res = await fetch(request);
    if (res.status === 200 && res.type === 'basic') {
      await cache.put(request, res.clone());
      const keys = await cache.keys();
      for (const old of keys.slice(0, Math.max(0, keys.length - KEEP))) await cache.delete(old);
    }
    return res;
  };
  if (!hit) return fetchAndKeep();
  if (revalidate) fetchAndKeep().catch(() => {});
  return hit;
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || request.headers.has('range')) return;
  const path = url.pathname.slice(new URL(self.registration.scope).pathname.length);
  if (path.startsWith('assets/')) e.respondWith(stored(request, false));
  else if (/^(stations|icons|demo)\/.+\.(avif|webp|jpe?g|png|svg)$/.test(path)) e.respondWith(stored(request, true));
});
