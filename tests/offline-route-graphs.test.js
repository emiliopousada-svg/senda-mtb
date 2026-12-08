'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-route-graphs.js'), 'utf8');

function memoryCacheStorage() {
    const stores = new Map();
    const cacheKey = request => typeof request === 'string' ? request : request.url;
    return {
        async open(name) {
            if (!stores.has(name)) stores.set(name, new Map());
            const entries = stores.get(name);
            return {
                async match(request) {
                    const response = entries.get(cacheKey(request));
                    return response && response.clone();
                },
                async put(request, response) {
                    entries.set(cacheKey(request), response.clone());
                },
                async delete(request) {
                    return entries.delete(cacheKey(request));
                },
                async keys() {
                    return Array.from(entries.keys()).map(url => ({ url }));
                }
            };
        },
        async keys() { return Array.from(stores.keys()); },
        async delete(name) { return stores.delete(name); }
    };
}

function graphContext({ fetch = async () => new Response('fresh'), caches = memoryCacheStorage(), cryptoApi = crypto.webcrypto } = {}) {
    const context = vm.createContext({
        URL,
        Response,
        Uint8Array,
        crypto: cryptoApi,
        location: { origin: 'https://example.test' },
        document: { baseURI: 'https://example.test/' },
        window: { caches },
        caches,
        REGION_BOUNDS: { galicia: [{ west: -10, east: -5, south: 40, north: 45 }] },
        console: { warn() {} },
        fetch
    });
    vm.runInContext(source, context);
    return vm.runInContext('({ validateRoutingGraphCatalog, loadRoutingGraphCatalog, routingGraphCacheFile, routingGraphCachedFileMatches, routingGraphFilesToFetch, routingGraphCleanupFailedAttempt, routingGraphCleanupOldReleases, routingGraphAwaitWorkers, cacheRoutingEngineAssets, getInstalledRoutingGraph, getOfflineRoutingGraphForRoute, routingGraphMarkerUrl, ROUTING_ENGINE_ASSETS, ROUTING_ENGINE_CACHE_NAME, ROUTING_ENGINE_VERSION, ROUTING_GRAPH_SUPPORTED_SCHEMA, ROUTING_ENGINE_COMPATIBILITY })', context);
}

test('graph catalog reports a deployment-specific message when the endpoint is missing', async () => {
    const app = graphContext({
        fetch: async () => new Response('not found', { status: 404 })
    });

    await assert.rejects(app.loadRoutingGraphCatalog(), {
        message: 'No hay un catálogo de grafos offline publicado para este servidor.'
    });
});

test('graph catalog accepts only versioned manifests under the approved PocketBase API', () => {
    const { validateRoutingGraphCatalog } = graphContext();
    const catalog = validateRoutingGraphCatalog({
        schema: 1,
        regions: {
            galicia: {
                release: 'galicia-2026-06',
                manifest: 'galicia/galicia-2026-06/manifest.json'
            },
            external: {
                release: 'release-1',
                manifest: 'https://other.example/manifest.json'
            }
        }
    });

    assert.deepEqual(JSON.parse(JSON.stringify(catalog.regions.galicia)), {
        release: 'galicia-2026-06',
        manifest: 'galicia/galicia-2026-06/manifest.json',
        manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/galicia-2026-06/manifest.json'
    });
    assert.equal(Object.hasOwn(catalog.regions, 'external'), false);
});

test('graph installer rejects a corrupt cached file and replaces it only with matching bytes', async () => {
    const expectedBytes = 'trusted graph tile';
    const expectedHash = crypto.createHash('sha256').update(expectedBytes).digest('hex');
    let cachedResponse = new Response('corrupt cached tile');
    let deleted = false;
    let stored = false;
    const cache = {
        async match() { return cachedResponse; },
        async delete() { deleted = true; cachedResponse = undefined; },
        async put(_url, response) {
            stored = (await response.text()) === expectedBytes;
        }
    };
    const { routingGraphCacheFile } = graphContext({
        fetch: async () => new Response(expectedBytes)
    });

    const downloaded = await routingGraphCacheFile(
        cache,
        'https://example.test/api/mtb/navigation/graphs/galicia/r1/tiles/0/001/001.gph',
        expectedHash,
        new AbortController().signal
    );

    assert.equal(downloaded, true);
    assert.equal(deleted, true);
    assert.equal(stored, true);
});

