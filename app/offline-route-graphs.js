'use strict';

const ROUTING_GRAPH_CACHE_NAME = 'mtbpro-routing-graphs-v1';
const ROUTING_GRAPH_META_CACHE_NAME = 'mtbpro-routing-graph-index-v1';
const ROUTING_GRAPH_PENDING_REGIONS_KEY = 'mtbpro-routing-graphs-pending-v1';
const ROUTING_ENGINE_CACHE_NAME = 'mtbpro-routing-engine-v1';
const ROUTING_ENGINE_VERSION = 1;
const ROUTING_GRAPH_SUPPORTED_SCHEMA = 1;
const ROUTING_ENGINE_COMPATIBILITY = 'valhalla-browser-v1';
const ROUTING_ENGINE_ASSETS = ['lib/route-engine.js', 'lib/worker.js', 'lib/valhalla-browser.wasm'];
const ROUTING_GRAPH_CATALOG_PATH = 'api/mtb/navigation/graphs/catalog.json';
const ROUTING_GRAPH_STORAGE_RESERVE_BYTES = 128 * 1024 * 1024;
const ROUTING_GRAPH_MAX_CONCURRENT_DOWNLOADS = 2;
let routingGraphDownloadController = null;
let routingGraphDownloadCancelled = false;
let routingGraphStatusRevision = 0;
let routingGraphPendingRetryPromise = null;

function routingGraphAppUrl(path) {
    return new URL(path, document.baseURI);
}

function routingGraphMarkerUrl(region) {
    return routingGraphAppUrl(`api/mtb/navigation/graphs/.installed/${encodeURIComponent(region)}.json`);
}

function validateRoutingGraphCatalog(catalog) {
    if (!catalog || catalog.schema !== 1 || !catalog.regions || typeof catalog.regions !== 'object') {
        throw new Error('El catálogo de grafos offline no tiene un formato válido.');
    }
    const regions = {};
    for (const [region, entry] of Object.entries(catalog.regions)) {
        if (!Object.prototype.hasOwnProperty.call(REGION_BOUNDS, region)
            || !entry || typeof entry !== 'object'
            || typeof entry.release !== 'string'
            || !/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(entry.release)
            || typeof entry.manifest !== 'string') continue;
        const manifestUrl = new URL(entry.manifest, routingGraphAppUrl(ROUTING_GRAPH_CATALOG_PATH));
        const graphsRoot = routingGraphAppUrl('api/mtb/navigation/graphs/').pathname;
        if (manifestUrl.origin !== location.origin
            || !manifestUrl.pathname.startsWith(graphsRoot)
            || !manifestUrl.pathname.endsWith(`/${entry.release}/manifest.json`)) continue;
        regions[region] = { ...entry, manifestUrl: manifestUrl.href };
    }
    return { schema: 1, regions };
}

async function loadRoutingGraphCatalog() {
    const url = routingGraphAppUrl(ROUTING_GRAPH_CATALOG_PATH);
    const response = await fetch(url.href, { cache: 'no-cache' });
    if (response.status === 404) {
        throw new Error('No hay un catálogo de grafos offline publicado para este servidor.');
    }
    if (!response.ok) throw new Error('No se pudo consultar el catálogo de grafos offline.');
    return validateRoutingGraphCatalog(await response.json());
}

function routingGraphReadPendingRegions() {
    try {
        if (typeof localStorage === 'undefined') return [];
        const stored = localStorage.getItem(ROUTING_GRAPH_PENDING_REGIONS_KEY);
        if (!stored) return [];
        const regions = JSON.parse(stored);
        if (!Array.isArray(regions)) {
            console.warn('La lista de grafos pendientes no tiene un formato válido.');
            return [];
        }
        return Array.from(new Set(regions.filter(region =>
            typeof region === 'string' && Object.prototype.hasOwnProperty.call(REGION_BOUNDS, region)
        )));
    } catch (error) {
        console.warn('No se pudo leer la lista de grafos pendientes:', error);
        return [];
    }
}

function routingGraphWritePendingRegions(regions) {
    try {
        if (typeof localStorage === 'undefined') return false;
        localStorage.setItem(ROUTING_GRAPH_PENDING_REGIONS_KEY, JSON.stringify(regions));
        return true;
    } catch (error) {
        console.error('No se pudo guardar la lista de grafos pendientes:', error);
        return false;
    }
}

