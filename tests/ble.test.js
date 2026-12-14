'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ble.js'), 'utf8')
    .replace("import { BleClient } from '@capacitor-community/bluetooth-le';", '')
    .replace("import '../prototypes/virtual-training-cockpit/sensor-protocols.js';", '');

function bleContext({ timer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout } = {}) {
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
            async write() { throw new Error('write not mocked'); },
            async requestDevice() { throw new Error('requestDevice not mocked'); }
        },
        SendaIndoorProtocols: require('../prototypes/virtual-training-cockpit/sensor-protocols.js'),
        setTimeout: timer,
        clearTimeout: clearTimer,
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
            return new DataView(Uint8Array.from([0x01, 0x0A, 0x01]).buffer);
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
    dataListener(new DataView(Uint8Array.from([0x41, 0x00, 0xB4, 0x00]).buffer));
    assert.equal(readings[0].powerWatts, 180);
    assert.equal(readings[0].source, 'measured');

    await ble.requestFitnessMachineControl('trainer-1');
    const changed = await ble.setFitnessMachineResistance('trainer-1', 4);
    assert.equal(changed.applied, true);
    assert.deepEqual(writes, [[0x00], [0x04, 40, 0x00]]);
    await assert.rejects(ble.setFitnessMachineResistance('trainer-1', 4.5), /pasos/);
    await assert.rejects(ble.setFitnessMachineResistance('trainer-1', 4.05), /pasos de 0,1/);
    statusListener(new DataView(Uint8Array.from([0xFF]).buffer));
    await assert.rejects(ble.setFitnessMachineResistance('trainer-1', 4), /solicitar el control/);
    await ble.requestFitnessMachineControl('trainer-1');
    assert.deepEqual(writes, [[0x00], [0x04, 40, 0x00], [0x00]]);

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
            { uuid: protocol.UUIDS.SUPPORTED_INCLINATION_RANGE, properties: { read: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_CONTROL_POINT, properties: { write: true, indicate: true } }
        ]
    }];
    client.read = async (_id, _service, characteristic) => characteristic === protocol.UUIDS.FITNESS_MACHINE_FEATURE
        ? new DataView(Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0]).buffer)
        : new DataView(Uint8Array.from([0x01, 0x0A, 0x01]).buffer);

    const result = await ble.connectFitnessMachine({ deviceId: 'trainer-2' }, () => {}, () => {});
    assert.equal(result.indoorBikeData, true);
    assert.equal(result.controlAvailable, false);
    await assert.rejects(ble.requestFitnessMachineControl('trainer-2'), /no declara control de resistencia/);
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
        : new DataView(Uint8Array.from([0x01, 0x0A, 0x01]).buffer);

    const result = await ble.connectFitnessMachine({ deviceId: 'trainer-3' }, () => {}, () => {});
    assert.equal(result.indoorBikeData, true);
    assert.equal(result.controlAvailable, false);
    assert.match(result.controlReason, /avisos de estado/);
    await assert.rejects(ble.requestFitnessMachineControl('trainer-3'), /avisos de estado/);
    await ble.disconnectFitnessMachine('trainer-3');
});


test('indoor heart-rate sensor uses the standard service and filters invalid contact readings', async () => {
    const { ble, client, calls } = bleContext();
    const protocol = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');
    let notify;
    let selectedServices;
    const readings = [];
    client.requestDevice = async options => {
        selectedServices = options.services;
        return { deviceId: 'hr-indoor', name: 'Wahoo HR' };
    };
    client.startNotifications = async (_id, _service, _characteristic, callback) => { notify = callback; };

    const device = await ble.pickIndoorSensor('heartRate');
    const connected = await ble.connectIndoorSensor(device, 'heartRate', reading => readings.push(reading), () => {});
    assert.deepEqual(Array.from(selectedServices), [protocol.UUIDS.HEART_RATE]);
    assert.equal(connected.profile, 'heart-rate');
    notify(new DataView(Uint8Array.from([0, 142]).buffer));
    notify(new DataView(Uint8Array.from([0x06, 0, 0]).buffer));
    assert.equal(readings.length, 1);
    assert.equal(readings[0].heartRateBpm, 142);
    assert.equal(readings[0].source, 'measured');
    await ble.disconnectIndoorSensor('hr-indoor', 'heartRate');
    assert.equal(calls.filter(call => call[0] === 'connect').length, 1);
});

