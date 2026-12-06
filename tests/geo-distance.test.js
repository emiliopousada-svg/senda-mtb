'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const clientGeoDistance = require('../app/geo-distance.js');
const serverGeoDistance = require('../pb_hooks/geo_distance_utils.js');

test('client and PocketBase distance helpers agree on valid and invalid coordinates', () => {
    const from = [42.4, -8.6];
    const to = [42.401, -8.601];
    const clientDistance = clientGeoDistance.distanceMeters(from, to);

    assert.ok(clientDistance > 130 && clientDistance < 150);
    assert.equal(serverGeoDistance.distanceMeters(from, to), clientDistance);
    assert.ok(Number.isNaN(clientGeoDistance.distanceMeters([91, 0], [0, 0])));
    assert.ok(Number.isNaN(serverGeoDistance.distanceMeters([0, 181], [0, 0])));
});