function routingGraphMarkPendingRegion(region) {
    const pending = routingGraphReadPendingRegions();
    if (!pending.includes(region)) pending.push(region);
    return routingGraphWritePendingRegions(pending);
}

function routingGraphClearPendingRegion(region) {
    return routingGraphWritePendingRegions(
        routingGraphReadPendingRegions().filter(pendingRegion => pendingRegion !== region)
    );
}

function routingGraphRegionName(region) {
    const regionSelect = $('offline-region');
    const option = regionSelect && regionSelect.value === region && regionSelect.options
        && regionSelect.options[regionSelect.selectedIndex];
    return option ? (option.textContent || option.text || region) : region;
}

async function isRoutingEngineAvailable() {
    if (!('caches' in window)) return false;
    const cache = await caches.open(ROUTING_ENGINE_CACHE_NAME);
    const matches = await Promise.all(
        ROUTING_ENGINE_ASSETS.map(asset => cache.match(routingGraphAppUrl(asset).href))
    );
    return matches.every(response => Boolean(response && response.ok));
}

async function getInstalledRoutingGraph(region) {
    if (!('caches' in window)) return null;
    const cache = await caches.open(ROUTING_GRAPH_META_CACHE_NAME);
    const markerUrl = routingGraphMarkerUrl(region).href;
    const response = await cache.match(markerUrl);
    if (!response) return null;
    try {
        const marker = await response.json();
        if (!marker || marker.region !== region
            || typeof marker.release !== 'string'
            || typeof marker.manifestUrl !== 'string') return null;
        if ((marker.schema !== undefined && marker.schema !== ROUTING_GRAPH_SUPPORTED_SCHEMA)
            || (marker.engineVersion !== undefined && marker.engineVersion !== ROUTING_ENGINE_VERSION)
            || (marker.engineCacheName !== undefined && marker.engineCacheName !== ROUTING_ENGINE_CACHE_NAME)
            || (marker.engineCompatibility !== undefined
                && marker.engineCompatibility !== ROUTING_ENGINE_COMPATIBILITY)) return null;
        if (!(await isRoutingEngineAvailable())) {
            return null;
        }
        const compatibleMarker = {
            ...marker,
            schema: ROUTING_GRAPH_SUPPORTED_SCHEMA,
            engineVersion: ROUTING_ENGINE_VERSION,
            engineCacheName: ROUTING_ENGINE_CACHE_NAME,
            engineCompatibility: ROUTING_ENGINE_COMPATIBILITY
        };
        if (marker.schema !== compatibleMarker.schema
            || marker.engineVersion !== compatibleMarker.engineVersion
            || marker.engineCacheName !== compatibleMarker.engineCacheName
            || marker.engineCompatibility !== compatibleMarker.engineCompatibility) {
            await cache.put(markerUrl, new Response(JSON.stringify(compatibleMarker), {
                headers: { 'Content-Type': 'application/json' }
            }));
        }
        return compatibleMarker;
    } catch (error) {
        console.warn('No se pudo leer el estado del grafo offline:', error);
        return null;
    }
}

async function cacheRoutingEngineAssets(signal) {
    const cache = await caches.open(ROUTING_ENGINE_CACHE_NAME);
    for (const asset of ROUTING_ENGINE_ASSETS) {
        const url = routingGraphAppUrl(asset);
        const response = await fetch(url.href, { signal, cache: 'reload' });
        if (response.status !== 200 || response.type === 'opaque') {
            throw new Error('No se pudo preparar el motor de routing offline.');
        }
        await cache.put(url.href, response.clone());
    }
}

async function getOfflineRoutingGraphForRoute(origin, destination) {
    if (!Array.isArray(origin) || !Array.isArray(destination)
        || !origin.every(Number.isFinite) || !destination.every(Number.isFinite)) return null;
    for (const [region, areas] of Object.entries(REGION_BOUNDS)) {
        const contains = point => areas.some(area => point[1] >= area.west && point[1] <= area.east
            && point[0] >= area.south && point[0] <= area.north);
        if (!contains(origin) || !contains(destination)) continue;
        const installed = await getInstalledRoutingGraph(region);
        if (!installed) continue;
        return installed;
    }
    return null;
}

