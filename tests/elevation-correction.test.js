'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
require('../app/geo-distance.js');
const {
    calculateGain,
    calculateIgnMdt05Correction,
    calculateValhallaCorrection,
    normalizeCorrection,
    projectUtm,
    resampleRoute
} = require('../app/elevation-correction.js');

function makeCoverageResponse(url, { partial = false } = {}) {
    const query = new URL(url).searchParams;
    const xBounds = query.getAll('subset').find(value => value.startsWith('x('))
        .match(/x\(([-.\d]+),([-.\d]+)\)/).slice(1).map(Number);
    const yBounds = query.getAll('subset').find(value => value.startsWith('y('))
        .match(/y\(([-.\d]+),([-.\d]+)\)/).slice(1).map(Number);
    const xll = Math.floor(xBounds[0] / 5) * 5;
    const yll = Math.floor(yBounds[0] / 5) * 5;
    const ncols = Math.ceil((xBounds[1] - xll) / 5) + 1;
    const nrows = Math.ceil((yBounds[1] - yll) / 5) + 1;
    const rows = [];
    for (let row = nrows - 1; row >= 0; row--) {
        const values = [];
        for (let col = 0; col < ncols; col++) {
            values.push(partial ? -9999 : 500 + col * 3);
        }
        rows.push(values.join(' '));
    }
    return {
        ok: true,
        status: 200,
        async text() {
            return `--wcs\nContent-Type: application/asc\n\nncols ${ncols}\nnrows ${nrows}\nxllcorner ${xll}\nyllcorner ${yll}\ncellsize 5\nNODATA_value -9999\n${rows.join('\n')}\n--wcs--`;
        }
    };
}

function madridRoute() {
    return [
        [40.44, -3.7000, 650, 1000, 120, null, 12, 70, 180],
        [40.44, -3.6994, 651, 6000, 122, null, 12, 70, 180]
    ];
}

test('projects coordinates into the IGN mainland and Canary MDT05 grids', () => {
    const mainland = projectUtm(40.44, -3.7, 30);
    const canaries = projectUtm(28.1, -15.42, 28);
    assert.ok(Math.abs(mainland.x - 440000) < 3000);
    assert.ok(Math.abs(mainland.y - 4478000) < 3000);
    assert.ok(Math.abs(canaries.x - 458742.5) < 50);
    assert.ok(Math.abs(canaries.y - 3108351.2) < 50);
});

test('resamples tracks without joining explicit breaks or long GPS gaps', () => {
    const samples = resampleRoute([
        [40.44, -3.7000, 650, 1000],
        [40.44, -3.6998, 650, 5000],
        null,
        [40.44, -3.6990, 650, 9000],
        [40.44, -3.6988, 650, 13000],
        [40.44, -3.6986, 650, 17000, null, 1],
        [40.44, -3.6984, 650, 21000]
    ]);

    assert.ok(samples.length >= 4);
    assert.equal(samples[0].segmentId, 0);
    assert.equal(samples.find(sample => sample.breakBefore && sample.segmentId === 1).segmentId, 1);
    assert.equal(samples.find(sample => sample.breakBefore && sample.segmentId === 2).segmentId, 2);
});

test('keeps duplicate GPS fixes in the same track segment', () => {
    const point = offset => [40.44 + offset / 111000, -3.7, 650, offset * 1000];
    const samples = resampleRoute([
        point(0),
        point(0),
        point(8),
        point(8),
        point(16)
    ]);

    assert.ok(samples.length >= 2);
    assert.equal(new Set(samples.map(sample => sample.segmentId)).size, 1);
});

test('splits long gaps between ISO timestamped track points', () => {
    const start = Date.parse('2026-12-06T12:00:00.000Z');
    const points = [
        [40.44, -3.7000, 650, new Date(start).toISOString()],
        [40.44, -3.6998, 650, new Date(start + 60000).toISOString()],
        [40.44, -3.6996, 650, new Date(start + 65000).toISOString()]
    ];
    const samples = resampleRoute(points);

    assert.ok(samples.length >= 2);
    assert.ok(samples.every(sample => sample.segmentId === 1));
});

