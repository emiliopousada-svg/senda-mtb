const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const offlineMapsSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-maps.js'), 'utf8');
const {
    REGION_BOUNDS,
    regionTiles,
    estimateRegionTileCount,
    formatOfflineBytes,
    MAX_DOWNLOADED_IGN_BYTES,
    OFFLINE_STORAGE_RESERVE_BYTES,
    MAX_DOWNLOADED_IGN_TILES,
    MAX_TILES_PER_DOWNLOAD,
    ONLINE_TILE_OFFLINE_CACHE_ENABLED,
    formatOnlineTileCacheStatus,
    isTileProviderRateLimit,
    shouldAutoDownloadRoutingGraph,
    ignTileUrl,
    tileKey,
    onlineTileKey,
    trackMapTileResource,
    releaseMapTileResource,
    attachMapTileResourceCleanup,
    setMapTileImageSource
} = require('../app/offline-maps.js');

async function renderOfflineTileFromCachedParent({
    coords,
    zoomOffset = 0,
    tileSize = 256,
    online = false,
    storedZoom = coords.z + zoomOffset - 1
}) {
    const calls = [];
    const requests = [];
    const blob = new Blob(['saved-parent-tile']);
    const parentZoom = storedZoom;
    const scale = 2 ** (coords.z + zoomOffset - parentZoom);
    const parentX = Math.floor(coords.x / scale);
    const parentY = Math.floor(coords.y / scale);
    const key = `${coords.x}:${coords.y}:${coords.z}`;
    let layer;
    const gridLayer = {
        extend(definition) {
            return class TestGridLayer {
                constructor(options) {
                    this.options = options;
                    this._tiles = {};
                    this._map = {};
                    this.createTile = definition.createTile;
                    this.listeners = new Map();
                }

                _tileCoordsToKey(tileCoords) { return `${tileCoords.x}:${tileCoords.y}:${tileCoords.z}`; }
                getTileSize() { return { x: tileSize, y: tileSize }; }
                on(name, listener) { this.listeners.set(name, listener); }
            };
        }
    };
    const context = vm.createContext({
        L: { GridLayer: gridLayer },
        document: {
            createElement(tagName) {
                const element = {
                    style: {},
                    children: [],
                    setAttribute() {},
                    appendChild(child) { this.children.push(child); }
                };
                if (tagName === 'div' && layer) layer._tiles[key] = { el: element };
                return element;
            }
        },
        MAP_TILE_SIZE: tileSize,
        MAP_TILE_ZOOM_OFFSET: zoomOffset,
        MAP_MAX_ZOOM: 20,
        navigator: { onLine: online },
        getOfflineTile: async () => null,
        findCachedOfflineTile: async (tileCoords, minZoom, includeExact, maxZoom) => {
            const candidates = [];
            for (let zoom = Math.min(tileCoords.z, maxZoom || tileCoords.z) - (includeExact ? 0 : 1);
                zoom >= (minZoom || 7); zoom--) {
                const scale = 2 ** (tileCoords.z - zoom);
                candidates.push({
                    z: zoom,
                    x: Math.floor(tileCoords.x / scale),
                    y: Math.floor(tileCoords.y / scale)
                });
            }
            calls.push(candidates);
            const parent = candidates.find(candidate =>
                candidate.z === parentZoom && candidate.x === parentX && candidate.y === parentY
            );
            return parent ? {
                blob,
                zoom: parent.z,
                x: parent.x,
                y: parent.y
            } : null;
        },
        fetchTileBlob: async url => {
            requests.push(url);
            throw new Error('No network is available.');
        },
        ignTileUrl: () => 'https://tiles.example/unavailable',
        saveOfflineTile: async () => {},
        trackMapTileResource: () => ({ active: true }),
        attachMapTileResourceCleanup: mapLayer => mapLayer,
        setMapTileImageSource(_resource, image, source, onLoad) {
            image.src = source === blob ? 'blob:saved-parent-tile' : source;
            onLoad();
            return true;
        }
    });
    const start = offlineMapsSource.indexOf('function createOfflineTileLayer() {');
    const end = offlineMapsSource.indexOf('\nfunction createCachedOnlineTileLayer(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${offlineMapsSource.slice(start, end)}\nglobalThis.testCreateOfflineTileLayer = createOfflineTileLayer;`,
        context
    );

    layer = context.testCreateOfflineTileLayer();
    let completed;
    const tile = layer.createTile(coords, error => { completed = error; });
    await new Promise(resolve => setTimeout(resolve, 10));
    return { calls, requests, tile, completed };
}

