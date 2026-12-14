'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../sensor-protocols.js');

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


test('FTMS decodes indoor bike speed, cadence, distance, resistance and power', () => {
    // Flags: speed, cadence, distance, resistance and instantaneous power.
    const decoded = p.decodeIndoorBikeData(bytes([
        0x74, 0x00,
        0xD2, 0x04,       // 12.34 km/h
        0x5A, 0x00,       // 45 rpm
        0x10, 0x27, 0x00, // 10000 m
        0x32,             // resistance level 50 (UINT8, unitless)
        0xB4, 0x00        // 180 W
    ]));
    assert.equal(decoded.speedKmh, 12.34);
    assert.equal(decoded.cadenceRpm, 45);
    assert.equal(decoded.totalDistanceM, 10000);
    assert.equal(decoded.resistanceLevel, 50);
    assert.equal(decoded.powerWatts, 180);
});

test('FTMS More Data flag omits instantaneous speed and decodes optional fields in order', () => {
    const decoded = p.decodeIndoorBikeData(bytes([
        0x05, 0x02, // More Data + cadence + heart rate
        0x50, 0x00, // 40 rpm
        0x8C        // 140 bpm
    ]));
    assert.equal(Object.hasOwn(decoded, 'speedKmh'), false);
    assert.equal(decoded.cadenceRpm, 40);
    assert.equal(decoded.heartRateBpm, 140);
});

test('FTMS rejects truncated optional fields and trailing bytes', () => {
    assert.throws(() => p.decodeIndoorBikeData(bytes([0x40, 0x00, 0x01])), /incompleta/);
    assert.throws(() => p.decodeIndoorBikeData(bytes([0x00, 0x00, 0x01])), /no interpretados/);
});


test('FTMS decodes target-setting feature flags', () => {
    const decoded = p.decodeFitnessMachineFeature(bytes([0, 0, 0, 0, 0x0C, 0, 0, 0]));
    assert.equal(decoded.resistanceTargetSettingSupported, true);
    assert.equal(decoded.powerTargetSettingSupported, true);
    assert.equal(decoded.heartRateTargetSettingSupported, false);
});

test('FTMS validates supported resistance range and increment', () => {
    const decoded = p.decodeSupportedResistanceRange(bytes([1, 10, 1]));
    assert.deepEqual(decoded, { min: 1, max: 10, increment: 1 });
    assert.throws(() => p.decodeSupportedResistanceRange(bytes([10, 1, 0])), /no es válido/);
    assert.throws(() => p.decodeSupportedResistanceRange(bytes([1, 10])), /incompleta/);
});

test('FTMS decodes control point responses and resistance commands', () => {
    const response = p.decodeFitnessMachineControlPointResponse(bytes([0x80, 0x04, 0x01]));
    assert.equal(response.requestOpcode, 0x04);
    assert.equal(response.resultCode, 0x01);
    const command = p.encodeSetTargetResistanceLevel(12.3);
    assert.deepEqual(Array.from(new Uint8Array(command.buffer)), [0x04, 123]);
    assert.throws(() => p.decodeFitnessMachineControlPointResponse(bytes([0x7f, 0, 1])), /no reconocida/);
});


test('FTMS decodes indoor bike resistance as one unsigned byte', () => {
    const decoded = p.decodeIndoorBikeData(bytes([
        0x20, 0x00, // resistance level present
        0x00, 0x00, // instantaneous speed (More Data = 0)
        0x0C
    ]));
    assert.equal(decoded.resistanceLevel, 12);
});
test('FTMS decodes loss of control permission status', () => {
    const status = p.decodeFitnessMachineStatus(bytes([0xFF]));
    assert.equal(status.controlPermissionLost, true);
    assert.deepEqual(status.parameters, []);
});


test('Cycling Power consumes complete wheel and crank revolution structures', () => {
    const decoded = p.decodeCyclingPower(bytes([
        0x30, 0x00,       // wheel and crank revolution data present
        0xB4, 0x00,       // 180 W
        0x78, 0x56, 0x34, 0x12, // wheel cumulative revolutions
        0x00, 0x08,       // wheel event time
        0x2A, 0x00,       // crank cumulative revolutions
        0x00, 0x04        // crank event time
    ]));
    assert.equal(decoded.powerWatts, 180);
    assert.equal(decoded.cumulativeWheelRevolutions, 0x12345678);
    assert.equal(decoded.lastWheelEventTime, 2048);
    assert.equal(decoded.cumulativeCrankRevolutions, 42);
    assert.equal(decoded.lastCrankEventTime, 1024);
});


test('FTMS detects Indoor Bike Simulation target setting support', () => {
    const decoded = p.decodeFitnessMachineFeature(bytes([0, 0, 0, 0, 0, 0x20, 0, 0]));
    assert.equal(decoded.indoorBikeSimulationSupported, true);
});

test('FTMS encodes indoor bike simulation wind, grade and resistance coefficients', () => {
    const command = p.encodeSetIndoorBikeSimulationParameters({
        windSpeedMps: 0,
        gradePercent: 5.25,
        rollingResistanceCoefficient: 0.004,
        windResistanceCoefficient: 0.51
    });
    assert.deepEqual(
        Array.from(new Uint8Array(command.buffer)),
        [0x11, 0, 0, 13, 2, 40, 51]
    );
    const descent = p.encodeSetIndoorBikeSimulationParameters({ gradePercent: -7.5 });
    assert.deepEqual(
        Array.from(new Uint8Array(descent.buffer)),
        [0x11, 0, 0, 18, 253, 40, 51]
    );
    assert.throws(() => p.encodeSetIndoorBikeSimulationParameters({ gradePercent: 400 }), /fuera del rango/);
    assert.throws(() => p.encodeSetIndoorBikeSimulationParameters({ rollingResistanceCoefficient: -0.1 }), /fuera del rango/);
});


test('FTMS decodes supported inclination range in tenths of a percent', () => {
    const decoded = p.decodeSupportedInclinationRange(bytes([106, 255, 200, 0, 1, 0]));
    assert.deepEqual(decoded, { min: -15, max: 20, increment: 0.1 });
    assert.throws(() => p.decodeSupportedInclinationRange(bytes([0, 0, 0, 0, 0, 0])), /no es válido/);
    assert.throws(() => p.decodeSupportedInclinationRange(bytes([0, 0, 0])), /incompleta/);
});
