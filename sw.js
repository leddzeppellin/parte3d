// Service worker do Parte3D: deixa o app abrir e funcionar sem internet depois da primeira visita.
//
// - Arquivos do próprio app (mesma origem): rede primeiro, para cada push na VPS aparecer na hora; sem rede, usa a
//   última cópia guardada.
// - Bibliotecas do CDN (jsdelivr, sempre com versão fixa no endereço): cache primeiro; só baixa se ainda não tiver.
// Na instalação já guarda a página, o CSS, os módulos do app e as bibliotecas; o resto entra no cache ao ser usado.
const CACHE = 'parte3d-v18';

const APP = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/favicon.svg', 'icons/marca/mascote-160.png', 'icons/marca/mascote-256.png',
  'src/main.js', 'src/state.js', 'src/viewer.js', 'src/printers.js', 'src/jointeditor.js', 'src/importreport.js', 'src/scenekeeper.js',
  'src/io/load.js', 'src/io/scenestore.js', 'src/io/threemf.js', 'src/io/paint.js', 'src/io/painttree.js', 'src/io/export.js',
  'src/geo/worker.js', 'src/geo/client.js', 'src/geo/mesh.js', 'src/geo/transform.js', 'src/geo/painttools.js', 'src/geo/colorparts.js',
  'src/geo/assemble.js', 'src/geo/contour.js', 'src/geo/curvecut.js', 'src/geo/cutplane.js', 'src/geo/font.js', 'src/geo/segment.js', 'src/geo/layflat.js', 'src/geo/pins.js',
];
const CDN = [
  'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/OrbitControls.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/STLLoader.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/OBJLoader.js',
  'https://cdn.jsdelivr.net/npm/three-mesh-bvh@0.8.3/src/index.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/fonts/droid/droid_sans_bold.typeface.json',
  'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/manifold.js',
  'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/manifold.wasm',
  'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Um arquivo que falhar (ex.: não existe neste deploy) não impede a instalação
    await Promise.all([...APP, ...CDN].map((u) => cache.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) e.respondWith(networkFirst(req));
  else if (url.hostname === 'cdn.jsdelivr.net') e.respondWith(cacheFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    // Sem rede: a cópia guardada (o endereço pode vir com ?parâmetros, ex.: ?r=1)
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}
