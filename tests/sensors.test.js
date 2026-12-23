'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'sensors.js'), 'utf8');
const parserSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'ble-parsers.mjs'), 'utf8')
    .replace(/^export /gm, '');

function element(id) {
    return {
        id, checked: false, disabled: false, hidden: false, textContent: '', value: '2100', style: {},
        children: [], listeners: {}, dataset: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        replaceChildren() { this.children = []; },
        append(...items) { this.children.push(...items); },
        setAttribute() {},
        closest() { return null; }
    };
}

function sensorsContext({ storage = {}, available = true } = {}) {
    const values = new Map(Object.entries(storage));
    const elements = new Map();
    const timers = [];
    const toasts = [];
    const connects = [];
    const stateUpdates = [];
    const connectTimeouts = [];
    const disconnects = [];
    let disconnectHandlers = {};
    const ble = {
        init: async () => {},
        isEnabled: async () => true,
        pick: async () => { throw new Error('cancelled'); },
        async connect(id, onValue, onDisconnect, options) {
            connects.push(['hr', id]);
            connectTimeouts.push(options && options.timeout);
            if (!available) throw new Error('timeout');
            disconnectHandlers.hr = onDisconnect;
            return { id };
        },
        async connectCsc(id, onValue, onDisconnect) { connects.push(['csc', id]); disconnectHandlers.csc = onDisconnect; return { id }; },
        async connectPower(id, onValue, onDisconnect) { connects.push(['power', id]); return { id }; },
        async disconnectCharacteristic(id, service, characteristic, subscription) {
            disconnects.push([id, service, characteristic, subscription]);
        }
    };
    const document = {
        hidden: false,
        listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        createElement: tag => element(tag)
    };
    const context = vm.createContext({
        console: { warn() {} },
        localStorage: {
            getItem: key => values.has(key) ? values.get(key) : null,
            setItem: (key, value) => values.set(key, String(value)),
            removeItem: key => values.delete(key)
        },
        document,
        window: { Capacitor: { isNativePlatform: () => true }, MtbBle: ble },
        $: id => { if (!elements.has(id)) elements.set(id, element(id)); return elements.get(id); },
        toast: message => toasts.push(message),
        appStateUpdate: patch => stateUpdates.push(patch),
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimeout: () => {},
        currentHr: null, currentCadence: null, currentPower: null, currentBleSpeed: null, currentBleSpeedAt: 0,
        isRecording: false, isPaused: false,
        recordingActivityType: 'mtb', totalDistance: 0
    });
    vm.runInContext(`${parserSource}\nglobalThis.MTBBleParsers = { parseHr, parseCsc, parsePower };\n${source}`, context);
    vm.runInContext('globalThis.sensorStatesForTest = sensorStates;', context);
    const runTimers = async () => {
        const pending = timers.splice(0);
        for (const timer of pending) await timer.fn();
        await new Promise(resolve => setImmediate(resolve));
    };
    return { context, values, elements, timers, toasts, connects, connectTimeouts, disconnects, stateUpdates, runTimers, document, ble, setAvailable: v => { available = v; }, disconnectHandlers: () => disconnectHandlers };
}

test('heart-rate readings publish valid and invalid web sensor changes to the reactive store', () => {
    const ctx = sensorsContext();
    const validValue = new DataView(Uint8Array.from([0, 72]).buffer);
    ctx.context.onHrChange({ target: { value: validValue } });

    assert.equal(ctx.context.currentHr, 72);
    assert.equal(ctx.elements.get('m-hr').textContent, '72');
    assert.equal(ctx.stateUpdates.at(-1).sensorMetricsUpdatedAt > 0, true);

    const invalidValue = new DataView(Uint8Array.from([0]).buffer);
    ctx.context.onHrChange({ target: { value: invalidValue } });

    assert.equal(ctx.context.currentHr, null);
    assert.equal(ctx.elements.get('m-hr').textContent, '--');
    assert.equal(ctx.stateUpdates.length, 2);
});

test('sensor registry keeps valid entries and migrates the legacy heart-rate device', () => {
    const { context } = sensorsContext();
    const registry = JSON.parse(JSON.stringify(context.normalizeSensorRegistry(
        { cadence: { id: 'AA:BB', name: 'Garmin', enabled: false }, power: { id: '' }, bogus: { id: 'x' } },
        { id: 'HR:01', name: 'Polar H10' }
    )));
    assert.deepEqual(registry, {
        hr: { id: 'HR:01', name: 'Polar H10', enabled: true },
        cadence: { id: 'AA:BB', name: 'Garmin', enabled: false }
    });

});

