'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { offlinePoiNormalizePackage } = require('../app/offline-pois.js');
const { REGION_BOUNDS } = require('../app/offline-maps.js');

const coverage = [-9.3, 41.8, -6.7, 43.85];
const sourceSha256 = 'a'.repeat(64);
const poiPoints = [{
    id: 'osm:n123',
    category: 'fountain',
    name: 'Fuente',
    lat: 42.8,
    lng: -8.5,
    waterNote: ''
}];

function packageData(overrides = {}) {
    return {
        schema: 1,
        region: 'galicia',
        release: 'galicia-r1',
        coverage,
        count: poiPoints.length,
        source: {
            kind: 'openstreetmap',
            license: 'ODbL 1.0',
            attribution: '© OpenStreetMap contributors, ODbL 1.0.',
            sha256: sourceSha256,
            sourceDateEpoch: 1789603200
        },
        points: poiPoints,
        ...overrides
    };
}

function createDownloadContext({ packageOverrides = {}, hashOverride = null, loadCatalog } = {}) {
    const saved = new Map([['osm-pois:galicia', { points: [{ id: 'previous' }] }]]);
    const data = packageData(packageOverrides);
    const bytes = Buffer.from(JSON.stringify(data));
    const hash = hashOverride || crypto.createHash('sha256').update(bytes).digest('hex');
    const manifest = {
        schema: 1,
        release: 'galicia-r1',
        source: { sha256: sourceSha256 },
        build: { sourceDateEpoch: 1789603200 },
        coverage,
        pois: {
            schema: 1,
            file: 'pois.json',
            sha256: hash,
            size: bytes.length,
            count: data.count,
            sourceSha256,
            sourceDateEpoch: 1789603200
        }
    };
    const database = {
        transaction() {
            const tx = {
                objectStore() {
                    return {
                        put(value, key) {
                            saved.set(key, value);
                            queueMicrotask(() => tx.oncomplete());
                        }
                    };
                }
            };
            return tx;
        }
    };
    const context = vm.createContext({
        AbortController,
        Buffer,
        REGION_BOUNDS,
        Response,
        TextDecoder,
        URL,
        clearTimeout,
        crypto: crypto.webcrypto,
        document: { baseURI: 'https://example.test/' },
        fetch: async url => String(url).endsWith('/manifest.json')
            ? new Response(JSON.stringify(manifest))
            : new Response(bytes),
        loadRoutingGraphCatalog: loadCatalog || (async () => ({
            regions: {
                galicia: {
                    release: 'galicia-r1',
                    manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/galicia-r1/manifest.json'
                }
            }
        })),
        openOfflineDb: async () => database,
        OFFLINE_META_STORE: 'metadata',
        setTimeout,
        console
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-pois.js'), 'utf8'), context);
    return { context, saved };
}

test('verified regional POI package normalizes points and preserves water caveats', () => {
    const packageJson = packageData({
        points: [
            ...poiPoints,
            { id: 'osm:a77', category: 'viewpoint', name: 'Mirador', lat: 42.9, lng: -8.4 },
            { id: 'osm:w77', category: 'fountain', name: '', lat: 42.9, lng: -8.4, waterNote: 'Potabilidad no verificada.' }
        ],
        count: 3
    });
    const points = offlinePoiNormalizePackage(packageJson, {
        region: 'galicia',
        release: 'galicia-r1',
        coverage,
        sourceSha256,
        sourceDateEpoch: 1789603200,
        areas: REGION_BOUNDS.galicia
    });

    assert.equal(points.length, 3);
    assert.equal(points[0].source, 'osm');
    assert.equal(points[2].waterNote, 'Potabilidad no verificada.');
});

test('regional POI package rejects mismatched release, source, duplicates and out-of-region points', () => {
    const expected = {
        region: 'galicia',
        release: 'galicia-r1',
        coverage,
        sourceSha256,
        sourceDateEpoch: 1789603200,
        areas: REGION_BOUNDS.galicia
    };
    assert.throws(() => offlinePoiNormalizePackage(packageData({ release: 'old-release' }), expected), /no coincide/);
    assert.throws(() => offlinePoiNormalizePackage(packageData({
        source: { ...packageData().source, sha256: 'b'.repeat(64) }
    }), expected), /no coincide/);
    assert.throws(() => offlinePoiNormalizePackage(packageData({
        source: { ...packageData().source, sourceDateEpoch: 1789603201 }
    }), expected), /no coincide/);
    assert.throws(() => offlinePoiNormalizePackage(packageData({
        points: [...poiPoints, ...poiPoints],
        count: 2
    }), expected), /no válido/);
    assert.throws(() => offlinePoiNormalizePackage(packageData({
        points: [{ ...poiPoints[0], lng: -6.6 }]
    }), expected), /fuera de su región/);
});

test('regional POI package merges area and source-object identities', () => {
    const points = offlinePoiNormalizePackage(packageData({
        points: [
            { ...poiPoints[0], id: 'osm:w123' },
            { ...poiPoints[0], id: 'osm:a246', category: 'viewpoint' },
            { ...poiPoints[0], id: 'osm:r789' },
            { ...poiPoints[0], id: 'osm:a1579', category: 'church' }
        ],
        count: 4
    }), {
        region: 'galicia',
        release: 'galicia-r1',
        coverage,
        sourceSha256,
        sourceDateEpoch: 1789603200,
        areas: REGION_BOUNDS.galicia
    });

    assert.deepEqual(points.map(point => point.id), ['osm:w123', 'osm:r789']);
});

test('regional POI downloader verifies the published SHA-256 before replacing local points', async () => {
    const { context, saved } = createDownloadContext();

    const count = await context.downloadOfflinePoiRegion('galicia');

    assert.equal(count, 1);
    assert.equal(saved.get('osm-pois:galicia').points[0].id, 'osm:n123');
    assert.equal(saved.get('osm-pois:galicia').release, 'galicia-r1');
});

test('POI package loader forwards its abort signal to the graph catalog request', async () => {
    let requestSignal;
    const { context } = createDownloadContext({
        loadCatalog: async signal => {
            requestSignal = signal;
            return {
                regions: {
                    galicia: {
                        release: 'galicia-r1',
                        manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/galicia-r1/manifest.json'
                    }
                }
            };
        }
    });
    const controller = new AbortController();

    await context.loadOfflinePoiPackage('galicia', controller.signal);

    assert.equal(requestSignal, controller.signal);
});

test('failed POI package integrity check keeps the previous offline region intact', async () => {
    const { context, saved } = createDownloadContext({ hashOverride: '0'.repeat(64) });

    await assert.rejects(context.downloadOfflinePoiRegion('galicia'), /integridad/);

    assert.equal(saved.get('osm-pois:galicia').points[0].id, 'previous');
});

test('POI package download reports when the graph release has no POI artifact', async () => {
    const context = vm.createContext({
        URL,
        document: { baseURI: 'https://example.test/' },
        fetch: async () => new Response(JSON.stringify({
            schema: 1,
            release: 'galicia-r1',
            source: { sha256: sourceSha256 },
            build: { sourceDateEpoch: 1789603200 },
            coverage,
            tiles: {}
        })),
        loadRoutingGraphCatalog: async () => ({
            regions: {
                galicia: {
                    release: 'galicia-r1',
                    manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/galicia-r1/manifest.json'
                }
            }
        })
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-pois.js'), 'utf8'), context);

    await assert.rejects(
        context.loadOfflinePoiPackage('galicia', new AbortController().signal),
        error => error.code === 'OFFLINE_POI_PACKAGE_MISSING'
    );
});