test('tileunload revokes temporary tile URLs and detaches handlers across 200 tile cycles', () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createdUrls = [];
    const revokedUrls = [];
    const listeners = new Map();
    URL.createObjectURL = () => {
        const url = `blob:tile-${createdUrls.length}`;
        createdUrls.push(url);
        return url;
    };
    URL.revokeObjectURL = url => revokedUrls.push(url);
    try {
        const layer = {
            on(eventName, listener) { listeners.set(eventName, listener); }
        };
        attachMapTileResourceCleanup(layer);
        for (let index = 0; index < 200; index++) {
            const tile = {};
            const image = { onload: null, onerror: null, src: '' };
            const resource = trackMapTileResource(tile);
            assert.equal(setMapTileImageSource(resource, image, new Blob(['tile']), () => {}, () => {}), true);

            listeners.get('tileunload')({ tile });

            assert.equal(image.onload, null);
            assert.equal(image.onerror, null);
        }

        assert.equal(createdUrls.length, 200);
        assert.deepEqual(revokedUrls, createdUrls);
    } finally {
        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
    }
});

test('a tile unloaded before an async blob resolves never creates a temporary URL', () => {
    const originalCreateObjectURL = URL.createObjectURL;
    let createdUrls = 0;
    URL.createObjectURL = () => {
        createdUrls++;
        return 'blob:unexpected';
    };
    try {
        const tile = {};
        const image = { onload: null, onerror: null, src: '' };
        const resource = trackMapTileResource(tile);
        releaseMapTileResource(tile);

        assert.equal(setMapTileImageSource(resource, image, new Blob(['tile']), () => {}, () => {}), false);
        assert.equal(createdUrls, 0);
    } finally {
        URL.createObjectURL = originalCreateObjectURL;
    }
});

test('offline tiles reuse and crop a saved parent tile above the downloaded zoom level', async () => {
    const coords = { x: 101, y: 121, z: 14 };
    const { calls, requests, tile, completed } = await renderOfflineTileFromCachedParent({
        coords,
        online: false
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), [
        { z: 13, x: 50, y: 60 },
        { z: 12, x: 25, y: 30 }
    ]);
    assert.deepEqual(requests, []);
    assert.equal(completed, null);
    assert.equal(tile.children[0].src, 'blob:saved-parent-tile');
    assert.equal(tile.children[0].style.width, '512px');
    assert.equal(tile.children[0].style.height, '512px');
    assert.equal(tile.children[0].style.left, '-256px');
    assert.equal(tile.children[0].style.top, '-256px');
});

test('tiles fall back to downloaded parents when the device reports online without internet', async () => {
    const { calls, requests, tile, completed } = await renderOfflineTileFromCachedParent({
        coords: { x: 101, y: 121, z: 14 },
        online: true
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), [
        { z: 13, x: 50, y: 60 },
        { z: 12, x: 25, y: 30 }
    ]);
    assert.deepEqual(requests, ['https://tiles.example/unavailable']);
    assert.equal(completed, null);
    assert.equal(tile.children[0].src, 'blob:saved-parent-tile');
});

test('retina offline tiles crop the matching child from the nearest saved parent', async () => {
    const { tile, completed } = await renderOfflineTileFromCachedParent({
        coords: { x: 161, y: 193, z: 16 },
        zoomOffset: 1,
        tileSize: 128,
        online: false,
        storedZoom: 13
    });

    assert.equal(completed, null);
    assert.equal(tile.children[0].style.width, '2048px');
    assert.equal(tile.children[0].style.height, '2048px');
    assert.equal(tile.children[0].style.left, '-128px');
    assert.equal(tile.children[0].style.top, '-128px');
});

