'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const store = require('../prototypes/virtual-training-cockpit/indoor-training-store.js');

function validSession(overrides = {}) {
    return {
        type: 'indoor',
        startedAt: '2026-12-14T17:00:00.000Z',
        endedAt: '2026-12-14T17:45:00.000Z',
        durationSec: 2700,
        distanceKm: 18.4,
        ascentM: 260,
        descentM: 210,
        routeName: 'Serra do Courel',
        metrics: {
            speedKmh: { average: 24.5, maximum: 42, source: 'measured' },
            cadenceRpm: { average: 82, maximum: 104, source: 'measured' },
            heartRateBpm: { average: 143, maximum: 168, source: 'measured' },
            powerWatts: { average: 190, maximum: 430, source: 'measured' }
        },
        ...overrides
    };
}

test('normalizes sensor metadata without requiring a manufacturer', () => {
    const devices = store.normalizeSensorDevices([
        {
            name: 'Cadence sensor',
            transport: 'bluetooth-le',
            profiles: ['cycling-speed-cadence'],
            services: ['00001816-0000-1000-8000-00805f9b34fb'],
            capabilities: ['cadenceRpm', 'speedKmh']
        },
        {
            name: 'Indoor trainer',
            manufacturer: 'Any brand',
            model: 'Smart trainer',
            transport: 'bluetooth-le',
            profiles: ['fitness-machine-service', 'cycling-power'],
            capabilities: ['powerWatts', 'speedKmh', 'cadenceRpm']
        }
    ]);
    assert.equal(devices.length, 2);
    assert.equal(devices[0].manufacturer, null);
    assert.deepEqual(devices[0].capabilities, ['cadenceRpm', 'speedKmh']);
    assert.ok(devices[1].profiles.includes('fitness-machine-service'));
});

test('accepts a session with a mixture of generic sensor manufacturers', () => {
    const session = store.validateSession(validSession({
        sensorDevices: [
            { name: 'Heart rate strap', manufacturer: 'Brand A', profiles: ['heart-rate'] },
            { name: 'Speed/cadence sensor', manufacturer: 'Brand B', profiles: ['cycling-speed-cadence'] },
            { name: 'Smart trainer', manufacturer: 'Brand C', profiles: ['fitness-machine-service'] }
        ]
    }));
    assert.equal(session.type, 'indoor');
    assert.equal(session.distanceSource, 'virtual');
    assert.equal(session.elevationSource, 'virtual-route');
    assert.equal(session.sensorDevices.length, 3);
    assert.equal(session.sensorDevices[2].manufacturer, 'Brand C');
});

test('does not accept GPS coordinates or route points in an indoor session', () => {
    assert.throws(() => store.validateSession(validSession({ points: [] })), /no admite datos GPS/);
    assert.throws(() => store.validateSession(validSession({ latitude: 42.5 })), /no admite datos GPS/);
    assert.throws(() => store.validateSession(validSession({ gpsPoints: [] })), /no admite datos GPS/);
});

test('keeps unavailable metrics null and rejects invented values marked unavailable', () => {
    const session = store.validateSession(validSession({
        metrics: {
            speedKmh: { average: 24, maximum: 40, source: 'measured' },
            cadenceRpm: { average: null, maximum: null, source: 'unavailable' },
            heartRateBpm: { average: null, maximum: null, source: 'unavailable' },
            powerWatts: { average: 180, maximum: 300, source: 'estimated' }
        }
    }));
    assert.equal(session.metrics.cadenceRpm.average, null);
    assert.equal(session.metrics.powerWatts.source, 'estimated');
    assert.throws(() => store.validateSession(validSession({
        metrics: {
            speedKmh: { average: 24, maximum: 40, source: 'unavailable' }
        }
    })), /no puede tener valores/);
});

test('validates ordered, bounded telemetry samples', () => {
    const samples = store.validateSamples('session-1', [
        { elapsedSec: 0, speedKmh: 0, cadenceRpm: 0, heartRateBpm: 90, powerWatts: 0 },
        { elapsedSec: 1, speedKmh: 22.4, cadenceRpm: 84, heartRateBpm: 92, powerWatts: 180 }
    ]);
    assert.equal(samples[1].sessionId, 'session-1');
    assert.equal(samples[1].cadenceRpm, 84);
    assert.throws(() => store.validateSamples('session-1', [
        { elapsedSec: 1 }, { elapsedSec: 1 }
    ]), /ordenadas/);
    assert.throws(() => store.validateSamples('session-1', [
        { elapsedSec: 0, powerWatts: 4000 }
    ]), /fuera de rango/);
});


test('preserves unavailable distance and elevation provenance for free indoor rides', () => {
    const session = store.validateSession(validSession({
        distanceKm: 0,
        distanceSource: 'unavailable',
        ascentM: 0,
        descentM: 0,
        elevationSource: 'unavailable',
        metrics: {
            speedKmh: { average: null, maximum: null, source: 'unavailable' },
            cadenceRpm: { average: 80, maximum: 95, source: 'measured' },
            heartRateBpm: { average: null, maximum: null, source: 'unavailable' },
            powerWatts: { average: 190, maximum: 250, source: 'measured' }
        }
    }));
    assert.equal(session.distanceSource, 'unavailable');
    assert.equal(session.elevationSource, 'unavailable');
    assert.equal(session.distanceKm, 0);
});
