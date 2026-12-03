'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function serviceWorkerPolicy({ fetch: fetchImpl = async () => new Response('ok'), caches: cacheApi = {} } = {}) {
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
        .replace("'__CLOUD_SERVER__'", "'https://example.test'");
    vm.runInContext(source, context);
    return vm.runInContext('({ isAppRequest, isCacheableResponse, isRoutingEngineRequest, isRoutingGraphRequest, routingEngineNetworkFirst, routingGraphNetworkFirst, ROUTING_ENGINE_CACHE })', context);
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
    assert.equal(policy.isAppRequest(req, assetUrl), true);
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
        .replace("'__CLOUD_SERVER__'", "'https://example.test'"), context);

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
    const cacheNames = new Set([
        'mtbpro-shell-v0.2.25-v15',
        'mtbpro-routing-engine-v1',
        'other-app-shell-v4',
        'shared-library-cache'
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
            async keys() { return Array.from(cacheNames); },
            async delete(name) {
                deleted.push(name);
                return cacheNames.delete(name);
            }
        }
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8')
        .replace("'__CLOUD_SERVER__'", "'https://example.test'"), context);
    const shell = vm.runInContext('SHELL', context);
    cacheNames.add(shell);

    let activationPromise;
    handlers.get('activate')({ waitUntil: promise => { activationPromise = promise; } });
    await activationPromise;

    assert.deepEqual(deleted, ['mtbpro-shell-v0.2.25-v15']);
    assert.equal(cacheNames.has(shell), true);
    assert.equal(cacheNames.has('mtbpro-routing-engine-v1'), true);
    assert.equal(cacheNames.has('other-app-shell-v4'), true);
    assert.equal(cacheNames.has('shared-library-cache'), true);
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
        'app/routes-hero-mountains.png',
        'app/community-hero.png',
        'app/stats-hero.png',
        'app/home-hero.png',
        'app/profile-hero.png',
        'app/profile-distance-card.png',
        'app/profile-ascent-card.png',
        'app/profile-time-card.png'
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
    const icons = ['mtb', 'hiking', 'road', 'horse', 'running', 'indoor']
        .map(type => `app/activity-icons/${type}.png`);
    const missing = icons.filter(icon => !shellUrls.has(icon) || !fs.existsSync(path.join(root, icon)));

    assert.deepEqual(missing, [], `Faltan ilustraciones del selector en el precache: ${missing.join(', ')}`);
});

test('cloud API and route sync load before cloud startup', () => {
    const prepareWeb = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'prepare-web.js'), 'utf8');
    const apiIndex = prepareWeb.indexOf("'app/cloud-api.js'");
    const routeSyncIndex = prepareWeb.indexOf("'app/cloud-routes-sync.js'");
    const cloudIndex = prepareWeb.indexOf("'app/cloud.js'");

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
