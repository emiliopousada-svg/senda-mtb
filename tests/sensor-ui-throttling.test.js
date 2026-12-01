'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('sensor readings update state immediately but batch dashboard rendering', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'sensors.js'), 'utf8');
    const start = source.indexOf('function onSensorValue(');
    const end = source.indexOf('\nfunction clearSensorTimer(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const elements = {
        'm-hr': { textContent: '--' },
        'sensor-hr-status': { textContent: 'Conectado' },
        'sensor-speed-status': { textContent: '' }
    };
    const pendingTimers = [];
    let zoneUpdates = 0;
    let capturedSensorSamples = 0;
    const context = vm.createContext({
        Date,
        SENSOR_UI_UPDATE_INTERVAL_MS: 250,
        currentHr: null,
        currentBleSpeed: 12,
        sensorStates: {
            hr: { lastReadingAt: 0, deviceName: 'HR sensor' },
            speed: { connected: false, deviceName: '' }
        },
        pendingSensorUiTypes: new Set(),
        sensorUiTimer: null,
        recordingCaptureSensorSample() { capturedSensorSamples++; },
        $: id => elements[id],
        setTimeout(callback, delay) {
            pendingTimers.push({ callback, delay });
            return pendingTimers.length;
        },
        scheduleSensorReadingExpiry() {},
        setSensorStatus() {},
        sensorLabel: () => 'HR sensor',
        recordingPanelUpdateHeartRateZone() { zoneUpdates++; }
    });
    vm.runInContext(source.slice(start, end), context);

    context.onSensorValue('hr', 80);
    context.onSensorValue('hr', 82);

    assert.equal(context.currentHr, 82);
    assert.equal(capturedSensorSamples, 2);
    assert.equal(elements['m-hr'].textContent, '--');
    assert.equal(pendingTimers.length, 1);
    assert.equal(pendingTimers[0].delay, 250);
    pendingTimers[0].callback();
    assert.equal(elements['m-hr'].textContent, '82');
    assert.equal(zoneUpdates, 1);

    context.scheduleSensorUiUpdate('speed');
    context.currentBleSpeed = null;
    pendingTimers[1].callback();
    assert.equal(elements['sensor-speed-status'].textContent, 'Desconectado');
});