test('offline parent tile lookup checks all candidate zoom levels in one batch', async () => {
    const source = offlineMapsSource;
    const start = source.indexOf('async function findCachedOfflineTile(');
    const end = source.indexOf('\nasync function saveOfflineTileBatch(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const cachedBlob = new Blob(['nearest-parent']);
    const batchCalls = [];
    const context = vm.createContext({
        Math,
        readOfflineTileBatch: async candidates => {
            batchCalls.push(candidates);
            return candidates.map(tile => ({
                tile,
                downloadedBlob: tile.z === 12 ? cachedBlob : null,
                automaticBlob: null
            }));
        }
    });
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.findTile = findCachedOfflineTile;`,
        context
    );

    const result = await context.findTile({ z: 14, x: 101, y: 121 });

    assert.equal(batchCalls.length, 1);
    assert.equal(batchCalls[0].length, 7);
    assert.deepEqual(
        JSON.parse(JSON.stringify(batchCalls[0].slice(0, 2))),
        [{ z: 13, x: 50, y: 60 }, { z: 12, x: 25, y: 30 }]
    );
    assert.equal(result.zoom, 12);
    assert.equal(result.x, 25);
    assert.equal(result.y, 30);
    assert.equal(result.blob, cachedBlob);
});

test('online tile requests start after Leaflet registers the returned tile', async () => {
    const start = offlineMapsSource.indexOf('function createCachedOnlineTileLayer(');
    const end = offlineMapsSource.indexOf('\nfunction createMapStyleLayer(', start);
    const requestedUrls = [];
    const completedTiles = [];
    const gridLayer = {
        extend(definition) {
            return class TestGridLayer {
                constructor(options) {
                    this.options = options;
                    this._tiles = {};
                    this._map = {};
                    this.createTile = definition.createTile;
                }

                _tileCoordsToKey(coords) {
                    return `${coords.x}:${coords.y}:${coords.z}`;
                }

                getTileSize() {
                    return { x: 256, y: 256 };
                }
            };
        }
    };
    const context = vm.createContext({
        L: {
            GridLayer: gridLayer,
            Util: {
                template(url, values) {
                    return url.replace(/\{(\w+)\}/g, (_match, key) => values[key]);
                }
            }
        },
        document: {
            createElement(tagName) {
                return {
                    tagName,
                    style: {},
                    children: [],
                    setAttribute() {},
                    appendChild(child) { this.children.push(child); }
                };
            }
        },
        trackMapTileResource: () => ({ active: true, cleanup: null }),
        MAP_TILE_ZOOM_OFFSET: 0,
        MAP_TILE_SIZE: 256,
        MAP_MAX_ZOOM: 20,
        MAP_TILE_FETCH_TIMEOUT_MS: 8000,
        ONLINE_TILE_OFFLINE_CACHE_ENABLED: false,
        navigator: { onLine: true },
        attachMapTileResourceCleanup: layer => layer,
        fetch: async url => {
            requestedUrls.push(url);
            return { ok: true, blob: async () => new Blob(['tile']) };
        },
        setMapTileImageSource(_resource, image, _blob, onLoad) {
            image.src = 'blob:loaded-tile';
            onLoad();
            return true;
        }
    });
    context.fetchTileBlob = async (url, options) => {
        const response = await context.fetch(url, options);
        return { response, blob: await response.blob() };
    };
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(offlineMapsSource.slice(start, end), context);

    const layer = context.createCachedOnlineTileLayer(
        'satellite',
        'https://tiles.example/{z}/{y}/{x}',
        { maxNativeZoom: 19, subdomains: ['a'] }
    );
    const coords = { x: 3, y: 4, z: 5 };
    const tile = layer.createTile(coords, error => completedTiles.push(error));
    layer._tiles['3:4:5'] = { el: tile };
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(requestedUrls, ['https://tiles.example/5/4/3']);
    assert.equal(tile.children[0].src, 'blob:loaded-tile');
    assert.deepEqual(completedTiles, [null]);
});

test('online map fallback loads IGN as an image instead of a CORS fetch', async () => {
    const start = offlineMapsSource.indexOf('function createCachedOnlineTileLayer(');
    const end = offlineMapsSource.indexOf('\nfunction createMapStyleLayer(', start);
    const requestedUrls = [];
    const imageSources = [];
    const completedTiles = [];
    const gridLayer = {
        extend(definition) {
            return class TestGridLayer {
                constructor(options) {
                    this.options = options;
                    this._tiles = {};
                    this._map = {};
                    this.createTile = definition.createTile;
                }

                _tileCoordsToKey(coords) {
                    return `${coords.x}:${coords.y}:${coords.z}`;
                }

                getTileSize() {
                    return { x: 256, y: 256 };
                }
            };
        }
    };
    const context = vm.createContext({
        L: {
            GridLayer: gridLayer,
            Util: {
                template(url, values) {
                    return url.replace(/\{(\w+)\}/g, (_match, key) => values[key]);
                }
            }
        },
        document: {
            createElement(tagName) {
                return {
                    tagName,
                    style: {},
                    children: [],
                    setAttribute() {},
                    appendChild(child) { this.children.push(child); }
                };
            }
        },
        trackMapTileResource: () => ({ active: true, cleanup: null }),
        MAP_TILE_ZOOM_OFFSET: 0,
        MAP_TILE_SIZE: 256,
        MAP_MAX_ZOOM: 20,
        MAP_TILE_FETCH_TIMEOUT_MS: 8000,
        ONLINE_TILE_OFFLINE_CACHE_ENABLED: false,
        navigator: { onLine: true },
        attachMapTileResourceCleanup: layer => layer,
        findCachedOfflineTile: async () => null,
        ignTileUrl: (z, x, y) => `https://tms-mapa-raster.ign.es/1.0.0/mapa-raster/${z}/${x}/${2 ** z - 1 - y}.jpeg`,
        fetchTileBlob: async url => {
            requestedUrls.push(url);
            throw new TypeError('Failed to fetch online style tile');
        },
        setMapTileImageSource(_resource, image, source, onLoad, onError) {
            imageSources.push(source);
            image.src = source;
            if (source.startsWith('https://tiles.example/')) onError(new Error('Online tile unavailable'));
            else onLoad();
            return true;
        },
        console: { warn() {} }
    });
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(offlineMapsSource.slice(start, end), context);

    const layer = context.createCachedOnlineTileLayer(
        'satellite',
        'https://tiles.example/{z}/{y}/{x}',
        { maxNativeZoom: 19, subdomains: ['a'] }
    );
    const coords = { x: 3, y: 4, z: 5 };
    const tile = layer.createTile(coords, error => completedTiles.push(error));
    layer._tiles['3:4:5'] = { el: tile };
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(requestedUrls, ['https://tiles.example/5/4/3']);
    assert.deepEqual(imageSources, [
        'https://tiles.example/5/4/3',
        'https://tms-mapa-raster.ign.es/1.0.0/mapa-raster/5/3/27.jpeg'
    ]);
    assert.deepEqual(completedTiles, [null]);
});

