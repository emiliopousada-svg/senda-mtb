'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const statisticsEngine = require('../app/statistics-engine.js');

function serviceWorkerPolicy({
    fetch: fetchImpl = async () => new Response('ok'),
    caches: cacheApi = {},
    graphServer = 'https://example.test'
} = {}) {
    const self = {
        registration: { scope: 'https://example.test/mtb/' },
        addEventListener() {}
    };
    const context = {
        self,
        URL,
        Headers,
        Request,
        Response,
        fetch: fetchImpl,
        caches: cacheApi,
        console: { warn() {} }
    };
    vm.createContext(context);
    const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8')
        .replace("'__CLOUD_SERVER__'", "'https://example.test'")
        .replace("'__GRAPH_SERVER__'", JSON.stringify(graphServer));
    vm.runInContext(source, context);
    return vm.runInContext('({ isAppRequest, isCacheableResponse, isRoutingEngineRequest, isRoutingGraphRequest, networkFirstInCache, routingEngineNetworkFirst, routingGraphNetworkFirst, ROUTING_ENGINE_CACHE })', context);
}

function request(overrides = {}) {
    return {
        method: 'GET',
        cache: 'default',
        mode: 'cors',
        headers: new Headers(),
        ...overrides
    };
}

test('service worker handles only app shell routes and safe navigations', () => {
    const policy = serviceWorkerPolicy();
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/app/core.bundle.js')), true);
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/app/community.bundle.js')), true);
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/lib/chart.umd.js')), true);
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/lib/ble.js')), true);
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/data.json')), false);
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/index.html?token=secret')), false);
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/api/routes')), false);
    assert.equal(policy.isAppRequest(request(), new URL('https://example.test/mtb/auth/login')), false);
    assert.equal(policy.isAppRequest(request({ cache: 'no-store' }), new URL('https://example.test/mtb/index.html')), false);
    assert.equal(policy.isAppRequest(request({ mode: 'navigate' }), new URL('https://example.test/mtb/')), true);
    assert.equal(policy.isAppRequest(request({ mode: 'navigate' }), new URL('https://example.test/mtb/api/')), false);
});

test('service worker handles versioned app assets without caching private query strings', () => {
    const policy = serviceWorkerPolicy();
    const stylesUrl = new URL('https://example.test/mtb/app/styles.css?v=activity-chart');

    assert.equal(policy.isAppRequest(new Request(stylesUrl), stylesUrl), true);
    assert.equal(policy.isAppRequest(request(), new URL(`${stylesUrl.href}&token=private`)), false);
    assert.equal(policy.isAppRequest(request(), new URL(`${stylesUrl.href}&v=another`)), false);
    assert.equal(policy.isAppRequest(request({ mode: 'navigate' }), new URL('https://example.test/mtb/?v=2')), false);
});

test('network-first serves the precached versioned app asset when offline', async () => {
    const cacheKey = 'https://example.test/mtb/app/styles.css';
    let matchedKey = '';
    const policy = serviceWorkerPolicy({
        fetch: async () => { throw new Error('offline'); },
        caches: {
            async open() {
                return {
                    async match(request) {
                        matchedKey = typeof request === 'string' ? request : request.url;
                        return new Response('cached styles');
                    },
                    async put() {}
                };
            }
        }
    });
    const requestUrl = new URL(`${cacheKey}?v=activity-chart`);

    const response = await policy.networkFirstInCache(new Request(requestUrl), 'shell-test');

    assert.equal(matchedKey, cacheKey);
    assert.equal(await response.text(), 'cached styles');
});

test('network-first falls back to the cached app asset on server errors', async () => {
    const cacheKey = 'https://example.test/mtb/app/dashboard.css';
    let cacheWrites = 0;
    const policy = serviceWorkerPolicy({
        fetch: async () => new Response('temporarily unavailable', { status: 503 }),
        caches: {
            async open() {
                return {
                    async match(request) {
                        assert.equal(request, cacheKey);
                        return new Response('cached dashboard');
                    },
                    async put() { cacheWrites++; }
                };
            }
        }
    });

    const response = await policy.networkFirstInCache(
        new Request(`${cacheKey}?v=recording-icons`),
        'shell-test'
    );

    assert.equal(await response.text(), 'cached dashboard');
    assert.equal(cacheWrites, 0);
});

