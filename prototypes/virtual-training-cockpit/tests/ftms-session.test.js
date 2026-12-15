'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { IndoorTrainerSession } = require('../ftms-session.js');

function adapter(overrides = {}) {
    const events = {};
    return {
        events,
        async init() { events.init = (events.init || 0) + 1; },
        async isEnabled() { return events.bluetoothEnabled !== false; },
        async requestEnable() { events.requestEnable = (events.requestEnable || 0) + 1; events.bluetoothEnabled = true; },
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
                simulationAvailable: true,
                inclinationRange: { min: -15, max: 20, increment: 0.1 },
                resistanceRange: { min: 1, max: 10, increment: 1 }
            };
        },
        async requestFitnessMachineControl() { events.control = true; },
        async setFitnessMachineResistance(_id, level) {
            events.resistance = level;
            return { applied: true, level };
        },
        async setFitnessMachineSimulation(_id, parameters) {
            events.simulation = parameters;
            return { applied: true, gradePercent: parameters.gradePercent };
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

test('waits for an in-flight control command before disconnecting the trainer', async () => {
    let finishCommand;
    let disconnectCalled = false;
    const ble = adapter({
        setFitnessMachineResistance() {
            return new Promise(resolve => { finishCommand = resolve; });
        },
        async disconnectFitnessMachine() {
            disconnectCalled = true;
        }
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();
    await session.requestControl();

    const command = session.setResistance(5);
    const disconnect = session.disconnect();
    await Promise.resolve();
    assert.equal(disconnectCalled, false);

    finishCommand({ applied: true, level: 5 });
    await Promise.all([command, disconnect]);
    assert.equal(disconnectCalled, true);
    assert.equal(session.snapshot().status, 'idle');
});

test('cancels a pending connection before opening another trainer after Back', async () => {
    let resolvePicker;
    let connectCalls = 0;
    const ble = adapter({
        pickFitnessMachine() {
            return new Promise(resolve => { resolvePicker = resolve; });
        },
        async connectFitnessMachine() {
            connectCalls += 1;
            return {};
        }
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    const connecting = session.connect();
    while (!resolvePicker) await new Promise(resolve => setImmediate(resolve));
    const disconnecting = session.disconnect();
    resolvePicker({ deviceId: 'indoor-1', name: 'Trainer' });
    await Promise.all([connecting, disconnecting]);

    assert.equal(connectCalls, 0);
    assert.equal(session.snapshot().status, 'idle');
});

test('retains a failed disconnect for retry instead of losing the device handle', async () => {
    let disconnectAttempts = 0;
    const ble = adapter({
        async disconnectFitnessMachine() {
            disconnectAttempts += 1;
            if (disconnectAttempts === 1) throw new Error('BLE temporalmente ocupado');
        }
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();

    await assert.rejects(session.disconnect(), /temporalmente ocupado/);
    assert.equal(session.snapshot().disconnectPending, true);
    await assert.rejects(session.connect(), /desconexión.*pendiente/);
    await session.disconnect();

    assert.equal(disconnectAttempts, 2);
    assert.equal(session.snapshot().disconnectPending, false);
    assert.equal(session.snapshot().status, 'idle');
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


test('keeps estimated data provenance and rejects out-of-range sensor values', async () => {
    const ble = adapter();
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();
    ble.events.onData({
        speedKmh: 130,
        powerWatts: 180,
        source: 'estimated'
    });
    const latest = session.snapshot();
    assert.equal(latest.metrics.speedKmh, null);
    assert.equal(latest.metrics.powerWatts, 180);
    assert.equal(latest.metricSources.powerWatts, 'estimated');
});

test('does not restore connected state if the trainer disconnects during discovery', async () => {
    const events = {};
    let resolveConnection;
    let disconnects = 0;
    const ble = adapter({
        async connectFitnessMachine(_device, _onData, onDisconnect) {
            events.onDisconnect = onDisconnect;
            return new Promise(resolve => { resolveConnection = resolve; });
        },
        async disconnectFitnessMachine() { disconnects++; }
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    const pending = session.connect();
    while (!resolveConnection) await new Promise(resolve => setImmediate(resolve));
    events.onDisconnect();
    resolveConnection({
        deviceId: 'indoor-1',
        deviceName: 'Trainer',
        controlAvailable: false,
        controlReason: 'Disconnected'
    });
    await pending;
    assert.equal(session.snapshot().status, 'disconnected');
    assert.equal(disconnects, 1);
});


test('waits for BLE preparation before opening the device selector', async () => {
    let finishInit;
    let initialized = false;
    const ble = adapter({
        async init() {
            await new Promise(resolve => { finishInit = resolve; });
            initialized = true;
        },
        async pickFitnessMachine() {
            assert.equal(initialized, true);
            return { deviceId: 'indoor-1', name: 'Trainer' };
        }
    });
    const session = new IndoorTrainerSession(ble);
    const preparing = session.prepare();
    const connecting = session.connect();
    while (!finishInit) await new Promise(resolve => setImmediate(resolve));
    finishInit();
    await preparing;
    const state = await connecting;
    assert.equal(state.status, 'connected');
});


test('applies virtual grade only after the trainer grants FTMS control', async () => {
    const ble = adapter({
        async connectFitnessMachine(_device, _onData, _onDisconnect) {
            return {
                deviceId: 'indoor-1',
                deviceName: 'Simulation trainer',
                controlAvailable: false,
                simulationAvailable: true,
                inclinationRange: { min: -15, max: 20, increment: 0.1 },
                controlReason: 'El rodillo admite simulación de pendiente FTMS.'
            };
        }
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    const connected = await session.connect();
    assert.equal(connected.simulationAvailable, true);
    assert.equal(connected.controlAvailable, false);
    await assert.rejects(session.setSimulationGrade(6), /Solicita primero/);
    await session.requestControl();
    const result = await session.setSimulationGrade(6.25, { windSpeedMps: 1 });
    assert.equal(result.applied, true);
    assert.deepEqual(ble.events.simulation, {
        gradePercent: 6.25,
        windSpeedMps: 1
    });
});

test('does not request FTMS control when neither resistance nor simulation is supported', async () => {
    const ble = adapter({
        async connectFitnessMachine() {
            return {
                deviceId: 'indoor-1',
                deviceName: 'Read-only trainer',
                controlAvailable: false,
                simulationAvailable: false,
                controlReason: 'El rodillo no anuncia control.'
            };
        }
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await session.connect();
    await assert.rejects(session.requestControl(), /no anuncia control/);
});


test('reports Bluetooth radio disabled and requests Android activation only after user action', async () => {
    const ble = adapter({
        async isEnabled() { return ble.events.bluetoothEnabled === true; },
        async requestEnable() {
            ble.events.requestEnable = (ble.events.requestEnable || 0) + 1;
            ble.events.bluetoothEnabled = true;
        }
    });
    ble.events.bluetoothEnabled = false;
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    assert.equal(session.snapshot().bluetoothEnabled, false);
    await assert.rejects(session.connect(), /Bluetooth está apagado/);
    assert.equal(ble.events.pick, undefined);

    await session.enableBluetooth();
    assert.equal(ble.events.requestEnable, 1);
    assert.equal(session.snapshot().bluetoothEnabled, true);
    const connected = await session.connect();
    assert.equal(connected.status, 'connected');
    assert.equal(ble.events.pick, 1);
});

test('keeps Bluetooth-off state when Android does not enable the radio', async () => {
    const ble = adapter({
        async isEnabled() { return false; },
        async requestEnable() {}
    });
    const session = new IndoorTrainerSession(ble);
    await session.prepare();
    await assert.rejects(session.enableBluetooth(), /continúa apagado/);
    assert.equal(session.snapshot().bluetoothEnabled, false);
    assert.equal(session.snapshot().bluetoothBusy, false);
});