test('tile fetches abort after their timeout and release their timer', async () => {
    let aborted = false;
    const context = vm.createContext({
        AbortController,
        setTimeout,
        clearTimeout,
        mapTileResources: new WeakMap(),
        fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
                aborted = true;
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
            });
        })
    });
    vm.runInContext(
        `const MAP_TILE_FETCH_TIMEOUT_MS = 8000;\n${offlineMapsSource.slice(
            offlineMapsSource.indexOf('async function fetchTileBlob('),
            offlineMapsSource.indexOf('\nfunction setMapTileImageSource(', offlineMapsSource.indexOf('async function fetchTileBlob('))
        )}`,
        context
    );

    await assert.rejects(context.fetchTileBlob('https://tiles.example/1/1/1', {}, null, 10), {
        name: 'AbortError'
    });
    assert.equal(aborted, true);
});

test('unloading a tile aborts its pending network fetch', async () => {
    let aborted = false;
    const context = vm.createContext({
        AbortController,
        setTimeout,
        clearTimeout,
        mapTileResources: new WeakMap(),
        fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
                aborted = true;
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
            });
        })
    });
    const resourceStart = offlineMapsSource.indexOf('function trackMapTileResource(');
    const resourceEnd = offlineMapsSource.indexOf('\nfunction attachMapTileResourceCleanup(', resourceStart);
    const fetchStart = offlineMapsSource.indexOf('async function fetchTileBlob(');
    const fetchEnd = offlineMapsSource.indexOf('\nfunction setMapTileImageSource(', fetchStart);
    vm.runInContext([
        offlineMapsSource.slice(resourceStart, resourceEnd),
        offlineMapsSource.slice(fetchStart, fetchEnd),
        'globalThis.tile = {}; globalThis.resource = trackMapTileResource(tile);'
    ].join('\n'), context);

    const request = context.fetchTileBlob('https://tiles.example/1/1/1', {}, context.resource, 8000);
    await new Promise(resolve => setImmediate(resolve));
    context.releaseMapTileResource(context.tile);
    await assert.rejects(request, { name: 'AbortError' });
    assert.equal(aborted, true);
});

