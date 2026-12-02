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

test('route guidance starts background GPS on screen lock without losing the foreground fallback', () => {
    const calls = [];
    const listeners = new Map();
    const context = vm.createContext({
        document: {
            visibilityState: 'hidden',
            getElementById: () => null,
            addEventListener: (name, callback) => listeners.set(name, callback)
        },
        window: { addEventListener() {} },
        followedRoute: { id: 'route-1' },
        isRecording: false,
        bgActive: false,
        gpsRecenterPending: false,
        pendingGpsVisualState: null,
        startBgWatcher: () => { calls.push('startBgWatcher'); return Promise.resolve(false); },
        clearGpsWatch: () => calls.push('clearGpsWatch'),
        startGps: () => calls.push('startGps'),
        pauseGpsVisualUpdates() {},
        scheduleRouteRenderFrame() {},
        resumeGpsAfterForeground() {}
    });
    const refreshStart = source.indexOf('function refreshGpsMode() {');
    const refreshEnd = source.indexOf('\nasync function resumeGpsAfterForeground', refreshStart);
    const listenerStart = source.indexOf("if (typeof document !== 'undefined') {", refreshEnd);
    const listenerEnd = source.indexOf('\nfunction bearingBetween', listenerStart);
    assert.notEqual(refreshStart, -1);
    assert.notEqual(refreshEnd, -1);
    assert.notEqual(listenerStart, -1);
    assert.notEqual(listenerEnd, -1);
    vm.runInContext(
        `${source.slice(refreshStart, refreshEnd)}\n${source.slice(listenerStart, listenerEnd)}`,
        context
    );

    listeners.get('visibilitychange')();

    assert.deepEqual(calls, ['startBgWatcher']);
});

test('auto-pause considers valid 20–30 m GPS fixes but rejects fixes worse than the recording limit', () => {
    const onPosStart = source.indexOf('function onPos(pos) {');
    const sectionStart = source.indexOf('// ====', onPosStart);
    const onPosEnd = source.lastIndexOf('}', sectionStart);
    assert.notEqual(onPosStart, -1);
    assert.notEqual(sectionStart, -1);
    assert.notEqual(onPosEnd, -1);
    const onPosSource = source.slice(onPosStart, onPosEnd + 1);

    function processAccuracy(accuracy) {
        const autoPauseFixes = [];
        const context = vm.createContext({
            MAX_ACC_M: 30,
            MIN_STEP_M: 4,
            MAX_SPEED_MS: 25,
            isRecording: true,
            isPaused: false,
            autoPaused: false,
            recordingIndoor: false,
            followedRoute: null,
            gpsLocationServiceDisabled: false,
            gpsLocationUnavailable: false,
            lastLat: null,
            lastLon: null,
            lastAccuracy: null,
            lastPositionAt: 0,
            lastCourseFix: null,
            lastPosSave: Date.now(),
            currentBleSpeed: null,
            currentBleSpeedAt: 0,
            currentHr: null,
            currentCadence: null,
            currentPower: null,
            resumeBreak: false,
            lastAccepted: { ll: [42, -8], t: 1000 },
            document: { getElementById: () => null },
            localStorage: { setItem() {} },
            gpsSpeedFromFix: () => 0,
            preferredSpeedKmh: () => 0,
            scheduleGpsVisualUpdate() {},
            updateAutoPauseMovement: (position, fixAccuracy) => autoPauseFixes.push([position, fixAccuracy]),
            updateAutoPauseResume() {},
            dist: () => 0,
            publishMyLocation() {}
        });
        vm.runInContext(onPosSource, context);
        context.onPos({
            coords: { latitude: 42, longitude: -8, accuracy, speed: 0 },
            timestamp: 2000
        });
        return autoPauseFixes;
    }

    assert.equal(processAccuracy(25).length, 1);
    assert.equal(processAccuracy(31).length, 0);
});