test('graph installer bypasses service-worker caching so it stores only SHA-verified bytes', async () => {
    const bytes = 'trusted graph tile';
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    let fetchOptions;
    const { routingGraphCacheFile } = graphContext({
        fetch: async (_url, options) => {
            fetchOptions = options;
            return new Response(bytes);
        }
    });
    const cache = {
        async match() { return undefined; },
        async put() {}
    };

    await routingGraphCacheFile(cache, 'https://example.test/tile.gph', hash, new AbortController().signal);
    assert.equal(fetchOptions.cache, 'no-store');
});

test('graph installer accepts uppercase SHA-256 values for cached and downloaded files', async () => {
    const expectedBytes = 'trusted graph tile';
    const expectedHash = crypto.createHash('sha256').update(expectedBytes).digest('hex').toUpperCase();
    const { routingGraphCacheFile } = graphContext({
        fetch: async () => new Response(expectedBytes)
    });
    const cached = {
        async match() { return new Response(expectedBytes); },
        async delete() { assert.fail('A matching cached file should be retained.'); },
        async put() { assert.fail('A matching cached file should not be downloaded again.'); }
    };
    const missing = {
        async match() { return undefined; },
        async put(_url, response) {
            assert.equal(await response.text(), expectedBytes);
        }
    };

    assert.equal(await routingGraphCacheFile(
        cached,
        'https://example.test/cached.gph',
        expectedHash,
        new AbortController().signal
    ), false);
    assert.equal(await routingGraphCacheFile(
        missing,
        'https://example.test/download.gph',
        expectedHash,
        new AbortController().signal
    ), true);
});

test('verified graph cache markers avoid recalculating SHA-256 on later resumes', async () => {
    const caches = memoryCacheStorage();
    const cache = await caches.open('mtbpro-routing-graphs-v1');
    const url = 'https://example.test/api/mtb/navigation/graphs/galicia/r1/tiles/0/001/001.gph';
    const bytes = 'verified tile bytes';
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    await cache.put(url, new Response(bytes));

    let digestCalls = 0;
    const cryptoApi = {
        subtle: {
            async digest(...args) {
                digestCalls++;
                return crypto.webcrypto.subtle.digest(...args);
            }
        }
    };
    const app = graphContext({ caches, cryptoApi });

    assert.equal(await app.routingGraphCachedFileMatches(cache, url, hash), true);
    assert.equal(digestCalls, 1);
    assert.equal(await app.routingGraphCachedFileMatches(cache, url, hash), true);
    assert.equal(digestCalls, 1);
});

test('graph download plans from valid cached hashes and the remaining byte count', async () => {
    const hashes = {
        valid: crypto.createHash('sha256').update('valid').digest('hex'),
        corrupt: crypto.createHash('sha256').update('expected').digest('hex')
    };
    const cachedFiles = new Map([
        ['https://example.test/valid.gph', new Response('valid')],
        ['https://example.test/corrupt.gph', new Response('corrupt')]
    ]);
    const cache = {
        async match(url) { return cachedFiles.get(url); },
        async delete(url) { return cachedFiles.delete(url); }
    };
    const { routingGraphFilesToFetch } = graphContext();
    const plan = await routingGraphFilesToFetch(cache, [
        { url: 'https://example.test/valid.gph', sha256: hashes.valid, size: 100 },
        { url: 'https://example.test/corrupt.gph', sha256: hashes.corrupt, size: 200 },
        { url: 'https://example.test/missing.gph', sha256: hashes.valid, size: 300 }
    ]);

    assert.deepEqual(
        JSON.parse(JSON.stringify(plan.filesToFetch.map(file => file.url))),
        ['https://example.test/corrupt.gph', 'https://example.test/missing.gph']
    );
    assert.equal(plan.pendingBytes, 500);
});

