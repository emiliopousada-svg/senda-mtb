'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ble.js'), 'utf8')
    .replace("import { BleClient } from '@capacitor-community/bluetooth-le';", '');

function bleContext() {
    const calls = [];
    const context = vm.createContext({
        BleClient: {
            async connect(deviceId, _onDisconnect, options) {
                calls.push(['connect', deviceId, options.timeout]);
            },
            async startNotifications() {}
        },
        window: {}
    });
    vm.runInContext(source, context);
    return { ble: context.window.MtbBle, calls };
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