test('REGION_BOUNDS defines valid bounding boxes for all 18 supported regions', () => {
    const expectedRegions = [
        'andalucia', 'aragon', 'asturias', 'baleares', 'canarias',
        'cantabria', 'castilla-la-mancha', 'castilla-y-leon', 'cataluna',
        'comunidad-valenciana', 'extremadura', 'galicia', 'madrid',
        'murcia', 'navarra', 'pais-vasco', 'la-rioja', 'portugal'
    ];

    assert.equal(Object.keys(REGION_BOUNDS).length, 18);
    for (const region of expectedRegions) {
        assert.ok(REGION_BOUNDS[region], `La región ${region} debe estar definida`);
        assert.ok(Array.isArray(REGION_BOUNDS[region]) && REGION_BOUNDS[region].length > 0);

        for (const box of REGION_BOUNDS[region]) {
            assert.ok(box.west < box.east, `${region}: west (${box.west}) debe ser menor que east (${box.east})`);
            assert.ok(box.south < box.north, `${region}: south (${box.south}) debe ser menor que north (${box.north})`);
            assert.ok(box.west >= -180 && box.east <= 180, `${region}: longitud fuera de rango`);
            assert.ok(box.south >= -90 && box.north <= 90, `${region}: latitud fuera de rango`);
        }
    }
});

test('estimateRegionTileCount accurately returns tile counts for regions', () => {
    assert.equal(estimateRegionTileCount('galicia', 13), 5255);
    assert.equal(estimateRegionTileCount('madrid', 13), 2045);
    assert.equal(estimateRegionTileCount('asturias', 13), 1672);
    assert.equal(estimateRegionTileCount('cantabria', 13), 1281);
    assert.equal(estimateRegionTileCount('la-rioja', 13), 1347);

    // Región inexistente devuelve null
    assert.equal(estimateRegionTileCount('francia', 13), null);
});

test('regionTiles returns valid tile sets and rejects unknown regions', () => {
    assert.throws(
        () => regionTiles('francia', 13),
        /La comunidad seleccionada no tiene un área de descarga definida/
    );

    const tiles = regionTiles('asturias', 13);
    assert.ok(Array.isArray(tiles));
    assert.equal(tiles.length, 1672);

    const sample = tiles[0];
    assert.ok(Number.isInteger(sample.z) && sample.z >= 7 && sample.z <= 13);
    assert.ok(Number.isInteger(sample.x) && sample.x >= 0);
    assert.ok(Number.isInteger(sample.y) && sample.y >= 0);
});

test('regionTiles rejects regions exceeding MAX_TILES_PER_DOWNLOAD at high zoom', () => {
    // Andalucía con zoom 14 supera el límite de 25.000 teselas
    assert.throws(
        () => regionTiles('andalucia', 14),
        /supera el límite de 25\.000 teselas por descarga/
    );

    // Castilla y León con zoom 14 también lo supera
    assert.throws(
        () => regionTiles('castilla-y-leon', 14),
        /supera el límite de 25\.000 teselas por descarga/
    );
});

test('ignTileUrl converts to TMS reversed Y coordinates', () => {
    const z = 10;
    const x = 500;
    const y = 300;
    const expectedTmsY = Math.pow(2, z) - 1 - y; // 1024 - 1 - 300 = 723

    const url = ignTileUrl(z, x, y);
    assert.equal(url, `https://tms-mapa-raster.ign.es/1.0.0/mapa-raster/10/500/${expectedTmsY}.jpeg`);
});

test('online tile styles do not persist offline by default', () => {
    // Los estilos online no se persisten offline sin permiso explícito del proveedor.
    assert.equal(
        ONLINE_TILE_OFFLINE_CACHE_ENABLED,
        false,
        'La caché persistente offline de estilos online debe seguir desactivada'
    );
});

test('disabled online tile cache identifies legacy records as inactive', () => {
    assert.equal(formatOnlineTileCacheStatus(0), 'caché persistente online desactivada');
    assert.equal(
        formatOnlineTileCacheStatus(12),
        '12 teselas online heredadas (inactivas; no se usan sin conexión)'
    );
});

test('HTTP 429 is identified as a provider rate limit', () => {
    assert.equal(isTileProviderRateLimit({ status: 429 }), true);
    assert.equal(isTileProviderRateLimit({ status: 503 }), false);
    assert.equal(isTileProviderRateLimit(new Error('Network error')), false);
});