test('keeps regular sample spacing on dense GPS tracks and includes the endpoint', () => {
    const points = Array.from({ length: 21 }, (_, index) =>
        [40.44 + index / 111000, -3.7, 650, index * 1000]);
    const samples = resampleRoute(points);

    assert.equal(samples.length, 3);
    assert.equal(samples[0].breakBefore, true);
    assert.ok(MTBGeoDistance.distanceMeters(
        [samples[samples.length - 1].lat, samples[samples.length - 1].lon],
        points[points.length - 1].slice(0, 2)
    ) < 0.1);
});

test('includes every vertex at an exact regular sample interval', () => {
    const points = [
        [40.44, -3.7, 650, 0],
        [40.44, -3.6999, 650, 5000],
        [40.44, -3.6998, 650, 10000]
    ];
    const spacing = MTBGeoDistance.distanceMeters(points[0].slice(0, 2), points[1].slice(0, 2));
    const samples = resampleRoute(points, spacing);

    assert.equal(samples.length, 3);
    assert.ok(Math.abs(samples[1].lon - points[1][1]) < 1e-10);
});

test('calculates MDT05 correction only when all sampled cells have elevation data', async () => {
    const points = madridRoute();
    const originalPoints = structuredClone(points);
    let requestCount = 0;
    const correction = await calculateIgnMdt05Correction(points, {
        fetchImpl: async url => {
            requestCount++;
            assert.match(url, /coverageId=Elevacion25830_5/);
            return makeCoverageResponse(url);
        }
    });

    assert.ok(requestCount > 0);
    assert.equal(correction.status, 'complete');
    assert.equal(correction.source, 'IGN MDT05');
    assert.ok(correction.sampleCount >= 2);
    assert.ok(correction.ascentM > 0);
    assert.equal(correction.descentM, 0);
    assert.deepEqual(points, originalPoints);
    assert.deepEqual(normalizeCorrection(correction), correction);
});

test('rejects a partial MDT05 raster instead of storing a partial correction', async () => {
    const correction = await calculateIgnMdt05Correction(madridRoute(), {
        fetchImpl: async url => makeCoverageResponse(url, { partial: true })
    });
    assert.equal(correction, null);
});

test('does not request DEM data for a route outside the supported IGN coverage', async () => {
    let requests = 0;
    const correction = await calculateIgnMdt05Correction([
        [51.5, -0.1, 10, 1000],
        [51.5, -0.099, 10, 5000]
    ], {
        fetchImpl: async () => {
            requests++;
            return { ok: true, status: 200, text: async () => '' };
        }
    });
    assert.equal(correction, null);
    assert.equal(requests, 0);
});

test('elevation gain smoothing resets at each track segment', () => {
    const result = calculateGain([
        { breakBefore: true, elevationM: 0 },
        { elevationM: 5 },
        { elevationM: 10 },
        { breakBefore: true, elevationM: 0 },
        { elevationM: 5 },
        { elevationM: 10 }
    ]);
    assert.equal(result.ascentM, 10);
    assert.equal(result.descentM, 0);
});

test('preserves ascent and descent for two-point track segments', () => {
    const climb = calculateGain([
        { breakBefore: true, elevationM: 500 },
        { elevationM: 510 }
    ]);
    const descent = calculateGain([
        { breakBefore: true, elevationM: 510 },
        { elevationM: 500 }
    ]);
    const flat = calculateGain([
        { breakBefore: true, elevationM: 500 },
        { elevationM: 500 }
    ]);

    assert.deepEqual(climb, { ascentM: 10, descentM: 0 });
    assert.deepEqual(descent, { ascentM: 0, descentM: 10 });
    assert.deepEqual(flat, { ascentM: 0, descentM: 0 });
    const serverGain = require('../pb_hooks/community_routes_utils.js').communityRouteElevationGain([
        [[42, -8, 500], [42.01, -8.01, 510]]
    ]);
    assert.equal(serverGain, climb.ascentM);
});

test('accumulates sustained small elevation changes in both directions', () => {
    const ascent = calculateGain(Array.from({ length: 11 }, (_, index) => ({
        breakBefore: index === 0,
        elevationM: index
    })));
    const descent = calculateGain(Array.from({ length: 11 }, (_, index) => ({
        breakBefore: index === 0,
        elevationM: 10 - index
    })));

    assert.equal(ascent.ascentM, 6);
    assert.equal(ascent.descentM, 0);
    assert.equal(descent.ascentM, 0);
    assert.equal(descent.descentM, 6);
});