test('indoor CSC sensor derives cadence and wheel speed when circumference is supplied', async () => {
    const { ble, client } = bleContext();
    const readings = [];
    let notify;
    client.startNotifications = async (_id, _service, _characteristic, callback) => { notify = callback; };
    const device = { deviceId: 'csc-indoor', name: 'Speed and cadence' };
    await ble.connectIndoorSensor(device, 'speedCadence', reading => readings.push(reading), () => {}, {
        wheelCircumferenceMm: 2100
    });
    notify(new DataView(Uint8Array.from([3, 0, 0, 0, 0, 0, 0, 10, 0, 0, 0]).buffer));
    notify(new DataView(Uint8Array.from([3, 1, 0, 0, 0, 0, 4, 11, 0, 0, 4]).buffer));
    assert.equal(readings.length, 1);
    assert.equal(readings[0].cadenceRpm, 60);
    assert.equal(readings[0].speedKmh, 7.56);
    assert.equal(readings[0].source, 'measured');
    await ble.disconnectIndoorSensor('csc-indoor', 'speedCadence');
});

test('indoor power sensor decodes standard Cycling Power Measurement', async () => {
    const { ble, client } = bleContext();
    const readings = [];
    let notify;
    client.startNotifications = async (_id, _service, _characteristic, callback) => { notify = callback; };
    await ble.connectIndoorSensor(
        { deviceId: 'power-indoor', name: 'Power meter' },
        'power',
        reading => readings.push(reading),
        () => {}
    );
    notify(new DataView(Uint8Array.from([0, 0, 180, 0]).buffer));
    assert.equal(readings[0].powerWatts, 180);
    assert.equal(readings[0].source, 'measured');
    await ble.disconnectIndoorSensor('power-indoor', 'power');
});

test('disconnecting an indoor subscriber preserves another listener on the same BLE channel', async () => {
    const { ble, client } = bleContext();
    const callbacks = [];
    let disconnects = 0;
    client.connect = async () => {};
    client.startNotifications = async (_id, _service, _characteristic, callback) => { callbacks.push(callback); };
    client.stopNotifications = async () => {};
    client.disconnect = async () => { disconnects++; };
    const protocol = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');
    const existing = await ble.connectCsc('shared-csc', () => {}, () => {});
    const first = await ble.connectIndoorSensor(
        { deviceId: 'shared-csc' }, 'speedCadence', () => {}, () => {}
    );
    assert.ok(first.subscription);
    assert.equal(callbacks.length, 1, 'one physical notification stream is shared');
    await ble.disconnectIndoorSensor('shared-csc', 'speedCadence');
    assert.equal(disconnects, 0, 'the existing CSC subscriber keeps the BLE connection alive');
    await ble.disconnectCharacteristic(
        'shared-csc',
        protocol.UUIDS.CYCLING_SPEED_CADENCE,
        protocol.UUIDS.CSC_MEASUREMENT,
        existing
    );
    assert.equal(disconnects, 1);
});