test('account deletion clears registered sensor switches after disconnecting', async () => {
        const ctx = sensorsContext({
            storage: {
                mtb_pro_ble_sensors_v1: JSON.stringify({
                    cadence: { id: 'CAD', name: 'Cadence', enabled: true },
                    power: { id: 'PWR', name: 'Power', enabled: true },
                    speed: { id: 'SPD', name: 'Speed', enabled: true }
                })
            }
        });
        ctx.context.initSensorConnections();
        for (const type of ['cadence', 'power', 'speed']) {
            ctx.elements.get(`sensor-${type}-enabled`).checked = true;
        }

        await ctx.context.sensorsClearDeletedAccountData();

        for (const type of ['cadence', 'power', 'speed']) {
            assert.equal(ctx.elements.get(`sensor-${type}-enabled`).checked, false);
        }
        assert.equal(ctx.values.has('mtb_pro_ble_sensors_v1'), false);
});

test('reconnect delay backs off from 5 s up to 30 s', () => {
    const { context } = sensorsContext();
    assert.deepEqual([0, 1, 2, 3, 8].map(context.sensorReconnectDelay), [5000, 10000, 20000, 30000, 30000]);
});

test('registered sensors connect on start-up without opening the device picker', async () => {
    const { context, runTimers, connects, elements } = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10', enabled: true }, cadence: { id: 'CAD', name: 'Wahoo', enabled: false } }) }
    });
    context.initSensorConnections();
    assert.equal(elements.get('sensor-hr-enabled').checked, true);
    assert.match(elements.get('sensor-hr-status').textContent, /Intentando conectar con Polar H10/);
    await runTimers();
    assert.deepEqual(connects, [['hr', 'HR:01']]);
    assert.equal(elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
    assert.equal(elements.get('sensor-cadence-enabled').checked, false);
});

test('a failed start-up connection is retried only after an activity starts', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) },
        available: false
    });
    ctx.context.initSensorConnections();
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 1);
    assert.equal(ctx.timers.length, 0);
    assert.match(ctx.elements.get('sensor-hr-status').textContent, /se reintentará al iniciar una actividad/);

    ctx.setAvailable(true);
    ctx.context.sensorsReconnectNow();
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 1);

    ctx.context.isRecording = true;
    ctx.context.sensorsReconnectNow();
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 2);
    assert.equal(ctx.connects[1][1], 'HR:01');
    assert.equal(ctx.connectTimeouts.at(-1), 10000);
    assert.equal(ctx.elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
});

test('a sensor disconnected while idle waits for the next activity before reconnecting', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    ctx.context.initSensorConnections();
    await ctx.runTimers();
    ctx.disconnectHandlers().hr('HR:01');
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 1);
    assert.match(ctx.elements.get('sensor-hr-status').textContent, /al iniciar una actividad/);

    ctx.context.isRecording = true;
    ctx.context.sensorsReconnectNow();
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 2);
});

test('ending a recording disconnects registered sensors without disabling or forgetting them', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    ctx.context.initSensorConnections();
    await ctx.runTimers();
    const disconnectHandler = ctx.disconnectHandlers().hr;

    await ctx.context.sensorsDisconnectForIdle();
    assert.equal(ctx.disconnects.length, 1);
    assert.equal(ctx.context.sensorStatesForTest.hr.connected, false);
    assert.equal(JSON.parse(ctx.values.get('mtb_pro_ble_sensors_v1')).hr.enabled, true);
    assert.equal(ctx.elements.get('sensor-hr-enabled').checked, true);

    disconnectHandler('HR:01');
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 1);
    assert.match(ctx.elements.get('sensor-hr-status').textContent, /al iniciar una actividad/);
});

test('a registered sensor reconnects when the next recording starts', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    ctx.context.initSensorConnections();
    await ctx.runTimers();
    await ctx.context.sensorsDisconnectForIdle();

    ctx.context.isRecording = true;
    ctx.context.sensorsReconnectNow();
    await ctx.runTimers();

    assert.equal(ctx.connects.length, 2);
    assert.equal(ctx.connectTimeouts.at(-1), 10000);
    assert.equal(ctx.context.sensorStatesForTest.hr.connected, true);
    assert.equal(ctx.elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
});