test('network-first preserves a successful response when optional cache storage fails', async () => {
    let cacheWrites = 0;
    const policy = serviceWorkerPolicy({
        fetch: async () => new Response('fresh network asset'),
        caches: {
            async open() {
                return {
                    async match() { return new Response('stale cached asset'); },
                    async put() {
                        cacheWrites++;
                        throw new Error('storage quota exceeded');
                    }
                };
            }
        }
    });

    const response = await policy.networkFirstInCache(
        new Request('https://example.test/mtb/app/styles.css?v=current'),
        'shell-test'
    );

    assert.equal(await response.text(), 'fresh network asset');
    assert.equal(cacheWrites, 1);
});

test('service worker does not cache private, no-store, or vary-star responses', () => {
    const policy = serviceWorkerPolicy();
    assert.equal(policy.isCacheableResponse(new Response('ok')), true);
    assert.equal(policy.isCacheableResponse(new Response('private', {
        headers: { 'Cache-Control': 'private' }
    })), false);
    assert.equal(policy.isCacheableResponse(new Response('no store', {
        headers: { 'Cache-Control': 'no-store' }
    })), false);
    assert.equal(policy.isCacheableResponse(new Response('vary', {
        headers: { Vary: '*' }
    })), false);
});

test('service worker proxies only public graph-package requests through the agreed PocketBase endpoint', () => {
    const policy = serviceWorkerPolicy();
    const graphUrl = new URL('https://example.test/mtb/api/mtb/navigation/graphs/norte/2026-06/manifest.json');

    assert.equal(policy.isRoutingGraphRequest(request(), graphUrl), true);
    assert.equal(policy.isRoutingGraphRequest(request({
        headers: new Headers({ Authorization: 'Bearer private-token' })
    }), graphUrl), false);
    assert.equal(policy.isRoutingGraphRequest(request(), new URL(`${graphUrl.href}?token=private`)), false);
    assert.equal(policy.isRoutingGraphRequest(request(), new URL('https://example.test/mtb/api/routes')), false);
});

test('routing graph proxy uses the separate base path and caches by the app URL', async () => {
    const graphUrl = new URL('https://example.test/mtb/api/mtb/navigation/graphs/catalog.json');
    let upstreamRequest = null;
    let cacheKey = null;
    const policy = serviceWorkerPolicy({
        graphServer: 'https://mtbpro.ddns.net/graphs/',
        fetch: async req => {
            upstreamRequest = req;
            return new Response('catalog');
        },
        caches: {
            async open() {
                return {
                    async match() {},
                    async put(req) { cacheKey = req.url; }
                };
            }
        }
    });

    const response = await policy.routingGraphNetworkFirst(new Request(graphUrl), graphUrl);

    assert.equal(await response.text(), 'catalog');
    assert.equal(upstreamRequest.url, 'https://mtbpro.ddns.net/graphs/api/mtb/navigation/graphs/catalog.json');
    assert.equal(upstreamRequest.credentials, 'omit');
    assert.equal(cacheKey, graphUrl.href);
});

test('routing engine assets use a dedicated cache and fall back to it offline', async () => {
    const stored = new Response('cached engine asset');
    const assetUrl = new URL('https://example.test/mtb/lib/worker.js');
    const policy = serviceWorkerPolicy({
        fetch: async () => { throw new Error('offline'); },
        caches: {
            async open(name) {
                assert.equal(name, 'mtbpro-routing-engine-v1');
                return {
                    async match(req) {
                        assert.equal(req.url, assetUrl.href);
                        return stored.clone();
                    },
                    async put() {}
                };
            }
        }
    });
    const req = new Request(assetUrl);

    assert.equal(policy.isRoutingEngineRequest(req, assetUrl), true);
    assert.equal(policy.isAppRequest(req, assetUrl), false);
    const response = await policy.routingEngineNetworkFirst(req);
    assert.equal(await response.text(), 'cached engine asset');
});

