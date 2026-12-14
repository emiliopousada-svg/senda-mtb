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

test('decodes the six-byte signed resistance range and rejects invalid increments', () => {
    const range = ftms.decodeSupportedResistanceRange(bytes([
        0xCE, 0xFF, // -5.0
        0xFA, 0x00, // 25.0
        0x05, 0x00  // 0.5 increment
    ]));
    assert.deepEqual(range, { min: -5, max: 25, increment: 0.5 });
    assert.throws(() => ftms.decodeSupportedResistanceRange(bytes([
        0x00, 0x00, 0x0A, 0x00, 0x00, 0x00
    ])), /no es válido/);
});

test('encodes request-control and resistance commands in little-endian format', () => {
    const request = ftms.encodeFitnessMachineControlPoint(0x00);
    assert.deepEqual(Array.from(new Uint8Array(request.buffer)), [0x00]);
    const resistance = ftms.encodeSetTargetResistanceLevel(5.5);
    assert.deepEqual(Array.from(new Uint8Array(resistance.buffer)), [0x04, 0x37, 0x00]);
    assert.throws(() => ftms.encodeSetTargetResistanceLevel(5.55), /resolución de 0,1/);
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
    }), /fuera de rango/);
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
    assert.equal(status.targetResistanceLevel, undefined);
    assert.equal(status.targetResistanceLevel, undefined);
    assert.equal(status.opcode, 0x07);
});