test('a lost sensor keeps retrying until it is available again', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    ctx.context.initSensorConnections();
    await ctx.runTimers();
    ctx.context.isRecording = true;
    ctx.setAvailable(false);
    ctx.disconnectHandlers().hr('HR:01');
    assert.match(ctx.elements.get('sensor-hr-status').textContent, /Esperando a Polar H10/);
    for (let i = 0; i < 6; i++) await ctx.runTimers();
    assert.equal(ctx.connects.length, 7);
    assert.equal(ctx.timers.at(-1).ms, 30000);
    ctx.setAvailable(true);
    await ctx.runTimers();
    assert.equal(ctx.elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
    assert.ok(ctx.toasts.some(message => /Se reconectará cuando esté disponible/.test(message)));
});

test('turning a sensor off stops reconnection and forgetting removes it', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    ctx.context.initSensorConnections();
    await ctx.context.disableSensor('hr');
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 0);
    assert.equal(JSON.parse(ctx.values.get('mtb_pro_ble_sensors_v1')).hr.enabled, false);
    await ctx.context.disableSensor('hr', { forget: true });
    assert.deepEqual(JSON.parse(ctx.values.get('mtb_pro_ble_sensors_v1')), {});
});

test('heart-rate and power readings expire instead of remaining visually current', () => {
    const { context, elements } = sensorsContext();
    const hrState = context.sensorStatesForTest.hr;
    hrState.connected = true;
    hrState.lastReadingAt = Date.now() - 6000;
    context.currentHr = 145;
    context.expireSensorReading('hr', hrState.lastReadingAt);
    assert.equal(context.currentHr, null);
    assert.equal(elements.get('m-hr').textContent, '--');
    assert.match(elements.get('sensor-hr-status').textContent, /sin lectura reciente/);

    const powerState = context.sensorStatesForTest.power;
    powerState.connected = true;
    powerState.lastReadingAt = Date.now() - 6000;
    context.currentPower = 220;
    context.expireSensorReading('power', powerState.lastReadingAt);
    assert.equal(context.currentPower, null);
    assert.equal(elements.get('m-power').textContent, '--');
    assert.match(elements.get('sensor-power-status').textContent, /sin lectura reciente/);
});

test('native heart-rate and power readings schedule their five-second expiry', () => {
    const { context, timers } = sensorsContext();
    const hrState = context.sensorStatesForTest.hr;
    const powerState = context.sensorStatesForTest.power;
    hrState.connected = true;
    powerState.connected = true;

    context.onSensorValue('hr', 145);
    context.onSensorValue('power', 220);

    assert.ok(hrState.readingTimer);
    assert.ok(powerState.readingTimer);
    assert.ok(timers.some(timer => timer.ms >= 5000 && timer.ms <= 5002));
});

test('Web Bluetooth heart-rate readings expire and show a stale-signal status', () => {
    const { context, elements } = sensorsContext();
    const state = context.sensorStatesForTest.hr;
    state.connected = true;
    state.deviceName = 'Pulsómetro de prueba';
    context.onHrChange({ target: { value: new DataView(Uint8Array.from([0, 144]).buffer) } });
    assert.equal(context.currentHr, 144);

    state.lastReadingAt = Date.now() - 6000;
    context.expireSensorReading('hr', state.lastReadingAt);

    assert.equal(context.currentHr, null);
    assert.match(elements.get('sensor-hr-status').textContent, /sin lectura reciente/);
});

test('cadence expires to zero while the sensor remains connected', () => {
    const { context, elements } = sensorsContext();
    const state = context.sensorStatesForTest.cadence;
    state.connected = true;
    state.lastCadenceAt = Date.now() - 6000;
    context.currentCadence = 86;

    context.expireSensorReading('cadence', state.lastCadenceAt);

    assert.equal(context.currentCadence, 0);
    assert.equal(elements.get('m-cadence').textContent, '0');
});

test('BLE speed expires based on the timestamp of its last valid wheel reading', () => {
    const { context } = sensorsContext();
    const state = context.sensorStatesForTest.speed;
    const readingAt = Date.now() - 6000;
    state.connected = true;
    context.currentBleSpeed = 18;
    context.currentBleSpeedAt = readingAt;
    let displayUpdates = 0;
    context.updateSpeedDisplay = () => { displayUpdates++; };

    context.expireSensorReading('speed', readingAt);

    assert.equal(context.currentBleSpeed, null);
    assert.equal(context.currentBleSpeedAt, 0);
    assert.equal(displayUpdates, 1);
});

test('BLE speed expiry timer uses the remaining five-second reading lifetime', () => {
    const { context, timers } = sensorsContext();
    const readingAt = Date.now() - 4900;
    context.currentBleSpeed = 18;
    context.currentBleSpeedAt = readingAt;

    context.scheduleSensorReadingExpiry('speed');

    assert.ok(timers[0].ms > 0);
    assert.ok(timers[0].ms <= 200);
});