test('failed graph cleanup removes only attempted files when the installed release differs', async () => {
    const deleted = [];
    const cache = { async delete(url) { deleted.push(url); } };
    const { routingGraphCleanupFailedAttempt } = graphContext();
    const attempted = ['https://example.test/new/config.json', 'https://example.test/new/tile.gph'];
    const oldInstallation = { manifestUrl: 'https://example.test/old/manifest.json' };

    assert.equal(await routingGraphCleanupFailedAttempt(
        cache,
        attempted,
        oldInstallation,
        'https://example.test/new/manifest.json'
    ), true);
    assert.deepEqual(deleted, attempted);

    assert.equal(await routingGraphCleanupFailedAttempt(
        cache,
        attempted,
        { manifestUrl: 'https://example.test/new/manifest.json' },
        'https://example.test/new/manifest.json'
    ), false);
    assert.deepEqual(deleted, attempted);
});

test('graph download aborts and settles sibling workers after a worker fails', async () => {
    const { routingGraphAwaitWorkers } = graphContext();
    const controller = new AbortController();
    let siblingSettled = false;
    const failure = new Error('worker failed');
    const sibling = new Promise(resolve => {
        controller.signal.addEventListener('abort', () => {
            siblingSettled = true;
            resolve();
        }, { once: true });
    });

    await assert.rejects(
        routingGraphAwaitWorkers([Promise.reject(failure), sibling], controller),
        failure
    );
    assert.equal(controller.signal.aborted, true);
    assert.equal(siblingSettled, true);
});

test('installed graph remains usable after shell activation purges the previous shell', async () => {
    const caches = memoryCacheStorage();
    const app = graphContext({
        caches,
        fetch: async url => new Response(`asset:${url}`)
    });
    await app.cacheRoutingEngineAssets(new AbortController().signal);
    const metaCache = await caches.open('mtbpro-routing-graph-index-v1');
    const markerUrl = app.routingGraphMarkerUrl('galicia').href;
    const marker = {
        region: 'galicia',
        release: 'r1',
        manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/r1/manifest.json',
        schema: app.ROUTING_GRAPH_SUPPORTED_SCHEMA,
        engineVersion: app.ROUTING_ENGINE_VERSION,
        engineCacheName: app.ROUTING_ENGINE_CACHE_NAME,
        engineCompatibility: app.ROUTING_ENGINE_COMPATIBILITY
    };
    await metaCache.put(markerUrl, new Response(JSON.stringify(marker)));
    await caches.open('mtbpro-shell-old');
    const beforeActivation = await app.getInstalledRoutingGraph('galicia');
    assert.equal(beforeActivation.release, 'r1');

    const handlers = new Map();
    const self = {
        registration: { scope: 'https://example.test/' },
        addEventListener: (type, handler) => handlers.set(type, handler),
        clients: { claim: async () => {} }
    };
    const swContext = vm.createContext({
        self,
        URL,
        Headers,
        Request,
        Response,
        fetch: async () => { throw new Error('offline'); },
        caches,
        console: { warn() {} }
    });
    const swSource = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8')
        .replace("'__CLOUD_SERVER__'", "'https://example.test'")
        .replace("'__GRAPH_SERVER__'", "'https://example.test'");
    vm.runInContext(swSource, swContext);
    const currentShell = vm.runInContext('SHELL', swContext);
    await caches.open(currentShell);

    let activationPromise;
    handlers.get('activate')({ waitUntil: promise => { activationPromise = promise; } });
    await activationPromise;

    const swPolicy = vm.runInContext('({ routingEngineNetworkFirst })', swContext);
    const assetUrl = new URL(app.ROUTING_ENGINE_ASSETS[1], 'https://example.test/');
    const engineResponse = await swPolicy.routingEngineNetworkFirst(new Request(assetUrl));
    assert.equal(await engineResponse.text(), `asset:${assetUrl.href}`);
    assert.equal((await caches.keys()).includes('mtbpro-shell-old'), false);
    assert.equal((await caches.keys()).includes(app.ROUTING_ENGINE_CACHE_NAME), true);
    assert.equal((await app.getOfflineRoutingGraphForRoute([42, -8], [43, -7])).release, 'r1');
});