function routingGraphSetProgress(message, fraction = null) {
    routingGraphStatusRevision++;
    const status = $('offline-routing-graph-status');
    const fill = $('offline-routing-graph-progress-fill');
    const progress = $('offline-routing-graph-progress');
    if (status) status.textContent = message;
    if (fill && fraction !== null) fill.style.width = `${Math.max(0, Math.min(100, Math.round(fraction * 100)))}%`;
    if (progress) progress.hidden = fraction === null;
}

async function refreshRoutingGraphStatus() {
    const regionSelect = $('offline-region');
    const status = $('offline-routing-graph-status');
    if (!status || !regionSelect || !regionSelect.value) return;

    const region = regionSelect.value;
    const regionName = routingGraphRegionName(region);
    const revision = ++routingGraphStatusRevision;
    status.textContent = `Comprobando el grafo offline de ${regionName}…`;

    try {
        const installed = await getInstalledRoutingGraph(region);
        if (revision !== routingGraphStatusRevision || regionSelect.value !== region) return;
        status.textContent = installed
            ? `Grafo de caminos de ${regionName} ya descargado y listo.`
            : routingGraphReadPendingRegions().includes(region)
                ? `Grafo de caminos de ${regionName} pendiente de descarga automática.`
                : `No hay un grafo de caminos instalado para ${regionName}.`;
    } catch (error) {
        console.error('No se pudo comprobar el estado del grafo offline:', error);
        if (revision !== routingGraphStatusRevision || regionSelect.value !== region) return;
        status.textContent = 'No se pudo comprobar el estado del grafo offline.';
    }
}