test('BLE wheel readings update speed without changing GPS route distance', async () => {
    let displayUpdates = 0;
    const ctx = sensorsContext();
    ctx.context.isRecording = true;
    ctx.context.updateSpeedDisplay = () => { displayUpdates++; };
    const state = ctx.context.sensorStatesForTest.speed;
    state.connected = true;
    state.previous = { wheelRevolutions: 100, wheelEventTime: 1000 };

    ctx.context.applyCscReading('speed', { wheelRevolutions: 103, wheelEventTime: 4072 });

    assert.ok(Math.abs(ctx.context.currentBleSpeed - 7.56) < 0.01);
    assert.equal(ctx.context.totalDistance, 0);
    assert.equal(displayUpdates, 0);
    await ctx.runTimers();
    assert.equal(displayUpdates, 1);
});

test('duplicate wheel readings do not confirm a stop and clearing the sensor ends its evidence', () => {
    const ctx = sensorsContext();
    const readings = [];
    ctx.context.recordingObserveSpeed = (source, speed) => readings.push([source, speed]);
    const state = ctx.context.sensorStatesForTest.speed;
    state.previous = { wheelRevolutions: 103, wheelEventTime: 4072 };
    state.previousReceivedAt = Date.now();
    ctx.context.currentBleSpeed = 3.6;
    ctx.context.currentBleSpeedAt = Date.now();
    ctx.context.applyCscReading('speed', { wheelRevolutions: 103, wheelEventTime: 4072 });
    assert.deepEqual(readings, []);
    assert.equal(ctx.context.currentBleSpeed, 3.6);
    ctx.context.clearSensorReading('speed');
    assert.deepEqual(readings, [['wheel', null]]);
});


test('BLE wheel readings reconstruct a 64-second event-time wrap after a long notification gap', () => {
    const ctx = sensorsContext();
    const state = ctx.context.sensorStatesForTest.speed;
    state.previous = { wheelRevolutions: 100, wheelEventTime: 1000 };
    state.previousReceivedAt = Date.now() - 65000;

    ctx.context.applyCscReading('speed', { wheelRevolutions: 400, wheelEventTime: 2024 });

    assert.ok(Math.abs(ctx.context.currentBleSpeed - 34.86) < 0.1);
    assert.equal(ctx.context.totalDistance, 0);
});

test('BLE crank readings handle revolution and event-time rollover', () => {
    const ctx = sensorsContext();
    const state = ctx.context.sensorStatesForTest.cadence;
    state.previous = { crankRevolutions: 65534, crankEventTime: 65000 };
    state.previousReceivedAt = Date.now();

    ctx.context.applyCscReading('cadence', { crankRevolutions: 2, crankEventTime: 876 });

    assert.ok(Math.abs(ctx.context.currentCadence - 174) < 1);
});

test('BLE cadence reconstructs a 64-second event-time wrap after a long notification gap', () => {
    const ctx = sensorsContext();
    const state = ctx.context.sensorStatesForTest.cadence;
    state.previous = { crankRevolutions: 100, crankEventTime: 1000 };
    state.previousReceivedAt = Date.now() - 65000;

    ctx.context.applyCscReading('cadence', { crankRevolutions: 175, crankEventTime: 2024 });

    assert.ok(Math.abs(ctx.context.currentCadence - 69.2) < 1);
});

test('BLE wheel readings outside the valid speed range do not update speed or distance', () => {
    const ctx = sensorsContext();
    const state = ctx.context.sensorStatesForTest.speed;
    state.previous = { wheelRevolutions: 100, wheelEventTime: 1000 };
    state.previousReceivedAt = Date.now() - 65000;

    ctx.context.applyCscReading('speed', { wheelRevolutions: 1300, wheelEventTime: 2024 });

    assert.equal(ctx.context.currentBleSpeed, null);
    assert.equal(ctx.context.totalDistance, 0);
    assert.equal(ctx.context.$('sensor-speed-status').textContent, '');
});