test('FTMS indoor bike simulation can control grade without resistance range support', async () => {
    const { ble, client } = bleContext();
    const protocol = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');
    let controlListener;
    const writes = [];
    client.startNotifications = async (_id, _service, characteristic, callback) => {
        if (characteristic === protocol.UUIDS.FITNESS_MACHINE_CONTROL_POINT) controlListener = callback;
    };
    client.getServices = async () => [{
        uuid: protocol.UUIDS.FITNESS_MACHINE,
        characteristics: [
            { uuid: protocol.UUIDS.INDOOR_BIKE_DATA, properties: { notify: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_FEATURE, properties: { read: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_STATUS, properties: { notify: true } },
            { uuid: protocol.UUIDS.SUPPORTED_INCLINATION_RANGE, properties: { read: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_CONTROL_POINT, properties: { write: true, indicate: true } }
        ]
    }];
    client.read = async (_id, _service, characteristic) => characteristic === protocol.UUIDS.FITNESS_MACHINE_FEATURE
        ? new DataView(Uint8Array.from([0, 0, 0, 0, 0, 0x20, 0, 0]).buffer)
        : new DataView(Uint8Array.from([106, 255, 200, 0, 1, 0]).buffer);
    client.write = async (_id, _service, _characteristic, value) => {
        const payload = Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        writes.push(payload);
        controlListener(new DataView(Uint8Array.from([0x80, payload[0], 0x01]).buffer));
    };

    const info = await ble.connectFitnessMachine(
        { deviceId: 'simulation-only-trainer', name: 'Grade trainer' },
        () => {},
        () => {}
    );
    assert.equal(info.controlAvailable, false);
    assert.equal(info.simulationAvailable, true);
    assert.deepEqual(info.inclinationRange, { min: -15, max: 20, increment: 0.1 });
    assert.equal(info.controlRequestAvailable, true);
    await ble.requestFitnessMachineControl('simulation-only-trainer');
    const result = await ble.setFitnessMachineSimulation('simulation-only-trainer', {
        gradePercent: 5.2
    });
    assert.equal(result.applied, true);
    await assert.rejects(ble.setFitnessMachineSimulation('simulation-only-trainer', {
        gradePercent: 22
    }), /entre -15 % y 20 %/);
    await assert.rejects(ble.setFitnessMachineSimulation('simulation-only-trainer', {
        gradePercent: 5.25
    }), /pasos de 0.1/);
    assert.deepEqual(writes, [
        [0x00],
        [0x11, 0, 0, 8, 2, 40, 51]
    ]);
    await ble.disconnectFitnessMachine('simulation-only-trainer');
});


test('FTMS control is locked until reconnect after a missing response', async () => {
    const { ble, client } = bleContext({
        timer: callback => globalThis.setTimeout(callback, 0)
    });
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
        ? new DataView(Uint8Array.from([0, 0, 0, 0, 4, 0, 0, 0]).buffer)
        : new DataView(Uint8Array.from([0x0A, 0x64, 0x0A]).buffer);
    client.write = async () => {};

    const result = await ble.connectFitnessMachine({ deviceId: 'trainer-timeout' }, () => {}, () => {});
    assert.equal(result.controlAvailable, true);
    await assert.rejects(ble.requestFitnessMachineControl('trainer-timeout'), /reconecta/);
    await assert.rejects(ble.requestFitnessMachineControl('trainer-timeout'), /estado incierto/);
    await ble.disconnectFitnessMachine('trainer-timeout');
});


test('FTMS uses a conservative SENDA grade cap when an indoor bike omits inclination range', async () => {
    const { ble, client } = bleContext();
    const protocol = require('../prototypes/virtual-training-cockpit/sensor-protocols.js');
    client.startNotifications = async () => {};
    client.getServices = async () => [{
        uuid: protocol.UUIDS.FITNESS_MACHINE,
        characteristics: [
            { uuid: protocol.UUIDS.INDOOR_BIKE_DATA, properties: { notify: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_FEATURE, properties: { read: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_STATUS, properties: { notify: true } },
            { uuid: protocol.UUIDS.FITNESS_MACHINE_CONTROL_POINT, properties: { write: true, indicate: true } }
        ]
    }];
    client.read = async () => new DataView(
        Uint8Array.from([0, 0, 0, 0, 0, 0x20, 0, 0]).buffer
    );
    const result = await ble.connectFitnessMachine({ deviceId: 'no-incline-range' }, () => {}, () => {});
    assert.equal(result.simulationAvailable, true);
    assert.deepEqual(JSON.parse(JSON.stringify(result.inclinationRange)), { min: -10, max: 10, increment: 0.1 });
    assert.equal(result.inclinationRangeSource, 'senda-safe-limit');
    await ble.disconnectFitnessMachine('no-incline-range');
});