test('quota constants and reserve match specification', () => {
    assert.equal(MAX_DOWNLOADED_IGN_BYTES, 256 * 1024 * 1024, 'El límite de mapas IGN descargados debe ser 256 MiB');
    assert.equal(OFFLINE_STORAGE_RESERVE_BYTES, 128 * 1024 * 1024, 'La reserva de almacenamiento del móvil debe ser 128 MiB');
    assert.equal(MAX_DOWNLOADED_IGN_TILES, 30000, 'El límite máximo de teselas descargadas debe ser 30.000');
    assert.equal(MAX_TILES_PER_DOWNLOAD, 25000, 'El límite por descarga individual debe ser 25.000');
});

test('formatOfflineBytes formats values correctly', () => {
    assert.match(formatOfflineBytes(0), /^0\s*MiB$/);
    assert.match(formatOfflineBytes(1048576), /^1\s*MiB$/);
    assert.match(formatOfflineBytes(268435456), /^256\s*MiB$/);
    assert.match(formatOfflineBytes(52428800), /^50\s*MiB$/);
});

test('tileKey and onlineTileKey generate unique formatted identifiers', () => {
    assert.equal(tileKey(12, 2045, 1500), '12/2045/1500');
    assert.equal(onlineTileKey('cyclosm', 14, 4000, 3100), 'cyclosm/14/4000/3100');
});