test('a manual connection supersedes an automatic attempt and closes its stale subscription', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    const closed = [];
    let releaseAuto;
    let firstValue;
    ctx.ble.connect = (id, onValue) => {
        ctx.connects.push(['hr', id]);
        if (ctx.connects.length === 1) {
            firstValue = onValue;
            return new Promise(resolve => { releaseAuto = () => resolve({ id, stale: true }); });
        }
        return Promise.resolve({ id, stale: false });
    };
    ctx.ble.disconnectCharacteristic = async (id, service, characteristic, subscription) => { closed.push(subscription); };
    ctx.context.initSensorConnections();
    const auto = ctx.runTimers();
    await new Promise(resolve => setImmediate(resolve));
    await ctx.context.enableSensor('hr');
    assert.equal(ctx.elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
    releaseAuto();
    await auto;
    assert.equal(closed.length, 1);
    assert.equal(closed[0].stale, true);
    firstValue(150);
    assert.notEqual(ctx.context.$('m-hr').textContent, 150);
    assert.equal(ctx.elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
});

test('starting a recording while a start-up attempt is in flight queues an immediate reconnect', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    let rejectFirst;
    ctx.ble.connect = (id, _onValue, onDisconnect) => {
        ctx.connects.push(['hr', id]);
        if (ctx.connects.length === 1) {
            return new Promise((_resolve, reject) => { rejectFirst = () => reject(new Error('timeout')); });
        }
        ctx.disconnectHandlers().hr = onDisconnect;
        return Promise.resolve({ id });
    };
    ctx.context.initSensorConnections();
    const firstAttempt = ctx.runTimers();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.context.sensorStatesForTest.hr.connecting, true);

    ctx.context.isRecording = true;
    ctx.context.sensorsReconnectNow();
    rejectFirst();
    await firstAttempt;

    assert.equal(ctx.timers.length, 1);
    assert.equal(ctx.timers[0].ms, 300);
    await ctx.runTimers();
    assert.equal(ctx.connects.length, 2);
    assert.equal(ctx.context.sensorStatesForTest.hr.connected, true);
    assert.equal(ctx.elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
});

test('reconnecting falls back to exact-id scan discovery after a direct connection timeout', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) }
    });
    const scans = [];
    ctx.ble.findDevice = async (service, deviceId, timeoutMs) => {
        scans.push([service, deviceId, timeoutMs]);
        return { deviceId: 'HR:01', name: 'Polar H10' };
    };
    ctx.ble.connect = async (id, _onValue, onDisconnect) => {
        ctx.connects.push(['hr', id]);
        if (ctx.connects.length === 1) throw new Error('Connection timeout');
        ctx.disconnectHandlers().hr = onDisconnect;
        return { id };
    };
    ctx.context.initSensorConnections();
    await ctx.runTimers();

    assert.equal(scans.length, 1);
    assert.deepEqual(scans[0], ['0000180d-0000-1000-8000-00805f9b34fb', 'HR:01', 4000]);
    assert.equal(ctx.connects.length, 2);
    assert.equal(ctx.context.sensorStatesForTest.hr.connected, true);
    assert.equal(ctx.elements.get('sensor-hr-status').textContent, 'Conectado: Polar H10');
});

test('automatic reconnect initializes BLE only once until a status error resets it', async () => {
    const ctx = sensorsContext({
        storage: { mtb_pro_ble_sensors_v1: JSON.stringify({ hr: { id: 'HR:01', name: 'Polar H10' } }) },
        available: false
    });
    let initCalls = 0;
    ctx.ble.init = async () => { initCalls++; };
    ctx.context.initSensorConnections();
    await ctx.runTimers();
    ctx.context.isRecording = true;
    ctx.context.sensorsReconnectNow();
    await ctx.runTimers();
    assert.equal(initCalls, 1);
    assert.equal(ctx.connects.length, 2);

    ctx.ble.isEnabled = async () => { throw new Error('adapter error'); };
    await ctx.runTimers();
    ctx.ble.isEnabled = async () => true;
    await ctx.runTimers();
    assert.equal(initCalls, 2);
});

test('simultaneous automatic reconnects share the same BLE initialization', async () => {
    const ctx = sensorsContext({
        storage: {
            mtb_pro_ble_sensors_v1: JSON.stringify({
                hr: { id: 'HR:01', name: 'Polar H10' },
                power: { id: 'PWR:01', name: 'Stages' }
            })
        }
    });
    let initCalls = 0;
    let releaseInit;
    ctx.ble.init = () => {
        initCalls++;
        return new Promise(resolve => { releaseInit = resolve; });
    };

    ctx.context.initSensorConnections();
    ctx.timers.splice(0).forEach(timer => timer.fn());
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(initCalls, 1);
    releaseInit();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.context.sensorStatesForTest.hr.connected, true);
    assert.equal(ctx.context.sensorStatesForTest.power.connected, true);
});
