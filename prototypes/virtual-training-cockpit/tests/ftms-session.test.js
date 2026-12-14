'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { IndoorTrainerSession } = require('../ftms-session.js');

function adapter(overrides = {}) {
    const events = {};
    return {
        events,
        async init() { events.init = (events.init || 0) + 1; },
        async pickFitnessMachine() {
            events.pick = (events.pick || 0) + 1;
            return { deviceId: 'indoor-1', name: 'Trainer' };
        },
        async connectFitnessMachine(_device, onData, onDisconnect, options) {
            events.onData = onData;
            events.onDisconnect = onDisconnect;
            events.options = options;
            return {
                deviceId: 'indoor-1',
                deviceName: 'Trainer',
                controlAvailable: true,
                resistanceRange: { min: 1, max: 10, increment: 1 }
            };
        },
        async requestFitnessMachineControl() { events.control = true; },
        async setFitnessMachineResistance(_id, level) {
            events.resistance = level;
            return { applied: true, level };
        },
        async disconnectFitnessMachine() { events.disconnect = (events.disconnect || 0) + 1; },
        ...overrides
    };
}

test('prepares BLE once, connects after user selection and publishes real telemetry', async () => {
    const ble = adapter();
    const changes = [];
    const session = new IndoorTrainerSession(ble, state => changes.push(state));
    await Promise.all([session.prepare(), session.prepare()]);
    assert.equal(ble.events.init, 1);

    const connected = await session.connect();
    assert.equal(connected.status, 'connected');
    assert.equal(ble.events.pick, 1);

    ble.events.onData({
        speedKmh: 28.5,
        cadenceRpm: 87,
        powerWatts: 205,
        source: 'measured',
        deviceName: 'Trainer'
    });
    const latest = session.snapshot();
    assert.equal(latest.metrics.speedKmh, 28.5);
    assert.equal(latest.metrics.cadenceRpm, 87);
    assert.equal(latest.metrics.powerWatts, 205);
    assert.equal(latest.metricSources.powerWatts, 'measured');
    assert.ok(changes.length >= 3);
});

test('refuses resistance changes until the trainer has granted control', async () => {
    const ble = adapter();
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();
    await assert.rejects(session.setResistance(4), /Solicita primero/);
    await session.requestControl();
    const result = await session.setResistance(4);
    assert.equal(result.applied, true);
    assert.equal(ble.events.resistance, 4);
});

test('control permission loss immediately disables further changes', async () => {
    const ble = adapter();
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();
    await session.requestControl();
    ble.events.options.onControlPermissionLost();
    assert.equal(session.snapshot().controlGranted, false);
    await assert.rejects(session.setResistance(5), /Solicita primero/);
});

test('disconnect clears indoor data and closes only the FTMS adapter session', async () => {
    const ble = adapter();
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();
    ble.events.onData({ powerWatts: 220, source: 'measured' });
    await session.disconnect();
    assert.equal(ble.events.disconnect, 1);
    assert.equal(session.snapshot().status, 'idle');
    assert.equal(session.snapshot().metrics.powerWatts, null);
});

test('ignores telemetry callbacks from an old device generation', async () => {
    const ble = adapter();
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();
    const staleCallback = ble.events.onData;
    await session.disconnect();
    staleCallback({ powerWatts: 999, source: 'measured' });
    assert.equal(session.snapshot().metrics.powerWatts, null);
});

test('allows telemetry from trainers that do not support resistance control', async () => {
    const ble = adapter({
        async connectFitnessMachine() {
            return {
                deviceId: 'indoor-1',
                deviceName: 'Read-only trainer',
                controlAvailable: false,
                controlReason: 'Control Point no disponible.'
            };
        }
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    const state = await session.connect();
    assert.equal(state.status, 'connected');
    assert.equal(state.controlAvailable, false);
    assert.match(state.controlReason, /Control Point/);
});
