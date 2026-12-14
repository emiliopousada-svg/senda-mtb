'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ble.js'), 'utf8')
    .replace("import { BleClient } from '@capacitor-community/bluetooth-le';", '')
    .replace("import '../prototypes/virtual-training-cockpit/sensor-protocols.js';", '');

function bleContext() {
    const calls = [];
    const context = vm.createContext({
        BleClient: {
            async connect(deviceId, _onDisconnect, options) {
                calls.push(['connect', deviceId, options.timeout]);
            },
            async startNotifications() {},
            async stopNotifications() {},
            async getServices() { return []; },
            async read() { throw new Error('read not mocked'); },
            async write() { throw new Error('write not mocked'); }
        },
        SendaIndoorProtocols: require('../prototypes/virtual-training-cockpit/sensor-protocols.js'),
        window: {}
    });
    vm.runInContext(source, context);
    return { ble: context.window.MtbBle, calls, client: context.BleClient };
}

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


test('FTMS discovers resistance control and shares the existing device connection', async () => {
    const { ble, calls, client } = bleContext();
    const protocol = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');
    const dataCharacteristic = protocol.UUIDS.INDOOR_BIKE_DATA;
    const controlCharacteristic = protocol.UUIDS.FITNESS_MACHINE_CONTROL_POINT;
    const serviceUuid = protocol.UUIDS.FITNESS_MACHINE;
    let dataListener;
    let controlListener;
    let statusListener;
    const writes = [];
    let disconnectCount = 0;
    client.disconnect = async () => { disconnectCount++; };
    client.startNotifications = async (_id, _service, characteristic, callback) => {
        if (characteristic === dataCharacteristic) dataListener = callback;
        if (characteristic === controlCharacteristic) controlListener = callback;
        if (characteristic === protocol.UUIDS.FITNESS_MACHINE_STATUS) statusListener = callback;
    };
    client.getServices = async () => [{
        uuid: serviceUuid,
        characteristics: [
            { uuid: dataCharacteristic, properties: { notify: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_FEATURE, properties: { read: true } },
            { uuid: protocol.UUIDS.SUPPORTED_RESISTANCE_LEVEL_RANGE, properties: { read: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_STATUS, properties: { notify: true } },
            { uuid: controlCharacteristic, properties: { write: true, indicate: true } }
        ]
    }];
    client.read = async (_id, _service, characteristic) => {
        if (characteristic === protocol.UUIDS.FITNESS_MACHINE_FEATURE) {
            return new DataView(Uint8Array.from([0, 0, 0, 0, 4, 0, 0, 0]).buffer);
        }
        if (characteristic === protocol.UUIDS.SUPPORTED_RESISTANCE_LEVEL_RANGE) {
            return new DataView(Uint8Array.from([1, 10, 1]).buffer);
        }
        throw new Error('unknown characteristic');
    };
    client.write = async (_id, _service, _characteristic, value) => {
        const bytes = Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        writes.push(bytes);
        controlListener(new DataView(Uint8Array.from([0x80, bytes[0], 0x01]).buffer));
    };

    const hrSubscription = await ble.connect('trainer-1', () => {}, () => {});
    const readings = [];
    const result = await ble.connectFitnessMachine(
        { deviceId: 'trainer-1', name: 'Smart trainer' },
        reading => readings.push(reading),
        () => {}
    );

    assert.equal(result.controlAvailable, true);
    assert.deepEqual(result.resistanceRange, { min: 1, max: 10, increment: 1 });
    dataListener(new DataView(Uint8Array.from([0x40, 0xB4, 0]).buffer));
    assert.equal(readings[0].powerWatts, 180);
    assert.equal(readings[0].source, 'measured');

    await ble.requestFitnessMachineControl('trainer-1');
    const changed = await ble.setFitnessMachineResistance('trainer-1', 4);
    assert.equal(changed.applied, true);
    assert.deepEqual(writes, [[0x00], [0x04, 40, 0]]);
    await assert.rejects(ble.setFitnessMachineResistance('trainer-1', 4.5), /pasos/);
    await assert.rejects(ble.setFitnessMachineResistance('trainer-1', 4.05), /pasos de 0,1/);
    statusListener(new DataView(Uint8Array.from([0xFF]).buffer));
    await assert.rejects(ble.setFitnessMachineResistance('trainer-1', 4), /solicitar el control/);
    await ble.requestFitnessMachineControl('trainer-1');
    assert.deepEqual(writes, [[0x00], [0x04, 40, 0], [0x00]]);

    assert.equal(calls.filter(call => call[0] === 'connect').length, 1);
    await ble.disconnectFitnessMachine('trainer-1');
    assert.equal(disconnectCount, 0, 'la conexión permanece activa para el pulsómetro');
    await ble.disconnectCharacteristic(
        'trainer-1',
        protocol.UUIDS.HEART_RATE,
        protocol.UUIDS.HEART_RATE_MEASUREMENT,
        hrSubscription
    );
    assert.equal(disconnectCount, 1);
});

test('FTMS telemetry stays available but resistance control is denied without target feature support', async () => {
    const { ble, client } = bleContext();
    const protocol = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');
    client.startNotifications = async () => {};
    client.getServices = async () => [{
        uuid: protocol.UUIDS.FITNESS_MACHINE,
        characteristics: [
            { uuid: protocol.UUIDS.INDOOR_BIKE_DATA, properties: { notify: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_FEATURE, properties: { read: true } },
            { uuid: protocol.UUIDS.SUPPORTED_RESISTANCE_LEVEL_RANGE, properties: { read: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_STATUS, properties: { notify: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_CONTROL_POINT, properties: { write: true, indicate: true } }
        ]
    }];
    client.read = async (_id, _service, characteristic) => characteristic === protocol.UUIDS.FITNESS_MACHINE_FEATURE
        ? new DataView(Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0]).buffer)
        : new DataView(Uint8Array.from([1, 10, 1]).buffer);

    const result = await ble.connectFitnessMachine({ deviceId: 'trainer-2' }, () => {}, () => {});
    assert.equal(result.indoorBikeData, true);
    assert.equal(result.controlAvailable, false);
    await assert.rejects(ble.requestFitnessMachineControl('trainer-2'), /no declara compatibilidad/);
    await ble.disconnectFitnessMachine('trainer-2');
});


test('FTMS telemetry works but resistance control stays disabled without status revocation notifications', async () => {
    const { ble, client } = bleContext();
    const protocol = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');
    client.startNotifications = async () => {};
    client.getServices = async () => [{
        uuid: protocol.UUIDS.FITNESS_MACHINE,
        characteristics: [
            { uuid: protocol.UUIDS.INDOOR_BIKE_DATA, properties: { notify: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_FEATURE, properties: { read: true } },
            { uuid: protocol.UUIDS.SUPPORTED_RESISTANCE_LEVEL_RANGE, properties: { read: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_CONTROL_POINT, properties: { write: true, indicate: true } }
        ]
    }];
    client.read = async (_id, _service, characteristic) => characteristic === protocol.UUIDS.FITNESS_MACHINE_FEATURE
        ? new DataView(Uint8Array.from([0, 0, 0, 0, 4, 0, 0, 0]).buffer)
        : new DataView(Uint8Array.from([1, 10, 1]).buffer);

    const result = await ble.connectFitnessMachine({ deviceId: 'trainer-3' }, () => {}, () => {});
    assert.equal(result.indoorBikeData, true);
    assert.equal(result.controlAvailable, false);
    assert.match(result.controlReason, /avisos de pérdida del control/);
    await assert.rejects(ble.requestFitnessMachineControl('trainer-3'), /avisos de pérdida del control/);
    await ble.disconnectFitnessMachine('trainer-3');
});