test('routing engine assets reject query strings and private or no-store requests', () => {
    const policy = serviceWorkerPolicy();
    const assetUrl = new URL('https://example.test/mtb/lib/worker.js');
    assert.equal(policy.isRoutingEngineRequest(request(), assetUrl), true);
    assert.equal(policy.isRoutingEngineRequest(request(), new URL(`${assetUrl.href}?v=2`)), false);
    assert.equal(policy.isRoutingEngineRequest(request({
        headers: new Headers({ Authorization: 'Bearer private-token' })
    }), assetUrl), false);
    assert.equal(policy.isRoutingEngineRequest(request({ cache: 'no-store' }), assetUrl), false);
});

test('service worker returns a network graph when caching the response fails', async () => {
    const policy = serviceWorkerPolicy({
        fetch: async () => new Response('graph data', { status: 200 }),
        caches: {
            async open() {
                return { async put() { throw new Error('quota exceeded'); } };
            }
        }
    });
    const response = await policy.routingGraphNetworkFirst(
        request(),
        new URL('https://example.test/mtb/api/mtb/navigation/graphs/norte/2026-06/manifest.json')
    );

    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'graph data');
});

test('routing graph requests do not substitute a stale cache entry for a server 5xx', async () => {
    const graphUrl = new URL('https://example.test/mtb/api/mtb/navigation/graphs/norte/2026-06/manifest.json');
    let cacheReads = 0;
    const policy = serviceWorkerPolicy({
        fetch: async () => new Response('temporarily unavailable', { status: 503 }),
        caches: {
            async open() {
                return {
                    async match() {
                        cacheReads++;
                        return new Response('cached graph');
                    },
                    async put() {}
                };
            }
        }
    });
    const response = await policy.routingGraphNetworkFirst(new Request(graphUrl), graphUrl);

    assert.equal(response.status, 503);
    assert.equal(await response.text(), 'temporarily unavailable');
    assert.equal(cacheReads, 0);
});

test('routing graph requests still use cached data when the network is unavailable', async () => {
    const graphUrl = new URL('https://example.test/mtb/api/mtb/navigation/graphs/norte/2026-06/manifest.json');
    const policy = serviceWorkerPolicy({
        fetch: async () => { throw new TypeError('network unavailable'); },
        caches: {
            async open() {
                return {
                    async match(request) {
                        assert.equal(request.url, graphUrl.href);
                        return new Response('cached graph');
                    },
                    async put() {}
                };
            }
        }
    });

    const response = await policy.routingGraphNetworkFirst(new Request(graphUrl), graphUrl);

    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'cached graph');
});

test('routing graph requests preserve a server 5xx when no cache is available', async () => {
    const graphUrl = new URL('https://example.test/mtb/api/mtb/navigation/graphs/norte/2026-06/manifest.json');
    const policy = serviceWorkerPolicy({
        fetch: async () => new Response('temporarily unavailable', { status: 503 }),
        caches: { async open() { return { async match() { return undefined; }, async put() {} }; } }
    });
    const response = await policy.routingGraphNetworkFirst(new Request(graphUrl), graphUrl);

    assert.equal(response.status, 503);
    assert.equal(await response.text(), 'temporarily unavailable');
});

test('cancelling a routing graph request aborts the upstream fetch without cache fallback', async () => {
    const graphUrl = new URL('https://example.test/mtb/api/mtb/navigation/graphs/norte/2026-06/tiles/0/a.gph');
    const controller = new AbortController();
    let upstreamRequest = null;
    let cacheReads = 0;
    const policy = serviceWorkerPolicy({
        fetch: request => {
            upstreamRequest = request;
            return new Promise((_resolve, reject) => {
                request.signal.addEventListener('abort', () => {
                    const error = new Error('aborted');
                    error.name = 'AbortError';
                    reject(error);
                }, { once: true });
            });
        },
        caches: {
            async open() {
                return {
                    async match() {
                        cacheReads++;
                        return new Response('cached graph');
                    },
                    async put() {}
                };
            }
        }
    });
    const responsePromise = policy.routingGraphNetworkFirst(
        new Request(graphUrl, { signal: controller.signal }),
        graphUrl
    );

    await new Promise(resolve => setImmediate(resolve));
    controller.abort();

    await assert.rejects(responsePromise, { name: 'AbortError' });
    assert.ok(upstreamRequest);
    assert.equal(upstreamRequest.signal.aborted, true);
    assert.equal(cacheReads, 0);
});

