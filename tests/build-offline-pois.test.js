'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { REGION_BOUNDS } = require('../app/offline-maps.js');
const {
    buildFromOsmExtract,
    buildPoiPackageFromFeatures,
    coverageContainsRegion,
    representativePosition
} = require('../scripts/build-offline-pois.js');

const coverage = [-9.3, 41.8, -6.7, 43.85];

test('POI package builder converts OSM nodes, ways and relations into regional points', () => {
    const packageData = buildPoiPackageFromFeatures([
        {
            id: 'n123',
            properties: { amenity: 'drinking_water', drinking_water: 'yes', name: 'Fuente' },
            geometry: { type: 'Point', coordinates: [-8.5, 42.8] }
        },
        {
            id: 'w228',
            properties: { tourism: 'viewpoint', name: 'Mirador' },
            geometry: { type: 'LineString', coordinates: [[-8.2, 42.2], [-8, 42.2], [-8, 42.4], [-8.2, 42.4], [-8.2, 42.2]] }
        },
        {
            id: 'a456',
            properties: { tourism: 'viewpoint', name: 'Mirador' },
            geometry: {
                type: 'Polygon',
                coordinates: [[[-8.2, 42.2], [-8, 42.2], [-8, 42.4], [-8.2, 42.4], [-8.2, 42.2]]]
            }
        },
        {
            id: 'a1579',
            properties: { amenity: 'fountain' },
            geometry: {
                type: 'MultiPolygon',
                coordinates: [[[[-8.4, 42.4], [-8.2, 42.4], [-8.2, 42.6], [-8.4, 42.6], [-8.4, 42.4]]]]
            }
        },
        {
            id: 'w124',
            properties: { shop: 'bicycle', name: 'Taller' },
            geometry: { type: 'LineString', coordinates: [[-8.4, 42.5], [-8.3, 42.6]] }
        },
        {
            id: 'n999',
            properties: { amenity: 'pharmacy' },
            geometry: { type: 'Point', coordinates: [-6.6, 42.8] }
        },
        {
            id: 'n1000',
            properties: { amenity: 'school' },
            geometry: { type: 'Point', coordinates: [-8.4, 42.8] }
        }
    ], {
        region: 'galicia',
        release: 'galicia-r1',
        coverage,
        sourceSha256: 'a'.repeat(64),
        sourceDateEpoch: 1789603200
    });

    assert.equal(packageData.count, 4);
    assert.deepEqual(packageData.points.map(point => point.id), ['osm:n123', 'osm:r789', 'osm:w124', 'osm:w228']);
    assert.deepEqual(
        [
            packageData.points.find(point => point.id === 'osm:w228').lat,
            packageData.points.find(point => point.id === 'osm:w228').lng
        ],
        [42.3, -8.1]
    );
    assert.equal(packageData.points.find(point => point.id === 'osm:r789').waterNote, 'Potabilidad no verificada.');
    assert.equal(packageData.source.attribution, '© OpenStreetMap contributors, ODbL 1.0.');
});

test('POI package builder reports representative geometry centers and requires complete coverage', () => {
    const center = representativePosition({
        type: 'LineString',
        coordinates: [[-8.5, 42.8], [-8.3, 42.9]]
    });
    assert.ok(Math.abs(center.lat - 42.85) < 1e-9);
    assert.ok(Math.abs(center.lng + 8.4) < 1e-9);
    assert.equal(coverageContainsRegion(coverage, REGION_BOUNDS.galicia), true);
    assert.equal(coverageContainsRegion([-9.3, 41.8, -8, 43.85], REGION_BOUNDS.galicia), false);
});

test('POI package build verifies the source extract and updates its graph manifest', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'senda-poi-builder-test-'));
    const root = path.join(workspace, 'routing-graphs');
    const release = 'galicia-r1';
    const releaseDir = path.join(root, 'galicia', release);
    fs.mkdirSync(releaseDir, { recursive: true });
    const inputPath = path.join(workspace, 'source.osm.pbf');
    fs.writeFileSync(inputPath, 'fixture-pbf');
    const sourceSha256 = crypto.createHash('sha256').update('fixture-pbf').digest('hex');
    fs.writeFileSync(path.join(root, 'catalog.json'), JSON.stringify({
        schema: 1,
        regions: { galicia: { release, manifest: `galicia/${release}/manifest.json` } }
    }));
    fs.writeFileSync(path.join(releaseDir, 'manifest.json'), JSON.stringify({
        schema: 1,
        release,
        coverage,
        source: { sha256: sourceSha256 },
        build: { sourceDateEpoch: 1789603200 }
    }));

    try {
        const result = await buildFromOsmExtract({
            input: inputPath,
            region: 'galicia',
            'release-dir': releaseDir
        }, {
            runOsmium(_binary, command, args) {
                if (command === 'tags-filter') {
                    fs.writeFileSync(args[1], 'filtered');
                    return;
                }
                assert.equal(command, 'export');
                assert.ok(args.includes('--stop-on-error'));
                fs.writeFileSync(args[1], JSON.stringify({
                    type: 'FeatureCollection',
                    features: [{
                        id: 'n123',
                        properties: { amenity: 'drinking_water', name: 'Fuente' },
                        geometry: { type: 'Point', coordinates: [-8.5, 42.8] }
                    }]
                }));
            }
        });
        const manifest = JSON.parse(fs.readFileSync(path.join(releaseDir, 'manifest.json'), 'utf8'));
        const poiBytes = fs.readFileSync(path.join(releaseDir, 'pois.json'));

        assert.equal(result.count, 1);
        assert.equal(manifest.pois.file, 'pois.json');
        assert.equal(manifest.pois.size, poiBytes.length);
        assert.equal(manifest.pois.sha256, crypto.createHash('sha256').update(poiBytes).digest('hex'));
        assert.equal(JSON.parse(poiBytes).source.sha256, sourceSha256);
        assert.equal(JSON.parse(poiBytes).source.sourceDateEpoch, 1789603200);
        assert.equal(manifest.pois.sourceDateEpoch, 1789603200);
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});

test('POI package build rejects an extract that differs from the graph release source', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'senda-poi-builder-mismatch-'));
    const root = path.join(workspace, 'routing-graphs');
    const release = 'galicia-r1';
    const releaseDir = path.join(root, 'galicia', release);
    fs.mkdirSync(releaseDir, { recursive: true });
    const inputPath = path.join(workspace, 'source.osm.pbf');
    fs.writeFileSync(inputPath, 'wrong-pbf');
    fs.writeFileSync(path.join(root, 'catalog.json'), JSON.stringify({
        schema: 1,
        regions: { galicia: { release, manifest: `galicia/${release}/manifest.json` } }
    }));
    fs.writeFileSync(path.join(releaseDir, 'manifest.json'), JSON.stringify({
        schema: 1,
        release,
        coverage,
        source: { sha256: 'a'.repeat(64) },
        build: { sourceDateEpoch: 1789603200 }
    }));

    try {
        await assert.rejects(buildFromOsmExtract({
            input: inputPath,
            region: 'galicia',
            'release-dir': releaseDir
        }, { runOsmium() { assert.fail('No debe ejecutar osmium si cambia la fuente.'); } }), /no coincide/);
        assert.equal(fs.existsSync(path.join(releaseDir, 'pois.json')), false);
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
