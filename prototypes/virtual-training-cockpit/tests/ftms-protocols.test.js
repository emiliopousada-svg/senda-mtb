'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ftms = require('../sensor-protocols.js');

function bytes(values) {
    return Uint8Array.from(values).buffer;
}

test('decodes the two FTMS feature bitfields independently', () => {
    const features = ftms.decodeFitnessMachineFeature(bytes([
        0x82, 0x40, 0x00, 0x00, // cadence, resistance level and power measurement
        0x04, 0x20, 0x00, 0x00  // resistance target and indoor bike simulation
    ]));
    assert.equal(features.cadenceSupported, true);
    assert.equal(features.resistanceLevelSupported, true);
    assert.equal(features.powerMeasurementSupported, true);
    assert.equal(features.resistanceTargetSettingSupported, true);
    assert.equal(features.indoorBikeSimulationSupported, true);
    assert.equal(features.powerTargetSettingSupported, false);
});

test('rejects invalid FTMS feature lengths', () => {
    assert.throws(() => ftms.decodeFitnessMachineFeature(bytes([0, 0, 0, 0])), /incompleta/);
    assert.throws(() => ftms.decodeFitnessMachineFeature(bytes([0, 0, 0, 0, 0, 0, 0, 0, 0])), /exactamente 8/);
});

test('decodes the three-byte UINT8 resistance range and rejects invalid increments', () => {
    const range = ftms.decodeSupportedResistanceRange(bytes([1, 10, 1]));
    assert.deepEqual(range, { min: 1, max: 10, increment: 1 });
    assert.throws(() => ftms.decodeSupportedResistanceRange(bytes([10, 1, 1])), /no es válido/);
    assert.throws(() => ftms.decodeSupportedResistanceRange(bytes([1, 10, 0])), /no es válido/);
});

test('decodes the six-byte signed inclination range at 0.1 percent resolution', () => {
    const range = ftms.decodeSupportedInclinationRange(bytes([0x9C, 0xFF, 0xC8, 0x00, 1, 0]));
    assert.deepEqual(range, { min: -10, max: 20, increment: 0.1 });
    assert.throws(() => ftms.decodeSupportedInclinationRange(bytes([0, 0, 0])), /incompleta/);
});

test('decodes Indoor Bike Data resistance as a one-byte field before power', () => {
    const decoded = ftms.decodeIndoorBikeData(bytes([0x60, 0x00, 0xD2, 0x04, 9, 0xB4, 0x00]));
    assert.equal(decoded.speedKmh, 12.34);
    assert.equal(decoded.resistanceLevel, 9);
    assert.equal(decoded.powerWatts, 180);
});

test('encodes request-control and resistance commands in little-endian format', () => {
    const request = ftms.encodeFitnessMachineControlPoint(0x00);
    assert.deepEqual(Array.from(new Uint8Array(request.buffer)), [0x00]);
    const resistance = ftms.encodeSetTargetResistanceLevel(5.5);
    assert.deepEqual(Array.from(new Uint8Array(resistance.buffer)), [0x04, 0x37, 0x00]);
    assert.throws(() => ftms.encodeSetTargetResistanceLevel(5.55), /pasos de 0,1/);
    assert.deepEqual(
        Array.from(new Uint8Array(ftms.encodeSetTargetResistanceLevel(-1.5).buffer)),
        [0x04, 0xF1, 0xFF]
    );
    assert.deepEqual(
        Array.from(new Uint8Array(ftms.encodeSetTargetResistanceLevel(5.5, 'uint8').buffer)),
        [0x04, 0x37]
    );
    assert.throws(() => ftms.encodeSetTargetResistanceLevel(30, 'uint8'), /UINT8/);
});

test('encodes the six simulation parameters with standard resolution', () => {
    const value = ftms.encodeSetIndoorBikeSimulationParameters({
        windSpeedMps: 1.2,
        gradePercent: -3.25,
        crr: 0.004,
        cw: 0.51
    });
    assert.deepEqual(Array.from(new Uint8Array(value.buffer)), [
        0x11, 0xB0, 0x04, 0xBB, 0xFE, 0x28, 0x33
    ]);
    assert.throws(() => ftms.encodeSetIndoorBikeSimulationParameters({
        windSpeedMps: 0, gradePercent: 0, crr: 0.03, cw: 0.51
    }), /fuera del rango/);
});

test('decodes control point responses and rejects non-response packets', () => {
    assert.deepEqual(
        ftms.decodeFitnessMachineControlPointResponse(bytes([0x80, 0x04, 0x01])),
        { responseCode: 0x80, requestOpcode: 0x04, resultCode: 0x01, responseParameters: [] }
    );
    assert.throws(() => ftms.decodeFitnessMachineControlPointResponse(bytes([0x04, 0x04, 0x01])), /0x80/);
});

test('decodes permission lost and relevant fitness machine status events', () => {
    const lost = ftms.decodeFitnessMachineStatus(bytes([0xFF]));
    assert.equal(lost.controlPermissionLost, true);
    const status = ftms.decodeFitnessMachineStatus(bytes([0x07, 0x2D, 0x00]));
    assert.equal(status.targetResistanceLevel, 4.5);
    assert.equal(status.opcode, 0x07);
});
