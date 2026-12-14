'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateRoute } = require('../virtual-route-store.js');
const { parseGpx } = require('../virtual-route-engine.js');

test('validates and normalizes route metadata before local storage', () => {
    const route = parseGpx(`<gpx><trk><trkseg>
      <trkpt lat="42" lon="-8"><ele>10</ele></trkpt>
      <trkpt lat="42.0001" lon="-8"><ele>12</ele></trkpt>
    </trkseg></trk></gpx>`);
    const normalized = validateRoute(route);
    assert.equal(normalized.id, route.id);
    assert.equal(normalized.source, 'gpx');
    assert.equal(normalized.points.length, 2);
    assert.equal(normalized.totalAscentM, 2);
});

test('rejects invalid virtual route records', () => {
    assert.throws(() => validateRoute({ source: 'outdoor-route' }), /GPX válidos/);
    assert.throws(() => validateRoute({
        id: 'bad',
        name: 'Incorrect',
        source: 'gpx',
        points: [{ lat: 0, lon: 0 }, { lat: 0, lon: 0 }],
        totalDistanceM: 0
    }), /distancia/);
});
