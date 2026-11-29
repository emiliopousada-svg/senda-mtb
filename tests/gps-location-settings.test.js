'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'gps.js'), 'utf8');

function gpsSettingsContext(plugin) {
    const calls = [];
    const context = vm.createContext({
        window: plugin ? { Capacitor: { Plugins: { LocationSettings: plugin } } } : {},
        gpsLocationServiceDisabled: false,
        gpsLocationUnavailable: false,
        gpsLocationSettingsResolutionAvailable: true,
        gpsLocationCheckPromise: null,
        dashboardUpdateGpsStatus: () => calls.push(['updateStatus']),
        startGps: (...args) => calls.push(['startGps', ...args]),
        toast: message => calls.push(['toast', message]),
        console: { error: (...args) => calls.push(['error', ...args]) }
    });
    const start = source.indexOf('function gpsLocationSettingsPlugin() {');
    const end = source.indexOf('\nfunction gpsSpeedFromFix(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.testGpsInitializeAtStartup = gpsInitializeAtStartup;`,
        context
    );
    return { context, calls };
}

test('startup asks Android to enable disabled location services and waits before starting GPS', async () => {
    const { context, calls } = gpsSettingsContext({
        async ensureLocationEnabled() {
            return { enabled: false, resolutionAvailable: true };
        }
    });

    await context.testGpsInitializeAtStartup();

    assert.equal(context.gpsLocationServiceDisabled, true);
    assert.deepEqual(calls, [['updateStatus']]);
});

test('startup starts GPS when Android location services are enabled', async () => {
    const { context, calls } = gpsSettingsContext({
        async ensureLocationEnabled() {
            return { enabled: true, resolutionAvailable: true };
        }
    });

    await context.testGpsInitializeAtStartup();

    assert.equal(context.gpsLocationServiceDisabled, false);
    assert.ok(calls.some(([name]) => name === 'startGps'));
});

test('web startup continues with browser geolocation when there is no native settings plugin', async () => {
    const { context, calls } = gpsSettingsContext(null);

    await context.testGpsInitializeAtStartup();

    assert.deepEqual(calls, [['startGps']]);
});