test('failed service worker install deletes only its new cache and keeps the active shell', async () => {
    const handlers = new Map();
    const cacheNames = new Set(['mtbpro-shell-v0.2.25-v15']);
    let installedShell = '';
    const self = {
        registration: { scope: 'https://example.test/mtb/' },
        addEventListener: (type, handler) => handlers.set(type, handler),
        skipWaiting: async () => {}
    };
    const context = {
        self,
        URL,
        Headers,
        Response,
        fetch: async url => url === 'index.html'
            ? new Response('missing', { status: 404 })
            : new Response('ok'),
        caches: {
            async open(name) {
                installedShell = name;
                cacheNames.add(name);
                return { async put() {} };
            },
            async delete(name) { return cacheNames.delete(name); }
        }
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8')
        .replace("'__CLOUD_SERVER__'", "'https://example.test'")
        .replace("'__GRAPH_SERVER__'", "'https://example.test'"), context);

    let installPromise;
    handlers.get('install')({ waitUntil: promise => { installPromise = promise; } });
    await assert.rejects(installPromise);
    assert.equal(cacheNames.has('mtbpro-shell-v0.2.25-v15'), true);
    assert.equal(cacheNames.has(installedShell), false);
});

test('service worker activation deletes old app shells but preserves unrelated origin caches', async () => {
    const handlers = new Map();
    const deleted = [];
    const claimed = { value: false };
    const stores = new Map([
        ['mtbpro-shell-v0.2.25-v15', new Map()],
        ['mtbpro-routing-engine-v1', new Map()],
        ['other-app-shell-v4', new Map()],
        ['shared-library-cache', new Map()]
    ]);
    const self = {
        registration: { scope: 'https://example.test/mtb/' },
        addEventListener: (type, handler) => handlers.set(type, handler),
        clients: { claim: async () => { claimed.value = true; } }
    };
    const context = {
        self,
        URL,
        Headers,
        Response,
        caches: {
            async open(name) {
                if (!stores.has(name)) stores.set(name, new Map());
                const store = stores.get(name);
                return {
                    async match(request) {
                        const url = typeof request === 'string' ? request : request.url;
                        const response = store.get(url);
                        return response && response.clone();
                    },
                    async put(request, response) {
                        const url = typeof request === 'string' ? request : request.url;
                        store.set(url, response.clone());
                    }
                };
            },
            async keys() { return Array.from(stores.keys()); },
            async delete(name) {
                deleted.push(name);
                return stores.delete(name);
            }
        }
    };
    const oldShell = stores.get('mtbpro-shell-v0.2.25-v15');
    for (const asset of ['lib/route-engine.js', 'lib/worker.js', 'lib/valhalla-browser.wasm']) {
        oldShell.set(`https://example.test/mtb/${asset}`, new Response(asset));
    }
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8')
        .replace("'__CLOUD_SERVER__'", "'https://example.test'")
        .replace("'__GRAPH_SERVER__'", "'https://example.test'"), context);
    const shell = vm.runInContext('SHELL', context);
    await context.caches.open(shell);

    let activationPromise;
    handlers.get('activate')({ waitUntil: promise => { activationPromise = promise; } });
    await activationPromise;

    assert.deepEqual(deleted, ['mtbpro-shell-v0.2.25-v15']);
    assert.equal(stores.has(shell), true);
    assert.equal(stores.has('mtbpro-routing-engine-v1'), true);
    assert.equal(stores.has('other-app-shell-v4'), true);
    assert.equal(stores.has('shared-library-cache'), true);
    const engineCache = await context.caches.open('mtbpro-routing-engine-v1');
    const migratedAsset = await engineCache.match('https://example.test/mtb/lib/worker.js');
    assert.equal(await migratedAsset.text(), 'lib/worker.js');
    assert.equal(claimed.value, true);
});