test('normalizes only complete, bounded correction metadata', () => {
    const valid = {
        version: 1,
        source: 'IGN MDT05',
        status: 'complete',
        sampleSpacingMeters: 10,
        sampleCount: 20,
        computedAt: '2026-12-06T12:00:00.000Z',
        ascentM: 125.4,
        descentM: 98.6
    };
    assert.deepEqual(normalizeCorrection(valid), { ...valid, ascentM: 125, descentM: 99 });
    assert.equal(normalizeCorrection({ ...valid, status: 'partial' }), null);
    assert.equal(normalizeCorrection({ ...valid, sampleCount: 20001 }), null);
});


test('calculates elevation correction through the PocketBase Valhalla proxy', async () => {
    const points = [
        [42.8782, -8.5448, 200, 1000],
        [42.8782, -8.5440, 200, 6000]
    ];
    let requests = 0;
    const correction = await require('../app/elevation-correction.js').calculateValhallaCorrection(points, {
        apiImpl: async (path, method, body) => {
            requests++;
            assert.equal(path, '/api/mtb/elevation/height');
            assert.equal(method, 'POST');
            assert.ok(body.shape.length >= 2);
            return { height: body.shape.map((_, index) => 200 + index * 5) };
        }
    });

    assert.equal(requests, 1);
    assert.equal(correction.source, 'Valhalla DEM');
    assert.equal(correction.status, 'complete');
    assert.ok(correction.ascentM > 0);
    assert.deepEqual(normalizeCorrection(correction), correction);
});

test('balances Valhalla chunks to avoid a single-coordinate final request', async () => {
    const longitudeStep = 500 / 6371000 * 180 / Math.PI;
    const points = Array.from({ length: 31 }, (_, index) =>
        [0, longitudeStep * index, 0, index * 5000]);
    const samples = resampleRoute(points);
    const chunks = [];

    assert.equal(samples.length, 1501);
    const correction = await calculateValhallaCorrection(points, {
        apiImpl: async (_path, _method, body) => {
            chunks.push(body.shape);
            return { height: body.shape.map(() => 300) };
        }
    });

    assert.deepEqual(chunks.map(chunk => chunk.length), [1499, 2]);
    assert.ok(chunks.every(chunk => chunk.length >= 2 && chunk.length <= 1500));
    assert.deepEqual(chunks.flat(), samples.map(sample => ({ lat: sample.lat, lon: sample.lon })));
    assert.equal(correction.sampleCount, 1501);
});

test('falls back to the IGN MDT05 correction when Valhalla cannot provide heights', async () => {
    const correction = await require('../app/elevation-correction.js').calculatePreferredCorrection(madridRoute(), {
        apiImpl: async () => { throw new Error('Valhalla unavailable'); },
        fetchImpl: async url => makeCoverageResponse(url)
    });

    assert.equal(correction.source, 'IGN MDT05');
    assert.equal(correction.status, 'complete');
});

test('normalizes legacy Valhalla MDT05 metadata without retaining an unverified resolution claim', () => {
    const legacy = {
        version: 1,
        source: 'Valhalla MDT05',
        status: 'complete',
        sampleSpacingMeters: 10,
        sampleCount: 20,
        computedAt: '2026-12-06T12:00:00.000Z',
        ascentM: 125,
        descentM: 99
    };
    assert.equal(normalizeCorrection(legacy).source, 'Valhalla DEM');
});

test('corrected elevation ascent uses the same median-five and three-metre rule as community routes', () => {
    const altitudes = [100, 101, 103, 104, 102, 105, 107, 106, 100, 98, 97, 101, 105];
    const clientGain = calculateGain(altitudes.map(elevationM => ({ elevationM })));
    const serverGain = require('../pb_hooks/community_routes_utils.js').communityRouteElevationGain([
        altitudes.map((altitude, index) => [42 + index * 0.001, -8, altitude])
    ]);

    assert.equal(clientGain.ascentM, serverGain);
});

test('missing elevation samples reset the smoothing window instead of becoming zero metres', () => {
    const samples = [
        { elevationM: null },
        { elevationM: 1000 },
        { elevationM: 1004 }
    ];
    const clientGain = calculateGain(samples);
    const serverGain = require('../pb_hooks/community_routes_utils.js').communityRouteElevationGain([
        [[42, -8, null], [42.01, -8.01, 1000], [42.02, -8.02, 1004]]
    ]);

    assert.equal(clientGain.ascentM, serverGain);
    assert.equal(clientGain.ascentM, 0);
});
