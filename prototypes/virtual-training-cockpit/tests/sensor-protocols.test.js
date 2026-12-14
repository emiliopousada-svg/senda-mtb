'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');

function bytes(values) { return Uint8Array.from(values).buffer; }

test('Heart Rate supports 8-bit, 16-bit, energy and RR intervals', () => {
    assert.equal(p.decodeHeartRate(bytes([0, 145])).heartRateBpm, 145);
    const decoded = p.decodeHeartRate(bytes([0x19, 0x2c, 0x01, 0x34, 0x12, 0x00, 0x04]));
    assert.equal(decoded.heartRateBpm, 300);
    assert.equal(decoded.energyExpendedKj, 0x1234);
    assert.deepEqual(decoded.rrIntervalsSec, [1]);
});

test('CSC derives crank cadence from successive event counters', () => {
    const first = p.decodeCyclingSpeedCadence(bytes([2, 10, 0, 0, 0]), {});
    assert.equal(first.crankRevolutions, 10);
    const next = p.decodeCyclingSpeedCadence(bytes([2, 11, 0, 0, 16]), first);
    assert.equal(next.cadenceRpm, 15);
});

test('CSC handles 16-bit crank revolution rollover', () => {
    const prev = { crankRevolutions: 65535, crankEventTime: 65000 };
    const next = p.decodeCyclingSpeedCadence(bytes([2, 0, 0, 0, 4]), prev);
    assert.ok(next.cadenceRpm > 0);
});

test('Cycling Power decodes signed instantaneous watts', () => {
    assert.equal(p.decodeCyclingPower(bytes([0, 0, 0xB4, 0])).powerWatts, 180);
    assert.equal(p.decodeCyclingPower(bytes([0, 0, 0xFF, 0xFF])).powerWatts, -1);
});

test('service discovery maps standard capabilities without manufacturer checks', () => {
    assert.deepEqual(p.capabilitiesFromServices([
        p.UUIDS.HEART_RATE, p.UUIDS.CYCLING_POWER, p.UUIDS.FITNESS_MACHINE
    ]), ['heartRateBpm', 'powerWatts', 'indoorBikeData']);
});

test('rejects truncated or malformed BLE frames', () => {
    assert.throws(() => p.decodeHeartRate(bytes([0])), /incompleta/);
    assert.throws(() => p.decodeCyclingSpeedCadence(bytes([2, 1])), /incompleta/);
    assert.throws(() => p.decodeCyclingPower(bytes([0, 0, 1])), /incompleta/);
});