test('service worker precaches every local script and stylesheet loaded by index.html', () => {
    const root = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const shellUrls = new Set([...sw.matchAll(/^\s*'([^']+)',?$/gm)].map(match => match[1]));
    const localAssets = [
        ...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi),
        ...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/gi)
    ].map(match => match[1]).filter(asset => !/^https?:\/\//i.test(asset));
    const missing = localAssets
        .map(asset => asset.split(/[?#]/, 1)[0])
        .filter(asset => !shellUrls.has(asset));
    assert.deepEqual(missing, [], `Faltan en SHELL_URLS de sw.js: ${missing.join(', ')}`);
});

test('service worker precaches the route parser and its offline worker', () => {
    const root = path.join(__dirname, '..');
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const shellUrls = new Set([...sw.matchAll(/^\s*'([^']+)',?$/gm)].map(match => match[1]));
    const parserAssets = ['app/route-files.js', 'app/route-files-worker.js'];
    const missing = parserAssets.filter(asset =>
        !shellUrls.has(asset) || !fs.existsSync(path.join(root, asset))
    );

    assert.deepEqual(missing, [], `Faltan recursos del parser en el precache: ${missing.join(', ')}`);
});

test('lazy application domains stay in the offline shell while their execution is deferred', () => {
    const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    const shell = sw.match(/const SHELL_URLS = \[([\s\S]*?)\];/)[1];
    const deferred = sw.match(/const DEFERRED_APP_URLS = \[([\s\S]*?)\];/)[1];
    assert.match(shell, /\.\.\.DEFERRED_APP_URLS/);
    for (const asset of [
        'app/community.bundle.js',
        'app/tools.bundle.js',
        'lib/chart.umd.js',
        'lib/fit.js'
    ]) {
        const escapedAsset = new RegExp(asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        assert.match(deferred, escapedAsset);
    }
});

test('MapLibre assets are cached on demand instead of blocking the offline shell install', () => {
    const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    const shell = sw.match(/const SHELL_URLS = \[([\s\S]*?)\];/)[1];
    const onDemand = sw.match(/const ON_DEMAND_LIBRARY_URLS = \[([\s\S]*?)\];/)[1];
    assert.doesNotMatch(shell, /lib\/maplibre-gl\.(?:css|js)/);
    assert.match(onDemand, /lib\/maplibre-gl\.css/);
    assert.match(onDemand, /lib\/maplibre-gl\.js/);
    assert.match(onDemand, /lib\/maplibre-gl-worker\.mjs/);
    assert.match(sw, /SHELL_URLS\s*\n?\s*\.concat\(ON_DEMAND_LIBRARY_URLS\)/);
});

test('service worker precaches page hero and metric artwork', () => {
    const root = path.join(__dirname, '..');
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const shellUrls = new Set([...sw.matchAll(/^\s*'([^']+)',?$/gm)].map(match => match[1]));
    const heroImages = [
        'app/routes-hero-mountains.webp',
        'app/community-hero.webp',
        'app/stats-hero.webp',
        'app/home-hero.webp',
        'app/profile-hero.webp'
    ];
    for (const hero of heroImages) {
        assert.equal(shellUrls.has(hero), true);
        assert.equal(fs.existsSync(path.join(root, hero)), true);
    }
});

test('service worker precaches all supplied activity illustrations', () => {
    const root = path.join(__dirname, '..');
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const shellUrls = new Set([...sw.matchAll(/^\s*'([^']+)',?$/gm)].map(match => match[1]));
    const icons = ['mtb', 'hiking', 'road', 'horse', 'running']
        .map(type => `app/activity-icons/${type}.png`);
    const missing = icons.filter(icon => !shellUrls.has(icon) || !fs.existsSync(path.join(root, icon)));

    assert.deepEqual(missing, [], `Faltan ilustraciones del selector en el precache: ${missing.join(', ')}`);
});

test('cloud API and route sync load before cloud startup', () => {
    const prepareWeb = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'prepare-web.js'), 'utf8');
    const apiIndex = prepareWeb.indexOf("'app/cloud-api.js'");
    const routeSyncIndex = prepareWeb.indexOf("'app/cloud-routes-sync.js'");
    const cloudIndex = prepareWeb.indexOf("'lib/cloud.js'");

    assert.ok(apiIndex >= 0 && routeSyncIndex >= 0 && cloudIndex >= 0);
    assert.ok(apiIndex < routeSyncIndex && routeSyncIndex < cloudIndex);
});

test('the CSP blocks inline and CDN scripts while keeping libraries local', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const policy = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
    assert.ok(policy, 'index.html must declare a Content Security Policy');
    assert.match(policy[1], /(?:^|;)\s*script-src 'self' 'wasm-unsafe-eval'(?:;|$)/);
    assert.doesNotMatch(policy[1], /script-src[^;]*unsafe-inline/i);
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc=["']https?:\/\//i);
    assert.doesNotMatch(html, /\son(?:click|load|error|submit|change|input)\s*=/i);
    assert.doesNotMatch(html, /(?:src|href)="lib\/maplibre-gl\.(?:js|css)"/);
});

test('manifest icons exist with the declared sizes', () => {
    const root = path.join(__dirname, '..');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
    for (const icon of manifest.icons.filter(item => item.type === 'image/png')) {
        const file = fs.readFileSync(path.join(root, icon.src));
        const width = file.readUInt32BE(16);
        const height = file.readUInt32BE(20);
        assert.equal(`${width}x${height}`, icon.sizes, `${icon.src} no mide ${icon.sizes}`);
    }
});

test('offline routing survives a service worker update that purges old app shell caches', async () => {
    const stores = new Map();
    const caches = {
        async open(name) {
            if (!stores.has(name)) stores.set(name, new Map());
            const map = stores.get(name);
            const cacheKey = req => new URL(typeof req === 'string' ? req : req.url, 'https://example.test/mtb/').href;
            return {
                async match(req) {
                    const stored = map.get(cacheKey(req));
                    return stored ? stored.clone() : undefined;
                },
                async put(req, response) {
                    map.set(cacheKey(req), response.clone());
                },
                async delete(req) {
                    return map.delete(cacheKey(req));
                }
            };
        },
        async keys() { return Array.from(stores.keys()); },
        async delete(name) { return stores.delete(name); }
    };

    const configBytes = JSON.stringify({ mjolnir: { tile_dir: '/tiles' } });
    const tileBytes = 'valhalla-tile-bytes';
    const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
    const catalogJson = JSON.stringify({
        schema: 1,
        regions: {
            galicia: {
                release: 'galicia-2026-06',
                manifest: 'galicia/galicia-2026-06/manifest.json'
            }
        }
    });
    const manifestJson = JSON.stringify({
        schema: 1,
        release: 'galicia-2026-06',
        config: {
            url: 'valhalla.json',
            sha256: sha256(configBytes),
            size: Buffer.byteLength(configBytes)
        },
        tiles: {
            '0/001/001.gph': {
                path: '0/001/001.gph',
                sha256: sha256(tileBytes),
                size: Buffer.byteLength(tileBytes)
            }
        }
    });

    let online = true;
    const networkFetch = async input => {
        if (!online) throw new TypeError('Failed to fetch: offline');
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/api/mtb/navigation/graphs/catalog.json')) return new Response(catalogJson, { status: 200 });
        if (url.endsWith('/api/mtb/navigation/graphs/galicia/galicia-2026-06/manifest.json')) return new Response(manifestJson, { status: 200 });
        if (url.endsWith('/api/mtb/navigation/graphs/galicia/galicia-2026-06/valhalla.json')) return new Response(configBytes, { status: 200 });
        if (url.endsWith('/api/mtb/navigation/graphs/galicia/galicia-2026-06/tiles/0/001/001.gph')) return new Response(tileBytes, { status: 200 });
        if (url.endsWith('/lib/route-engine.js')) return new Response('window.MTBRouteEngine = {};', { status: 200 });
        if (url.endsWith('/lib/worker.js')) return new Response('// valhalla worker', { status: 200 });
        if (url.endsWith('/lib/valhalla-browser.wasm')) return new Response('wasm-binary', { status: 200 });
        return new Response('shell-asset', { status: 200 });
    };

    function bootServiceWorker(versionTag) {
        const handlers = new Map();
        const self = {
            registration: { scope: 'https://example.test/mtb/' },
            addEventListener: (type, handler) => handlers.set(type, handler),
            skipWaiting: async () => {},
            clients: { claim: async () => {} }
        };
        const context = vm.createContext({
            self,
            URL,
            Headers,
            Request,
            Response,
            caches,
            console: { warn() {} },
            fetch: input => networkFetch(typeof input === 'string'
                ? new URL(input, 'https://example.test/mtb/').href
                : input)
        });
        const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8')
            .replace('__APP_VERSION__', versionTag)
            .replace('__SW_HASH__', versionTag)
            .replace("'__CLOUD_SERVER__'", "'https://example.test'")
            .replace("'__GRAPH_SERVER__'", "'https://example.test'");
        vm.runInContext(source, context);
        const shellName = vm.runInContext('SHELL', context);
        const engineCacheName = vm.runInContext('ROUTING_ENGINE_CACHE', context);

        return {
            shellName,
            engineCacheName,
            async activateVersion() {
                let installPromise;
                handlers.get('install')({ waitUntil: p => { installPromise = p; } });
                await installPromise;
                let activatePromise;
                handlers.get('activate')({ waitUntil: p => { activatePromise = p; } });
                await activatePromise;
            },
            async dispatchFetch(url, options = {}) {
                const req = new Request(url, options);
                let respondedWith = null;
                handlers.get('fetch')({
                    request: req,
                    respondWith: promise => { respondedWith = promise; }
                });
                return respondedWith ? await respondedWith : await networkFetch(req);
            }
        };
    }

    // 1. Install and activate SW v1
    const sw1 = bootServiceWorker('0.2.25');
    await sw1.activateVersion();

    // 2. Download graph and routing engine through SW v1 while online
    const downloadElements = new Map([
        ['offline-region', { value: 'galicia', selectedIndex: 0, options: [{ text: 'Galicia' }], addEventListener() {} }],
        ['btn-download-routing-graph', { disabled: false, addEventListener() {} }],
        ['btn-cancel-routing-graph', { disabled: true, addEventListener() {} }],
        ['btn-clear-routing-graphs', { addEventListener() {} }],
        ['offline-routing-graph-status', { textContent: '' }],
        ['offline-routing-graph-progress-fill', { style: { width: '0%' } }],
        ['offline-routing-graph-progress', { hidden: true }]
    ]);
    const downloadContext = vm.createContext({
        URL,
        Request,
        Response,
        AbortController,
        Uint8Array,
        crypto: crypto.webcrypto,
        caches,
        location: { origin: 'https://example.test' },
        document: { baseURI: 'https://example.test/mtb/' },
        window: { caches },
        navigator: { onLine: true, serviceWorker: { controller: {} } },
        REGION_BOUNDS: { galicia: [{ west: -10, east: -5, south: 40, north: 45 }] },
        $: id => downloadElements.get(id) || null,
        offlineMapsRequireAccount: () => true,
        formatOfflineBytes: bytes => `${bytes} B`,
        toast() {},
        console,
        fetch: (input, init) => sw1.dispatchFetch(input instanceof URL ? input.href : input, init)
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-route-graphs.js'), 'utf8'), downloadContext);
    await downloadContext.downloadRoutingGraph();

    assert.equal(stores.get(sw1.engineCacheName).has('https://example.test/mtb/lib/route-engine.js'), true);
    assert.equal(stores.get(sw1.engineCacheName).has('https://example.test/mtb/lib/worker.js'), true);
    assert.equal(stores.get(sw1.engineCacheName).has('https://example.test/mtb/lib/valhalla-browser.wasm'), true);
    assert.equal(stores.get(sw1.shellName).has('https://example.test/mtb/lib/valhalla-browser.wasm'), false);

    const graphMarkerUrl = 'https://example.test/mtb/api/mtb/navigation/graphs/.installed/galicia.json';
    const graphIndex = await caches.open('mtbpro-routing-graph-index-v1');
    const currentMarker = await (await graphIndex.match(graphMarkerUrl)).json();
    delete currentMarker.schema;
    delete currentMarker.engineVersion;
    delete currentMarker.engineCacheName;
    delete currentMarker.engineCompatibility;
    await graphIndex.put(graphMarkerUrl, new Response(JSON.stringify(currentMarker)));
    const oldShellCache = await caches.open(sw1.shellName);
    const oldEngineCache = await caches.open(sw1.engineCacheName);
    for (const asset of ['lib/route-engine.js', 'lib/worker.js', 'lib/valhalla-browser.wasm']) {
        const assetUrl = `https://example.test/mtb/${asset}`;
        await oldShellCache.put(assetUrl, await oldEngineCache.match(assetUrl));
    }
    await caches.delete(sw1.engineCacheName);

    // 3. Upgrade to SW v2 and purge old mtbpro-shell-* cache
    const sw2 = bootServiceWorker('0.2.26');
    await sw2.activateVersion();

    assert.equal(stores.has(sw1.shellName), false);
    assert.equal(stores.has(sw2.shellName), true);
    assert.equal(stores.has(sw2.engineCacheName), true);
    assert.equal(stores.has('mtbpro-routing-graphs-v1'), true);
    assert.equal(stores.has('mtbpro-routing-graph-index-v1'), true);

    // 4. Start app offline and calculate an offline route
    online = false;
    const appShellResponse = await sw2.dispatchFetch('https://example.test/mtb/app/core.bundle.js');
    const engineScriptResponse = await sw2.dispatchFetch('https://example.test/mtb/lib/route-engine.js');
    assert.equal(appShellResponse.status, 200);
    assert.equal(engineScriptResponse.status, 200);

    const offlineAppContext = vm.createContext({
        URL,
        Request,
        Response,
        AbortController,
        Uint8Array,
        Math,
        Number,
        Array,
        Map,
        Set,
        Promise,
        setTimeout,
        clearTimeout,
        crypto: crypto.webcrypto,
        caches,
        location: { origin: 'https://example.test' },
        document: { baseURI: 'https://example.test/mtb/' },
        navigator: { onLine: false },
        MTBStatisticsEngine: statisticsEngine,
        REGION_BOUNDS: { galicia: [{ west: -10, east: -5, south: 40, north: 45 }] },
        $: () => null,
        console,
        fetch: (input, init) => sw2.dispatchFetch(input instanceof URL ? input.href : input, init)
    });
    offlineAppContext.window = {
        caches,
        addEventListener() {},
        MTBRouteEngine: {
            async createRouter({ manifestUrl, workerUrl, wasmUrl }) {
                const [manifestRes, workerRes, wasmRes] = await Promise.all([
                    offlineAppContext.fetch(manifestUrl),
                    offlineAppContext.fetch(workerUrl),
                    offlineAppContext.fetch(wasmUrl)
                ]);
                assert.equal(manifestRes.status, 200);
                assert.equal(workerRes.status, 200);
                assert.equal(wasmRes.status, 200);
                const manifest = await manifestRes.json();
                const configRes = await offlineAppContext.fetch(new URL(manifest.config.url, manifestUrl).href);
                const tileRes = await offlineAppContext.fetch(new URL(`tiles/${manifest.tiles['0/001/001.gph'].path}`, manifestUrl).href);
                assert.equal(configRes.status, 200);
                assert.equal(tileRes.status, 200);
                return {
                    async route() {
                        return {
                            native: {
                                trip: {
                                    legs: [{
                                        shape: '_p~iF~ps|U_ulLnnqC',
                                        summary: { length: 1.25 },
                                        maneuvers: [{ type: 10, instruction: 'Gira a la derecha', length: 0.4 }]
                                    }]
                                }
                            }
                        };
                    },
                    async dispose() {}
                };
            }
        }
    };

    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-route-graphs.js'), 'utf8'), offlineAppContext);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'route-following.js'), 'utf8'), offlineAppContext);

    const route = await offlineAppContext.calculateRouteRecalculation(
        [42.5, -8.5],
        [42.51, -8.49],
        new AbortController().signal
    );
    assert.equal(route.source, 'valhalla-local');
    assert.equal(route.shape, '_p~iF~ps|U_ulLnnqC');
    assert.equal(route.distanceMeters, 1250);
    assert.equal(route.maneuvers.length, 1);
    const upgradedMarker = await (await (await caches.open('mtbpro-routing-graph-index-v1'))
        .match(graphMarkerUrl)).json();
    assert.equal(upgradedMarker.schema, 1);
    assert.equal(upgradedMarker.engineVersion, 1);
    assert.equal(upgradedMarker.engineCompatibility, 'valhalla-browser-v1');

    // 5. If the routing engine cache is missing, the graph is no longer reported as installed
    await caches.delete(sw2.engineCacheName);
    assert.equal(await offlineAppContext.getInstalledRoutingGraph('galicia'), null);
});