test('unavailable or incompatible engine assets do not discard the installed graph marker', async () => {
    const caches = memoryCacheStorage();
    const app = graphContext({ caches });
    const metaCache = await caches.open('mtbpro-routing-graph-index-v1');
    const markerUrl = app.routingGraphMarkerUrl('galicia').href;
    const marker = {
        region: 'galicia',
        release: 'r1',
        manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/r1/manifest.json',
        schema: app.ROUTING_GRAPH_SUPPORTED_SCHEMA,
        engineVersion: app.ROUTING_ENGINE_VERSION,
        engineCacheName: app.ROUTING_ENGINE_CACHE_NAME,
        engineCompatibility: app.ROUTING_ENGINE_COMPATIBILITY
    };
    await metaCache.put(markerUrl, new Response(JSON.stringify(marker)));

    assert.equal(await app.getInstalledRoutingGraph('galicia'), null);
    assert.ok(await metaCache.match(markerUrl));

    const engineCache = await caches.open(app.ROUTING_ENGINE_CACHE_NAME);
    for (const asset of app.ROUTING_ENGINE_ASSETS) {
        await engineCache.put(new URL(asset, 'https://example.test/').href, new Response('ready'));
    }
    await metaCache.put(markerUrl, new Response(JSON.stringify({
        ...marker,
        engineCompatibility: 'obsolete-engine'
    })));

    assert.equal(await app.getInstalledRoutingGraph('galicia'), null);
    assert.ok(await metaCache.match(markerUrl));
});

test('legacy graph marker is upgraded when compatible routing assets are available', async () => {
    const caches = memoryCacheStorage();
    const app = graphContext({ caches });
    const engineCache = await caches.open(app.ROUTING_ENGINE_CACHE_NAME);
    for (const asset of app.ROUTING_ENGINE_ASSETS) {
        await engineCache.put(new URL(asset, 'https://example.test/').href, new Response('ready'));
    }
    const metaCache = await caches.open('mtbpro-routing-graph-index-v1');
    const markerUrl = app.routingGraphMarkerUrl('galicia').href;
    await metaCache.put(markerUrl, new Response(JSON.stringify({
        region: 'galicia',
        release: 'r0',
        manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/r0/manifest.json',
        installedAt: Date.now()
    })));

    const installed = await app.getInstalledRoutingGraph('galicia');
    const persisted = await (await metaCache.match(markerUrl)).json();

    assert.equal(installed.release, 'r0');
    assert.equal(persisted.schema, app.ROUTING_GRAPH_SUPPORTED_SCHEMA);
    assert.equal(persisted.engineVersion, app.ROUTING_ENGINE_VERSION);
    assert.equal(persisted.engineCacheName, app.ROUTING_ENGINE_CACHE_NAME);
    assert.equal(persisted.engineCompatibility, app.ROUTING_ENGINE_COMPATIBILITY);
});

test('successful graph install cleanup removes only older releases for the selected region', async () => {
    const caches = memoryCacheStorage();
    const cache = await caches.open('mtbpro-routing-graphs-v1');
    const urls = [
        'https://example.test/api/mtb/navigation/graphs/galicia/old-release/manifest.json',
        'https://example.test/api/mtb/navigation/graphs/galicia/old-release/tiles/0/001/001.gph',
        'https://example.test/api/mtb/navigation/graphs/galicia/new-release/manifest.json',
        'https://example.test/api/mtb/navigation/graphs/galicia/new-release/config.json',
        'https://example.test/api/mtb/navigation/graphs/asturias/old-release/manifest.json'
    ];
    for (const url of urls) await cache.put(url, new Response(url));

    const { routingGraphCleanupOldReleases } = graphContext();
    const removed = await routingGraphCleanupOldReleases(cache, 'galicia', 'new-release');

    assert.equal(removed, 2);
    assert.equal(await cache.match(urls[0]), undefined);
    assert.equal(await cache.match(urls[1]), undefined);
    assert.ok(await cache.match(urls[2]), 'current manifest must be kept');
    assert.ok(await cache.match(urls[3]), 'current release files must be kept');
    assert.ok(await cache.match(urls[4]), 'other regions must be kept');
});