test('manual IGN tile save initializes missing downloaded stats metadata', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-maps.js'), 'utf8');
    const start = source.indexOf('async function saveOfflineTile(');
    const end = source.indexOf('\nasync function reconcileDownloadedIgnStats()', start);
    const stores = new Map([
        ['tiles', new Map()],
        ['automatic-ign-tiles', new Map()],
        ['metadata', new Map()]
    ]);
    const database = {
        transaction() {
            let completionScheduled = false;
            let abortScheduled = false;
            const transaction = {
                error: null,
                abort() {
                    if (abortScheduled) return;
                    abortScheduled = true;
                    queueMicrotask(() => transaction.onabort?.());
                },
                objectStore(name) {
                    const records = stores.get(name);
                    return {
                        get(key) {
                            const request = { result: records.get(key) };
                            queueMicrotask(() => request.onsuccess?.());
                            return request;
                        },
                        put(value, key) {
                            records.set(key === undefined ? value.id : key, value);
                            if (!completionScheduled) {
                                completionScheduled = true;
                                queueMicrotask(() => transaction.oncomplete?.());
                            }
                        },
                        delete(key) {
                            records.delete(key);
                        }
                    };
                }
            };
            return transaction;
        }
    };
    const context = vm.createContext({
        openOfflineDb: async () => database,
        OFFLINE_STORE: 'tiles',
        AUTOMATIC_IGN_STORE: 'automatic-ign-tiles',
        OFFLINE_META_STORE: 'metadata',
        DOWNLOADED_IGN_STATS_KEY: 'downloadedIgnStats',
        tileKey,
        Blob,
        Date
    });

    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.saveOfflineTile = saveOfflineTile;`,
        context
    );

    await context.saveOfflineTile(12, 2045, 1500, new Blob(['tile']), false, 1024);

    const stats = stores.get('metadata').get('downloadedIgnStats');
    assert.equal(stats.bytes, 4);
    assert.equal(stats.count, 1);
    assert.ok(Number.isFinite(stats.reconciledAt));
    assert.ok(stores.get('tiles').has('12/2045/1500'));
});

function offlineTileBatchTestContext(stores) {
    const transactions = [];
    const database = {
        transaction(names, mode) {
            transactions.push({ names: Array.isArray(names) ? names.slice() : [names], mode });
            let pendingReads = 0, completedReads = 0, completionScheduled = false, aborted = false;
            const transaction = {
                error: null,
                abort() {
                    if (aborted) return;
                    aborted = true;
                    queueMicrotask(() => transaction.onabort?.());
                },
                objectStore(name) {
                    const records = stores.get(name);
                    return {
                        get(key) {
                            pendingReads++;
                            const request = {};
                            queueMicrotask(() => {
                                request.result = records.get(key);
                                request.onsuccess?.();
                                completedReads++;
                                if (!aborted && !completionScheduled && completedReads === pendingReads) {
                                    completionScheduled = true;
                                    queueMicrotask(() => transaction.oncomplete?.());
                                }
                            });
                            return request;
                        },
                        put(value, key) {
                            records.set(key === undefined ? value.id : key, value);
                        },
                        delete(key) {
                            records.delete(key);
                        }
                    };
                }
            };
            return transaction;
        }
    };
    const start = offlineMapsSource.indexOf('async function readOfflineTileBatch(');
    const end = offlineMapsSource.indexOf('\nasync function reconcileDownloadedIgnStats()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const context = vm.createContext({
        openOfflineDb: async () => database,
        OFFLINE_STORE: 'tiles',
        AUTOMATIC_IGN_STORE: 'automatic-ign-tiles',
        OFFLINE_META_STORE: 'metadata',
        DOWNLOADED_IGN_STATS_KEY: 'downloadedIgnStats',
        tileKey,
        Blob,
        Date
    });
    vm.runInContext(
        `${offlineMapsSource.slice(start, end)}\nglobalThis.readBatch = readOfflineTileBatch; globalThis.saveBatch = saveOfflineTileBatch;`,
        context
    );
    return { context, transactions };
}

test('offline map download reads and writes cached tile batches in one transaction each', async () => {
    const stores = new Map([
        ['tiles', new Map([['1/1/1', { id: '1/1/1', blob: new Blob(['old']) }]])],
        ['automatic-ign-tiles', new Map([['1/2/2', { id: '1/2/2', blob: new Blob(['auto']) }]])],
        ['metadata', new Map([['downloadedIgnStats', { bytes: 3, count: 1, reconciledAt: 1 }]])]
    ]);
    const { context, transactions } = offlineTileBatchTestContext(stores);
    const tiles = [{ z: 1, x: 1, y: 1 }, { z: 1, x: 2, y: 2 }, { z: 1, x: 3, y: 3 }];

    const cached = await context.readBatch(tiles);
    assert.equal(cached[0].downloadedBlob.size, 3);
    assert.equal(cached[1].automaticBlob.size, 4);
    assert.equal(cached[2].downloadedBlob, null);
    assert.equal(transactions.length, 1);
    assert.equal(transactions[0].mode, 'readonly');

    const result = await context.saveBatch([
        { ...tiles[1], blob: cached[1].automaticBlob },
        { ...tiles[2], blob: new Blob(['new']) }
    ], 10);
    assert.equal(result.storedCount, 2);
    assert.equal(result.budgetReached, false);
    assert.equal(transactions.length, 2);
    assert.equal(transactions[1].mode, 'readwrite');
    assert.equal(stores.get('tiles').has('1/2/2'), true);
    assert.equal(stores.get('automatic-ign-tiles').has('1/2/2'), false);
    const stats = stores.get('metadata').get('downloadedIgnStats');
    assert.equal(stats.bytes, 10);
    assert.equal(stats.count, 3);
    assert.equal(stats.reconciledAt, 1);
});

test('offline tile batch respects the byte budget while saving entries that fit', async () => {
    const stores = new Map([
        ['tiles', new Map()],
        ['automatic-ign-tiles', new Map()],
        ['metadata', new Map()]
    ]);
    const { context } = offlineTileBatchTestContext(stores);
    const result = await context.saveBatch([
        { z: 1, x: 1, y: 1, blob: new Blob(['ok']) },
        { z: 1, x: 2, y: 2, blob: new Blob(['oversize']) }
    ], 2);

    assert.equal(result.storedCount, 1);
    assert.equal(result.budgetReached, true);
    assert.equal(stores.get('metadata').get('downloadedIgnStats').bytes, 2);
    assert.equal(stores.get('tiles').has('1/1/1'), true);
    assert.equal(stores.get('tiles').has('1/2/2'), false);
});

test('offline tile batch fallback retries quota failures in smaller groups', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-maps.js'), 'utf8');
    const start = source.indexOf('async function saveOfflineTileBatchWithFallback(');
    const end = source.indexOf('\nasync function reconcileDownloadedIgnStats()', start);
    const calls = [];
    const context = vm.createContext({
        async saveOfflineTileBatch(entries) {
            calls.push(entries.length);
            if (entries.length > 2) {
                const error = new Error('quota');
                error.name = 'QuotaExceededError';
                throw error;
            }
            return { storedCount: entries.length, budgetReached: false };
        }
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.saveFallback = saveOfflineTileBatchWithFallback;`, context);
    const entries = [1, 2, 3, 4].map(index => ({ z: 1, x: index, y: index }));

    const result = await context.saveFallback(entries, 1000);

    assert.equal(result.storedCount, 4);
    assert.equal(result.budgetReached, false);
    assert.deepEqual(calls, [4, 2, 2]);
});

