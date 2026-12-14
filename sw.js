// Service Worker de senda-mtb
// - Guarda el núcleo y los dominios diferidos para mantener la app disponible sin conexión.
// - Los mapas offline (teselas del IGN) se guardan en IndexedDB desde la propia aplicación.
// prepare-web.js sustituye la versión y el hash del service worker en cada build.
const SHELL = 'mtbpro-shell-v__APP_VERSION__-v18-__SW_HASH__';
const SHELL_PREFIX = 'mtbpro-shell-';
const ROUTING_GRAPH_CACHE = 'mtbpro-routing-graphs-v1';
const ROUTING_ENGINE_CACHE = 'mtbpro-routing-engine-v1';
const ROUTING_ENGINE_PREFIX = 'mtbpro-routing-engine-';
const CLOUD_SERVER = '__CLOUD_SERVER__';
const GRAPH_SERVER = '__GRAPH_SERVER__';

const DEFERRED_APP_URLS = [
  'app/community.bundle.js',
  'app/tools.bundle.js',
  'lib/chart.umd.js',
  'lib/fit.js'
];

const ON_DEMAND_LIBRARY_URLS = [
  'lib/maplibre-gl.css',
  'lib/maplibre-gl.js',
  'lib/maplibre-gl-worker.mjs'
];

const ROUTING_ENGINE_URLS = [
  'lib/route-engine.js',
  'lib/worker.js',
  'lib/valhalla-browser.wasm'
];

const SHELL_URLS = [
  './',
  'index.html',
  'manifest.json',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'estrella-galicia.svg',
  'app/styles.css',
  'app/dashboard.css',
  'app/routes-hero-mountains.webp',
  'app/community-hero.webp',
  'app/stats-hero.webp',
  'app/home-hero.webp',
  'app/profile-hero.webp',
  'app/route-files.js',
  'app/route-files-worker.js',
  'app/activity-icons/mtb.png',
  'app/activity-icons/hiking.png',
  'app/activity-icons/road.png',
  'app/activity-icons/horse.png',
  'app/activity-icons/running.png',
  'app/activity-icons/indoor.png',
  'lib/native-app.js',
  'lib/native-gps-diagnostic.js',
  'app/core.bundle.js',
  ...DEFERRED_APP_URLS,
  'lib/ble.js',
  'lib/leaflet/leaflet.css',
  'lib/leaflet/leaflet.js',
  'lib/leaflet/leaflet.markercluster.js',
  'lib/leaflet/MarkerCluster.css',
  'lib/leaflet/MarkerCluster.Default.css',
  'lib/leaflet/leaflet-rotate.umd.min.js',
  'lib/leaflet/images/layers.png',
  'lib/leaflet/images/layers-2x.png',
  'lib/leaflet/images/marker-icon.png',
  'lib/leaflet/images/marker-icon-2x.png',
  'lib/leaflet/images/marker-shadow.png'
];

const APP_SCOPE = new URL(self.registration.scope);
const APP_PATHS = new Set(SHELL_URLS
  .concat(ON_DEMAND_LIBRARY_URLS)
  .filter(url => !/^https?:\/\//i.test(url))
  .map(url => new URL(url, APP_SCOPE).pathname));
const ROUTING_ENGINE_PATHS = new Set(ROUTING_ENGINE_URLS
  .map(url => new URL(url, APP_SCOPE).pathname));

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(SHELL)
      .then(cache => Promise.all(SHELL_URLS.map(async url => {
        const response = await fetch(url);
        if (!isCacheableResponse(response)) {
          throw new Error(`No se pudo almacenar el recurso esencial ${url}`);
        }
        await cache.put(url, response);
      })))
      .catch(async error => {
        await caches.delete(SHELL);
        throw error;
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(async keys => {
        const obsoleteCaches = keys.filter(k =>
          (k.startsWith(SHELL_PREFIX) && k !== SHELL)
          || (k.startsWith(ROUTING_ENGINE_PREFIX) && k !== ROUTING_ENGINE_CACHE));
        await preserveRoutingEngineAssets(obsoleteCaches);
        await Promise.all(obsoleteCaches.map(k => caches.delete(k)));
      })
      .then(() => self.clients.claim())
  );
});

async function preserveRoutingEngineAssets(sourceCacheNames) {
  if (!sourceCacheNames.length) return;
  const engineCache = await caches.open(ROUTING_ENGINE_CACHE);
  for (const asset of ROUTING_ENGINE_URLS) {
    const assetUrl = new URL(asset, APP_SCOPE).href;
    const currentResponse = await engineCache.match(assetUrl);
    if (currentResponse && currentResponse.ok) continue;
    for (const cacheName of sourceCacheNames) {
      const sourceCache = await caches.open(cacheName);
      const response = await sourceCache.match(assetUrl);
      if (response && response.ok) {
        await engineCache.put(assetUrl, response);
        break;
      }
    }
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (isRoutingGraphRequest(req, url)) {
    e.respondWith(routingGraphNetworkFirst(req, url));
    return;
  }
  if (isRoutingEngineRequest(req, url)) {
    e.respondWith(routingEngineNetworkFirst(req));
    return;
  }
  if (isAppRequest(req, url)) {
    e.respondWith(networkFirstInCache(req, SHELL));
  }
});

