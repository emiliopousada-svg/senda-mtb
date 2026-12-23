'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ble.js'), 'utf8')
    .replace(/^import .*$/gm, '');
const parserSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'ble-parsers.mjs'), 'utf8')
    .replace(/^export /gm, '');

function bleContext({ timer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout } = {}) {
    const calls = [];
    const context = vm.createContext({
        BleClient: {
            async initialize(options) {
                calls.push(['initialize', options]);
            },
            async connect(deviceId, _onDisconnect, options) {
                calls.push(['connect', deviceId, options.timeout]);
            },
            async startNotifications() {},
            async stopNotifications() {},
            async getServices() { return []; },
            async read() { throw new Error('read not mocked'); },
            async write() { throw new Error('write not mocked'); },
            async requestDevice() { throw new Error('requestDevice not mocked'); }
        },
        setTimeout: timer,
        clearTimeout: clearTimer,
        window: {}
    });
    vm.runInContext(`${parserSource}\n${source}`, context);
    return { ble: context.window.MtbBle, calls, client: context.BleClient };
}

test('BLE initialization does not request location for sensor scans', async () => {
    const { ble, calls } = bleContext();

    await ble.init();

    assert.equal(calls[0][0], 'initialize');
    assert.equal(calls[0][1].androidNeverForLocation, true);
});

test('BLE connection uses a shorter timeout when one is requested', async () => {
    const { ble, calls } = bleContext();

    await ble.connect('sensor-1', () => {}, () => {}, { timeout: 4000 });

    assert.deepEqual(calls, [['connect', 'sensor-1', 4000]]);
});

test('BLE connection keeps its standard timeout when no override is provided', async () => {
    const { ble, calls } = bleContext();

    await ble.connect('sensor-1', () => {}, () => {});

    assert.deepEqual(calls, [['connect', 'sensor-1', 8000]]);
});

test('a late disconnect callback cannot remove a new session for the same sensor', async () => {
    const { ble, client } = bleContext();
    const callbacks = [];
    let releaseDisconnect;
    let enteredDisconnect;
    let disconnects = 0;
    const entered = new Promise(resolve => { enteredDisconnect = resolve; });
    const pending = new Promise(resolve => { releaseDisconnect = resolve; });
    client.connect = async (_deviceId, callback) => { callbacks.push(callback); };
    client.stopNotifications = async () => {};
    client.disconnect = async () => {
        disconnects++;
        if (disconnects === 1) { enteredDisconnect(); await pending; }
    };
    const first = await ble.connect('sensor-1', () => {}, () => {});
    const service = ble.services.heartRate;
    const characteristic = '00002a37-0000-1000-8000-00805f9b34fb';
    const closing = ble.disconnectCharacteristic('sensor-1', service, characteristic, first);
    await entered;
    const second = await ble.connect('sensor-1', () => {}, () => {});
    callbacks[0]('sensor-1');
    releaseDisconnect();
    await closing;
    await ble.disconnectCharacteristic('sensor-1', service, characteristic, second);
    assert.equal(disconnects, 2);
});

test('a new subscription waits for a shared channel to stop and then restarts it', async () => {
    const { ble, client } = bleContext();
    let started = 0;
    let disconnected = 0;
    let releaseStop;
    let enteredStop;
    const entered = new Promise(resolve => { enteredStop = resolve; });
    const pending = new Promise(resolve => { releaseStop = resolve; });
    client.startNotifications = async () => { started++; };
    client.stopNotifications = async () => { enteredStop(); await pending; };
    client.disconnect = async () => { disconnected++; };
    const first = await ble.connectCsc('sensor-1', () => {}, () => {});
    const service = ble.services.cyclingSpeedCadence;
    const characteristic = '00002a5b-0000-1000-8000-00805f9b34fb';
    const closing = ble.disconnectCharacteristic('sensor-1', service, characteristic, first);
    await entered;
    const connecting = ble.connectCsc('sensor-1', () => {}, () => {});
    releaseStop();
    await closing;
    await connecting;
    assert.equal(started, 2);
    assert.equal(disconnected, 0);
});

test('a disconnect during notification startup does not report a connected sensor', async () => {
    const { ble, client } = bleContext();
    let disconnected;
    let releaseStart;
    let enteredStart;
    const entered = new Promise(resolve => { enteredStart = resolve; });
    const pending = new Promise(resolve => { releaseStart = resolve; });
    client.connect = async (_deviceId, callback) => { disconnected = callback; };
    client.startNotifications = async () => { enteredStart(); await pending; };
    client.disconnect = async () => {};
    const connecting = ble.connect('sensor-1', () => {}, () => {});
    await entered;
    disconnected('sensor-1');
    releaseStart();
    await assert.rejects(connecting, /desconect/);
});

test('findDevice returns only the exact registered deviceId and stops scanning', async () => {
    const { ble, client } = bleContext();
    let stopped = 0;
    client.requestLEScan = async (_options, callback) => {
        callback({ device: { deviceId: 'AA:BB:CC:DD:EE:02', name: 'Other HR' } });
        callback({ device: { deviceId: 'aa:bb:cc:dd:ee:01', name: 'Polar H10' } });
    };
    client.stopLEScan = async () => { stopped++; };

    const found = await ble.findDevice(ble.services.heartRate, 'AA:BB:CC:DD:EE:01', 500);

    assert.deepEqual(found, { deviceId: 'aa:bb:cc:dd:ee:01', name: 'Polar H10' });
    assert.equal(stopped, 1);
});

test('findDevice stops scanning and resolves null when the timeout expires', async () => {
    const { ble, client } = bleContext();
    let stopped = 0;
    client.requestLEScan = async () => {};
    client.stopLEScan = async () => { stopped++; };

    const found = await ble.findDevice(ble.services.heartRate, 'AA:BB:CC:DD:EE:01', 20);

    assert.equal(found, null);
    assert.equal(stopped, 1);
});