test('map style transition keeps the selected layer when some tiles fail but others load', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-maps.js'), 'utf8');
    const start = source.indexOf('function applyMapStyle() {');
    const end = source.indexOf('\nfunction updateQuickMapStyleButton()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const listeners = new Map();
    const emit = eventName => {
        const listener = listeners.get(eventName);
        if (listener) listener();
    };
    const ignLayer = {};
    const osmLayer = {
        on(eventName, listener) { listeners.set(eventName, listener); },
        off(eventName, listener) {
            if (listeners.get(eventName) === listener) listeners.delete(eventName);
        },
        addTo(map) { map.layers.add(this); return this; }
    };
    const map = {
        layers: new Set([ignLayer]),
        hasLayer(layer) { return this.layers.has(layer); },
        removeLayer(layer) { this.layers.delete(layer); }
    };
    const context = vm.createContext({
        map,
        mapStyleLayers: { ign: ignLayer, osm: osmLayer },
        activeMapStyle: 'ign',
        pendingMapStyleTransition: null,
        selectedMapStyle: () => 'osm',
        navigator: { onLine: true },
        MAP_RETINA: false,
        MAP_STYLE_NAMES: { ign: 'IGN', osm: 'OpenStreetMap' },
        DEFAULT_MAP_STYLE: 'topographic',
        MAP_STYLE_TRANSITION_TIMEOUT_MS: 12000,
        $: () => ({ textContent: '' }),
        setTimeout: () => 1,
        clearTimeout() {},
        updateQuickMapStyleButton() {}
    });
    vm.runInContext(source.slice(start, end), context);

    context.applyMapStyle();
    emit('tileload');
    emit('tileerror');
    emit('load');

    assert.equal(context.activeMapStyle, 'osm');
    assert.equal(map.layers.has(osmLayer), true);
    assert.equal(map.layers.has(ignLayer), false);
});


test('regional routing graph download is allowed after partial map tile attempts but not after manual cancellation', () => {
    assert.equal(shouldAutoDownloadRoutingGraph({ started: true, cancelled: false, partial: true }), true);
    assert.equal(shouldAutoDownloadRoutingGraph({ started: true, cancelled: false, partial: false }), true);
    assert.equal(shouldAutoDownloadRoutingGraph({ started: true, cancelled: true, partial: true }), false);
    assert.equal(shouldAutoDownloadRoutingGraph({ started: false, cancelled: false }), false);
});

test('a paused map download remains cancelled when final stats fail', async () => {
    let context;
    let statsReads = 0;
    const source = offlineMapsSource;
    const start = source.indexOf('async function downloadTileSetOffline(');
    const end = source.indexOf('\nfunction updateOfflineEstimateUI()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    context = vm.createContext({
        offlineMapsRequireAccount: () => true,
        offlineDownloadRunning: false,
        stopOfflineDownload: false,
        MAX_TILES_PER_DOWNLOAD: 10,
        MAX_DOWNLOADED_IGN_TILES: 100,
        MAX_DOWNLOADED_IGN_BYTES: 1024,
        OFFLINE_TILE_BATCH_SIZE: 10,
        async getDownloadedIgnStats() {
            statsReads++;
            if (statsReads > 1) throw new Error('final stats unavailable');
            return { count: 0, bytes: 0 };
        },
        async countNewDownloadedTiles() { return 1; },
        async downloadedIgnBudget() { return { availableBytes: 1024, limitBytes: 1024, note: '' }; },
        formatOfflineBytes: value => String(value),
        modal: async () => true,
        toast() {},
        setOfflineProgress() {},
        async openOfflineDb() {},
        async readOfflineTileBatch(batch) {
            context.stopOfflineDownload = true;
            return batch.map(tile => ({ tile, downloadedBlob: { size: 1 }, automaticBlob: null }));
        },
        async countAutomaticIgnTiles() { return 0; },
        $: () => ({ textContent: '' }),
        console: { error() {}, warn() {} }
    });
    vm.runInContext(source.slice(start, end), context);

    const button = { disabled: false };
    const result = await context.downloadTileSetOffline(
        [{ z: 1, x: 1, y: 1 }],
        'Galicia',
        'estándar',
        button
    );

    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
        started: true,
        cancelled: true,
        partial: true
    });
    assert.equal(shouldAutoDownloadRoutingGraph(result), false);
    assert.equal(button.disabled, false);
});
