'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { offlinePoiQuery, offlinePoiNormalize } = require('../app/offline-pois.js');

test('POI queries are constrained to valid downloaded area bounds', () => {
    const query = offlinePoiQuery([{ south: 41.8, west: -9.3, north: 43.85, east: -6.7 }]);
    assert.match(query, /41\.8,-9\.3,43\.85,-6\.7/);
    assert.match(query, /pharmacy/);
    assert.match(query, /viewpoint/);
    assert.throws(() => offlinePoiQuery([{ south: 1, west: 0, north: 0, east: 1 }]));
});

test('OSM points preserve IDs, categories, attribution and deduplicate elements', () => {
    const points = offlinePoiNormalize({ elements: [
        { type: 'node', id: 1, lat: 42, lon: -8, tags: { amenity: 'pharmacy', name: 'Farmacia' } },
        { type: 'node', id: 1, lat: 42, lon: -8, tags: { amenity: 'pharmacy', name: 'Farmacia' } },
        { type: 'way', id: 2, center: { lat: 43, lon: -7 }, tags: { tourism: 'viewpoint' } },
        { type: 'node', id: 4, lat: 42, lon: -8, tags: { amenity: 'fountain' } },
        { type: 'node', id: 3, lat: 1000, lon: -8, tags: { amenity: 'hospital' } }
    ] });
    assert.equal(points.length, 3);
    assert.deepEqual(points.map(point => point.category), ['pharmacy', 'viewpoint', 'fountain']);
    assert.equal(points[0].id, 'osm:node:1');
    assert.equal(points[0].source, 'osm');
    assert.equal(points[2].waterNote, 'Potabilidad no verificada.');
    assert.throws(() => offlinePoiNormalize({ elements: [], remark: 'runtime error' }));
});

test('a failed OSM refresh keeps the previously downloaded region', async () => {
    const saved = new Map([['osm-pois:galicia', { points: [{ id: 'existing' }] }]]);
    const context = vm.createContext({
        AbortController, URL, URLSearchParams, setTimeout, clearTimeout,
        APP_POI_OVERPASS_URL: 'https://overpass.example.com/api/interpreter',
        fetch: async () => ({ ok: true, json: async () => ({ elements: [], remark: 'timeout' }) }),
        OFFLINE_META_STORE: 'metadata',
        openOfflineDb: async () => ({
            transaction() {
                const tx = { objectStore: () => ({ put(value, key) { saved.set(key, value); } }) };
                queueMicrotask(() => tx.oncomplete());
                return tx;
            }
        })
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-pois.js'), 'utf8'), context);
    const area = [{ south: 41.8, west: -9.3, north: 43.85, east: -6.7 }];
    await assert.rejects(context.downloadOfflinePoiRegion('galicia', area), /incompleta/);
    assert.equal(saved.get('osm-pois:galicia').points[0].id, 'existing');
});

test('regional POI downloads require a configured HTTPS Overpass instance', async () => {
    const context = vm.createContext({ URL, APP_POI_OVERPASS_URL: '' });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-pois.js'), 'utf8'), context);
    await assert.rejects(context.downloadOfflinePoiRegion('galicia', []), /instancia Overpass configurada/);
    context.APP_POI_OVERPASS_URL = 'http://example.com/api/interpreter';
    await assert.rejects(context.downloadOfflinePoiRegion('galicia', []), /HTTPS/);
});