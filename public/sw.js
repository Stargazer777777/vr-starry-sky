// Versioned, scope-specific caches also work from a static server subdirectory.
const prefix = 'starry-sky:' + self.registration.scope + ':';
const cacheName = prefix + 'sky-2.4.3';
const files = [
  './index.html','./mark.svg','./style.css','./CREDITS.txt',
  './src/app.js','./src/meadow.js','./src/meteors.js','./src/overlays.js','./src/renderer.js','./src/shaders.js',
  './src/celestial.js','./data/nebulae.webp',
  './src/sky.js','./src/sound.js','./src/xr.js','./src/xr-panel.js','./src/resolution.js',
  './src/observation.js','./vendor/astronomy.js','./vendor/tz.js','./data/lroc_color_2k.jpg',
  './data/hyg.bin','./data/constellations.js','./data/deep-sky.js','./data/galaxy-8k.webp','./data/galaxy-4k.webp','./data/milkyway-16k.png',
  './data/horizon.webp','./data/text.woff','./data/title.woff','./data/OFL.txt',
];
const urls = new Set(files.map(f => new URL(f, self.registration.scope).href));
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(files);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k=>k.startsWith(prefix) && k!==cacheName).map(k=>caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  url.search = '';
  if (url.href === self.registration.scope) url.pathname += 'index.html';
  if (!urls.has(url.href)) return;
  e.respondWith((async () => {
    const cache = await caches.open(cacheName);
    try {
      // Revalidate individual files while online so edits to a locally served
      // project aren't masked by a previously installed service worker.
      const response = await fetch(e.request);
      if (response.ok) await cache.put(url.href, response.clone()).catch(()=>{});
      if (response.ok || response.status < 500) return response;
    } catch { /* Offline or the original USB connection was unplugged. */ }
    return (await cache.match(url.href)) || Response.error();
  })());
});
