'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const parsersPromise = import('../src/ble-parsers.mjs');

const view = bytes => new DataView(Uint8Array.from(bytes).buffer);

test('heart-rate parser accepts 8-bit and 16-bit values with valid contact flags', async () => {
    const { parseHr } = await parsersPromise;
    assert.equal(parseHr(view([0x00, 72])), 72);
    assert.equal(parseHr(view([0x03, 0x2c, 0x01])), 300);
    assert.equal(parseHr(view([0x06, 88])), 88);
});

test('heart-rate parser rejects truncated, zero, and unconfirmed-contact values', async () => {
    const { parseHr } = await parsersPromise;
    assert.equal(parseHr(null), null);
    assert.equal(parseHr(view([])), null);
    assert.equal(parseHr(view([0x01, 0x2c])), null);
    assert.equal(parseHr(view([0x00, 0])), null);
    assert.equal(parseHr(view([0x04, 90])), null);
});

test('CSC parser reads wheel and crank fields and rejects incomplete payloads safely', async () => {
    const { parseCsc } = await parsersPromise;
    assert.deepEqual(parseCsc(view([0x00])), {});
    assert.deepEqual(parseCsc(view([0x01, 0x78, 0x56, 0x34, 0x12, 0xcd, 0xab])), {
        wheelRevolutions: 0x12345678,
        wheelEventTime: 0xabcd
    });
    assert.deepEqual(parseCsc(view([0x02, 0x34, 0x12, 0x78, 0x56])), {
        crankRevolutions: 0x1234,
        crankEventTime: 0x5678
    });
    assert.deepEqual(parseCsc(view([0x03, 0x01])), {});
});

test('cycling-power parser reads signed instantaneous power and rejects truncated payloads', async () => {
    const { parsePower } = await parsersPromise;
    assert.equal(parsePower(view([0x00, 0x00, 0xfa, 0x00])), 250);
    assert.equal(parsePower(view([0x00, 0x00, 0x9c, 0xff])), -100);
    assert.equal(parsePower(view([0x00, 0x00, 0xfa])), null);
});
