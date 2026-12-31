// Fa partire l'app subito e anche senza rete.
// I file dell'app arrivano dalla copia sul telefono; dopo ogni avvio la copia viene
// riscaricata tutta insieme, così una nuova versione compare all'avvio successivo.

const APP = 'app', MAP = 'carto';
const STYLE = 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json'; // lo stesso di app.js
const FILES = [
  './', 'style.css', 'app.js', 'geo.js', 'layer.js', 'manifest.webmanifest',
  'maplibre/maplibre-gl.css', 'maplibre/maplibre-gl.mjs', 'maplibre/maplibre-gl-worker.mjs',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];

// addAll scrive tutto o niente: mai una versione metà vecchia e metà nuova.
const download = async () => {
  await (await caches.open(APP)).addAll(FILES.map(url => new Request(url, { cache: 'no-cache' })));
  // Senza lo stile della mappa non si vedono nemmeno i cerchi: va salvato già al primo avvio.
  await (await caches.open(MAP)).add(STYLE).catch(() => {});
};

self.addEventListener('install', event => { self.skipWaiting(); event.waitUntil(download()); });
self.addEventListener('activate', event => event.waitUntil(Promise.all([
  self.clients.claim(),
  caches.delete('mappa'), // la mappa usata prima di CARTO
])));
self.addEventListener('message', event => {
  if (event.data === 'aggiorna') event.waitUntil(download().catch(() => {})); // senza rete resta la copia attuale
});

self.addEventListener('fetch', event => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (url.origin === location.origin) {
    event.respondWith(caches.match(request, { cacheName: APP, ignoreSearch: true }).then(hit => hit ?? fetch(request)));
  } else if (/(^|\.)basemaps\.cartocdn\.com$/.test(url.host) && !/\/\d+\/\d+\/\d+\./.test(url.pathname)) {
    // Stile, caratteri e simboli della mappa. I riquadri no: li conserva già il browser.
    event.respondWith(mapFile(request, request.url === STYLE));
  }
});

// Lo stile contiene gli indirizzi datati di tutto il resto: prima la rete, e la copia salvata se la rete manca o è lentissima.
// Caratteri e simboli non cambiano: se c'è la copia salvata basta quella.
async function mapFile(request, isStyle) {
  const cache = await caches.open(MAP), saved = await cache.match(request);
  if (saved && !isStyle) return saved;
  try {
    const response = await fetch(request, saved && { signal: AbortSignal.timeout(4000) });
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    if (saved) return saved;
    throw error;
  }
}