async function routingGraphCacheFile(cache, url, expectedSha256, signal) {
    const normalizedExpectedSha256 = typeof expectedSha256 === 'string'
        ? expectedSha256.toLowerCase()
        : expectedSha256;
    const cached = await cache.match(url);
    if (cached) {
        const cachedBytes = await cached.clone().arrayBuffer();
        const cachedDigest = await crypto.subtle.digest('SHA-256', cachedBytes);
        const cachedHash = Array.from(new Uint8Array(cachedDigest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (cachedHash === normalizedExpectedSha256) return false;
        await cache.delete(url);
    }
    const response = await fetch(url, { signal, cache: 'reload' });
    if (response.status !== 200 || response.type === 'opaque') {
        throw new Error('El servidor no entregó un archivo de grafo completo.');
    }
    if (expectedSha256) {
        const bytes = await response.clone().arrayBuffer();
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (actual !== normalizedExpectedSha256) throw new Error('Un archivo del grafo no superó la comprobación de integridad.');
    }
    await cache.put(url, response);
    return true;
}

async function routingGraphCachedFileMatches(cache, url, expectedSha256) {
    const cached = await cache.match(url);
    if (!cached) return false;
    const expectedHash = typeof expectedSha256 === 'string'
        ? expectedSha256.toLowerCase()
        : expectedSha256;
    const bytes = await cached.clone().arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const cachedHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return cachedHash === expectedHash;
}

async function routingGraphFilesToFetch(cache, files) {
    const filesToFetch = [];
    let pendingBytes = 0;
    for (const file of files) {
        if (await routingGraphCachedFileMatches(cache, file.url, file.sha256)) continue;
        filesToFetch.push(file);
        pendingBytes += Number(file.size) || 0;
    }
    return { filesToFetch, pendingBytes };
}

async function routingGraphCleanupFailedAttempt(cache, fileUrls, installed, manifestUrl) {
    if (installed && installed.manifestUrl === manifestUrl) return false;
    await Promise.all(fileUrls.map(url => cache.delete(url)));
    return true;
}

async function routingGraphAwaitWorkers(workers, controller) {
    try {
        await Promise.all(workers);
    } catch (error) {
        controller.abort();
        await Promise.allSettled(workers);
        throw error;
    }
}

function cancelRoutingGraphDownload() {
    if (!routingGraphDownloadController) return;
    routingGraphDownloadCancelled = true;
    routingGraphDownloadController.abort();
}

async function downloadRoutingGraph(regionOverride = null, catalogEntryOverride = null) {
    if (routingGraphDownloadController) return false;
    if (!offlineMapsRequireAccount()) return false;
    if (!navigator.onLine || !navigator.serviceWorker || !navigator.serviceWorker.controller) {
        routingGraphSetProgress('El grafo se descargará cuando la app tenga conexión y el almacenamiento offline esté activo.', null);
        toast('Conéctate y vuelve a abrir la app para descargar un grafo offline.', 6000);
        return false;
    }
    const regionSelect = $('offline-region');
    const region = regionOverride || (regionSelect && regionSelect.value);
    const downloadButton = $('btn-download-routing-graph');
    const cancelButton = $('btn-cancel-routing-graph');
    if (!region || !Object.prototype.hasOwnProperty.call(REGION_BOUNDS, region)) return false;
    const regionName = routingGraphRegionName(region);
    const controller = new AbortController();
    routingGraphDownloadController = controller;
    routingGraphDownloadCancelled = false;
    if (downloadButton) downloadButton.disabled = true;
    if (cancelButton) cancelButton.disabled = false;
    let downloadSucceeded = false;
    let requestedManifestUrl = null;
    let attemptedFileUrls = [];

    try {
        const catalog = catalogEntryOverride ? null : await loadRoutingGraphCatalog();
        const entry = catalogEntryOverride || catalog.regions[region];
        if (!entry) throw new Error('No hay un grafo offline publicado para esta región.');
        requestedManifestUrl = entry.manifestUrl;
        const manifestResponse = await fetch(entry.manifestUrl, { signal: controller.signal, cache: 'no-cache' });
        if (!manifestResponse.ok) throw new Error('No se pudo descargar el manifiesto del grafo.');
        const manifest = await manifestResponse.json();
        if (manifest.release !== entry.release || manifest.schema !== ROUTING_GRAPH_SUPPORTED_SCHEMA
            || !manifest.config || typeof manifest.config.url !== 'string'
            || !/^[a-f0-9]{64}$/i.test(manifest.config.sha256 || '')
            || !manifest.tiles || typeof manifest.tiles !== 'object') {
            throw new Error('El manifiesto del grafo no coincide con el catálogo publicado.');
        }
        const tiles = Object.values(manifest.tiles);
        if (!tiles.length || tiles.length > 100000) throw new Error('El grafo tiene un número de teselas no válido.');
        if (manifest.config.size !== undefined
            && (!Number.isSafeInteger(Number(manifest.config.size))
                || Number(manifest.config.size) <= 0 || Number(manifest.config.size) > 4 * 1024 * 1024)) {
            throw new Error('El archivo de configuración del grafo supera el tamaño permitido.');
        }
        const totalBytes = tiles.reduce((sum, tile) => {
            const size = Number(tile && tile.size);
            return Number.isSafeInteger(size) && size > 0 && size <= 64 * 1024 * 1024
                ? sum + size
                : NaN;
        }, Number(manifest.config.size) || 0);
        if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
            throw new Error('El manifiesto no contiene tamaños de archivo válidos.');
        }
        const cache = await caches.open(ROUTING_GRAPH_CACHE_NAME);
        const configUrl = new URL(manifest.config.url, entry.manifestUrl);
        const graphsRoot = routingGraphAppUrl('api/mtb/navigation/graphs/').pathname;
        if (configUrl.origin !== location.origin || !configUrl.pathname.startsWith(graphsRoot)) {
            throw new Error('La URL de configuración del grafo no es válida.');
        }
        const files = [{
            url: configUrl.href,
            sha256: manifest.config.sha256,
            size: Number(manifest.config.size) || 0
        }];
        for (const tile of tiles) {
            if (!tile || typeof tile.path !== 'string' || tile.path.startsWith('/')
                || tile.path.split('/').some(part => !part || part === '.' || part === '..')
                || !/^[a-f0-9]{64}$/i.test(tile.sha256 || '')) {
                throw new Error('El manifiesto contiene una tesela no válida.');
            }
            files.push({
                url: new URL(`tiles/${tile.path}`, entry.manifestUrl).href,
                sha256: tile.sha256,
                size: Number(tile.size)
            });
        }
        attemptedFileUrls = files.map(file => file.url);
        const { filesToFetch, pendingBytes } = await routingGraphFilesToFetch(cache, files);
        if (navigator.storage && navigator.storage.estimate) {
            const storage = await navigator.storage.estimate();
            if (Number.isFinite(storage.quota) && Number.isFinite(storage.usage)
                && storage.quota - storage.usage - ROUTING_GRAPH_STORAGE_RESERVE_BYTES < pendingBytes) {
                throw new Error('No hay espacio suficiente para el grafo y la reserva de almacenamiento de la app.');
            }
        }
        let completed = files.length - filesToFetch.length;
        routingGraphSetProgress(`Preparando grafo: ${completed} / ${files.length} archivos · ${formatOfflineBytes(totalBytes)}`, 0);
        let cursor = 0;
        const workers = Array.from({ length: Math.min(ROUTING_GRAPH_MAX_CONCURRENT_DOWNLOADS, filesToFetch.length) }, async () => {
            while (cursor < filesToFetch.length) {
                const file = filesToFetch[cursor++];
                await routingGraphCacheFile(cache, file.url, file.sha256, controller.signal);
                completed++;
                routingGraphSetProgress(`Descargando grafo: ${completed} / ${files.length} archivos · ${formatOfflineBytes(totalBytes)}`,
                    completed / files.length);
            }
        });
        await routingGraphAwaitWorkers(workers, controller);
        await cacheRoutingEngineAssets(controller.signal);
        const metaCache = await caches.open(ROUTING_GRAPH_META_CACHE_NAME);
        const marker = {
            region,
            release: entry.release,
            manifestUrl: entry.manifestUrl,
            schema: manifest.schema,
            engineVersion: ROUTING_ENGINE_VERSION,
            engineCacheName: ROUTING_ENGINE_CACHE_NAME,
            engineCompatibility: ROUTING_ENGINE_COMPATIBILITY,
            installedAt: Date.now()
        };
        await metaCache.put(routingGraphMarkerUrl(region).href, new Response(JSON.stringify(marker), {
            headers: { 'Content-Type': 'application/json' }
        }));
        routingGraphClearPendingRegion(region);
        downloadSucceeded = true;
        routingGraphSetProgress(`Grafo de caminos de ${regionName} listo (${formatOfflineBytes(totalBytes)}).`, null);
        toast(`Grafo de caminos descargado para ${regionName}.`, 5000);
    } catch (error) {
        if (error.name === 'AbortError') {
            routingGraphSetProgress('Descarga del grafo detenida. Puedes reanudarla cuando quieras.', null);
        } else {
            console.error('No se pudo descargar el grafo offline:', error);
            routingGraphSetProgress(error.message || 'No se pudo descargar el grafo offline.', null);
            toast(error.message || 'No se pudo descargar el grafo offline.', 7000);
        }
    } finally {
        if (!downloadSucceeded && !routingGraphDownloadCancelled && attemptedFileUrls.length) {
            try {
                const installed = await getInstalledRoutingGraph(region);
                const cache = await caches.open(ROUTING_GRAPH_CACHE_NAME);
                await routingGraphCleanupFailedAttempt(
                    cache,
                    attemptedFileUrls,
                    installed,
                    requestedManifestUrl
                );
            } catch (cleanupError) {
                console.error('No se pudieron eliminar archivos parciales del grafo offline:', cleanupError);
            }
        }
        routingGraphDownloadController = null;
        if (downloadButton) downloadButton.disabled = false;
        if (cancelButton) cancelButton.disabled = true;
    }
    return downloadSucceeded;
}

async function ensureRoutingGraphForRegion(region) {
    if (!region || !Object.prototype.hasOwnProperty.call(REGION_BOUNDS, region)) return false;
    try {
        if (await getInstalledRoutingGraph(region)) {
            routingGraphClearPendingRegion(region);
            await refreshRoutingGraphStatus();
            return true;
        }
    } catch (error) {
        console.error('No se pudo comprobar el grafo offline de la región:', error);
        routingGraphSetProgress('No se pudo comprobar el grafo de caminos de esta región.', null);
        return false;
    }
    if (!offlineMapsRequireAccount()) return false;
    if (!navigator.onLine || !navigator.serviceWorker || !navigator.serviceWorker.controller
        || routingGraphDownloadController) {
        const saved = routingGraphMarkPendingRegion(region);
        routingGraphSetProgress(saved
            ? `El grafo de caminos de ${routingGraphRegionName(region)} queda pendiente de descarga automática.`
            : 'No se pudo guardar el grafo pendiente; vuelve a intentarlo desde esta sección.', null);
        return false;
    }

    let catalog;
    try {
        catalog = await loadRoutingGraphCatalog();
    } catch (error) {
        console.error('No se pudo preparar la descarga automática del grafo:', error);
        if (error.message === 'No hay un catálogo de grafos offline publicado para este servidor.') {
            routingGraphClearPendingRegion(region);
            routingGraphSetProgress(error.message, null);
        } else {
            routingGraphMarkPendingRegion(region);
            routingGraphSetProgress(`${error.message || 'No se pudo consultar el catálogo.'} Se reintentará automáticamente.`, null);
        }
        return false;
    }
    const entry = catalog.regions[region];
    if (!entry) {
        routingGraphClearPendingRegion(region);
        routingGraphSetProgress(`No hay un grafo offline publicado para ${routingGraphRegionName(region)}.`, null);
        return false;
    }

    const downloaded = await downloadRoutingGraph(region, entry);
    if (!downloaded && !routingGraphDownloadCancelled) routingGraphMarkPendingRegion(region);
    return downloaded;
}

async function retryPendingRoutingGraphs() {
    if (typeof navigator === 'undefined'
        || routingGraphPendingRetryPromise
        || !navigator.onLine
        || !navigator.serviceWorker
        || !navigator.serviceWorker.controller
        || routingGraphDownloadController
        || typeof Cloud === 'undefined'
        || !Cloud.loggedIn()) return;

    const pending = routingGraphReadPendingRegions();
    if (!pending.length) return;

    routingGraphPendingRetryPromise = (async () => {
        let refreshAtEnd = true;
        try {
            for (const region of pending) {
                if (!navigator.onLine || !navigator.serviceWorker.controller) break;
                if (await getInstalledRoutingGraph(region)) {
                    routingGraphClearPendingRegion(region);
                    continue;
                }
                const catalog = await loadRoutingGraphCatalog();
                const entry = catalog.regions[region];
                if (!entry) {
                    routingGraphClearPendingRegion(region);
                    routingGraphSetProgress(`No hay un grafo offline publicado para ${routingGraphRegionName(region)}.`, null);
                    refreshAtEnd = false;
                    continue;
                }
                if (!(await downloadRoutingGraph(region, entry))) {
                    refreshAtEnd = false;
                    break;
                }
            }
            if (refreshAtEnd) await refreshRoutingGraphStatus();
        } catch (error) {
            console.error('No se pudo reintentar la descarga pendiente del grafo:', error);
            routingGraphSetProgress(error.message || 'No se pudo reintentar la descarga del grafo offline.', null);
        }
    })();

    try {
        await routingGraphPendingRetryPromise;
    } finally {
        routingGraphPendingRetryPromise = null;
    }
}

async function clearOfflineRoutingGraphs() {
    cancelRoutingGraphDownload();
    await Promise.all([
        caches.delete(ROUTING_GRAPH_CACHE_NAME),
        caches.delete(ROUTING_GRAPH_META_CACHE_NAME)
    ]);
    routingGraphWritePendingRegions([]);
    routingGraphSetProgress('Grafos offline eliminados.', null);
    toast('Grafos de caminos offline eliminados.');
}

if (typeof $ === 'function') {
    $('btn-download-routing-graph')?.addEventListener('click', () => { void downloadRoutingGraph(); });
    $('btn-cancel-routing-graph')?.addEventListener('click', cancelRoutingGraphDownload);
    $('btn-clear-routing-graphs')?.addEventListener('click', () => { void clearOfflineRoutingGraphs(); });
    const regionSelect = $('offline-region');
    if (regionSelect && typeof regionSelect.addEventListener === 'function') {
        regionSelect.addEventListener('change', () => { void refreshRoutingGraphStatus(); });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('online', () => { void retryPendingRoutingGraphs(); });
    }
    if (typeof navigator !== 'undefined'
        && navigator.serviceWorker
        && typeof navigator.serviceWorker.addEventListener === 'function') {
        navigator.serviceWorker.addEventListener('controllerchange', () => { void retryPendingRoutingGraphs(); });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', () => { void retryPendingRoutingGraphs(); }, { once: true });
    }
    void refreshRoutingGraphStatus();
    void retryPendingRoutingGraphs();
}