function isRoutingEngineRequest(req, url) {
  return url.origin === APP_SCOPE.origin
    && !url.search
    && req.cache !== 'no-store'
    && !req.headers.has('authorization')
    && ROUTING_ENGINE_PATHS.has(url.pathname);
}

async function routingEngineNetworkFirst(req) {
  let cache = null;
  try {
    cache = await caches.open(ROUTING_ENGINE_CACHE);
  } catch (error) {
    console.warn('No se pudo abrir la caché del motor de routing:', error);
  }
  try {
    const response = await fetch(req);
    if (cache && response.status === 200 && isCacheableResponse(response)) {
      try {
        await cache.put(req, response.clone());
      } catch (error) {
        console.warn('No se pudo guardar el motor de routing en caché:', error);
      }
    }
    return response;
  } catch (error) {
    if (!cache) return Response.error();
    try {
      return (await cache.match(req)) || Response.error();
    } catch (cacheError) {
      console.warn('No se pudo leer la caché del motor de routing:', cacheError);
      return Response.error();
    }
  }
}

function isRoutingGraphRequest(req, url) {
  return url.origin === APP_SCOPE.origin
    && url.pathname.startsWith(new URL('api/mtb/navigation/graphs/', APP_SCOPE).pathname)
    && !url.search
    && !req.headers.has('authorization')
    && req.cache !== 'no-store';
}

async function routingGraphNetworkFirst(req, url) {
  let cache = null;
  try {
    cache = await caches.open(ROUTING_GRAPH_CACHE);
  } catch (error) {
    console.warn('No se pudo abrir la caché de grafos de routing:', error);
  }
  const relativePath = url.pathname.slice(APP_SCOPE.pathname.length);
  const upstreamUrl = new URL(relativePath, `${String(GRAPH_SERVER || CLOUD_SERVER).replace(/\/+$/, '')}/`);
  const upstreamRequest = new Request(upstreamUrl, {
    method: 'GET',
    headers: req.headers,
    mode: 'cors',
    credentials: 'omit',
    cache: req.cache,
    signal: req.signal
  });
  try {
    const response = await fetch(upstreamRequest);
    if (response.status >= 500 && response.status < 600 && cache && !req.headers.has('range')) {
      try {
        const cached = await cache.match(req);
        if (cached) return cached;
      } catch (cacheError) {
        console.warn('No se pudo leer la caché de grafos de routing:', cacheError);
      }
    }
    if (cache && response.status === 200 && !req.headers.has('range') && isCacheableResponse(response)) {
      try {
        await cache.put(req, response.clone());
      } catch (error) {
        console.warn('No se pudo guardar el grafo de routing en caché:', error);
      }
    }
    return response;
  } catch (error) {
    if (error && error.name === 'AbortError') throw error;
    if (!cache) return Response.error();
    try {
      return (await cache.match(req)) || Response.error();
    } catch (cacheError) {
      console.warn('No se pudo leer la caché de grafos de routing:', cacheError);
      return Response.error();
    }
  }
}

function isAppRequest(req, url) {
  if (url.origin !== APP_SCOPE.origin || isExcludedAppPath(url)) return false;
  if (req.cache === 'no-store' || req.headers.has('authorization')) return false;
  if (req.mode === 'navigate') {
    return !url.search && (url.pathname === APP_SCOPE.pathname
      || url.pathname === new URL('index.html', APP_SCOPE).pathname);
  }
  return APP_PATHS.has(url.pathname) && hasOnlyVersionQuery(url);
}

function isExcludedAppPath(url) {
  const relativePath = url.pathname.startsWith(APP_SCOPE.pathname)
    ? url.pathname.slice(APP_SCOPE.pathname.length)
    : url.pathname;
  return relativePath.split('/').some(segment => /^(api|auth|oauth|login|logout)$/i.test(segment));
}

function hasOnlyVersionQuery(url) {
  if (!url.search) return true;
  const params = Array.from(url.searchParams.entries());
  return params.length === 1 && params[0][0] === 'v' && params[0][1] !== '';
}

function appCacheKey(req) {
  const url = new URL(req.url);
  if (APP_PATHS.has(url.pathname) && hasOnlyVersionQuery(url)) url.search = '';
  return url.href;
}

function isCacheableResponse(response) {
  if (!response || !response.ok || response.headers.get('Vary') === '*') return false;
  const cacheControl = response.headers.get('Cache-Control') || '';
  return !/(?:^|,)\s*(?:private|no-store)(?:\s|=|,|$)/i.test(cacheControl);
}

async function networkFirstInCache(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cacheKey = appCacheKey(req);
  let response;
  try {
    response = await fetch(req);
  } catch (error) {
    return (await cache.match(cacheKey)) || Response.error();
  }
  if (response.status >= 500) return (await cache.match(cacheKey)) || response;
  if (isCacheableResponse(response)) {
    try { await cache.put(cacheKey, response.clone()); }
    catch (error) { console.warn('No se pudo guardar en caché el recurso de la app:', error); }
  }
  return response;
}

async function networkFirst(req) {
  return networkFirstInCache(req, SHELL);
}
