'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'gps.js'), 'utf8');
const {
    GPS_MAX_TRACK_GAP_MS,
    GPS_MAX_ACC_M,
    GPS_MIN_STEP_M,
    resolveGpsSpeedKmh
} = require('../app/gps.js');

test('Android location checks survive activity stops and do not open dialogs in the background', () => {
    const plugin = fs.readFileSync(path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'emiliopousada', 'sendamtb', 'LocationSettingsPlugin.java'), 'utf8');
    assert.doesNotMatch(plugin, /\.addOn(?:Success|Failure)Listener\(activity\s*,/);
    assert.match(plugin, /isAtLeast\(Lifecycle\.State\.RESUMED\)/);
    assert.match(plugin, /resolveStatus\(call, isLocationEnabled\(\), true\);\s*return;/);
});

function gpsSettingsContext(plugin, {
    disclosureValue = '1',
    modalResult = true,
    callLog = []
} = {}) {
    const calls = callLog;
    const disclosures = [];
    const context = vm.createContext({
        window: plugin ? { Capacitor: { Plugins: { LocationSettings: plugin } } } : {},
        MTBGeoDistance: { distanceMeters() { return 0; } },
        localStorage: {
            value: disclosureValue,
            getItem() { return this.value; },
            setItem(_key, value) { this.value = value; }
        },
        gpsLocationServiceDisabled: false,
        gpsLocationUnavailable: false,
        gpsLocationSettingsResolutionAvailable: true,
        gpsLocationCheckPromise: null,
        gpsLocationDisclosurePromise: null,
        dashboardUpdateGpsStatus: () => calls.push(['updateStatus']),
        startGps: (...args) => calls.push(['startGps', ...args]),
        toast: message => calls.push(['toast', message]),
        modal: options => {
            calls.push('disclosure');
            disclosures.push(options);
            return Promise.resolve(modalResult);
        },
        console: { error: (...args) => calls.push(['error', ...args]), warn() {} }
    });
    const start = source.indexOf('const GPS_LOCATION_DISCLOSURE_KEY =');
    const end = source.indexOf('\nfunction gpsSpeedFromFix(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.testGpsInitializeAtStartup = gpsInitializeAtStartup; globalThis.testGpsPrepareForRecording = gpsPrepareForRecording; globalThis.testGpsLocationServiceDisabled = () => gpsLocationServiceDisabled;`,
        context
    );
    return { context, calls, disclosures };
}

test('location disclosure is accepted before Android requests location permission', async () => {
    const calls = [];
    const { context, disclosures } = gpsSettingsContext({
        async checkLocationPermission() {
            calls.push('checkPermission');
            return { fineGranted: false, coarseGranted: false };
        },
        async requestLocationPermission() {
            calls.push('requestPermission');
            return { fineGranted: true, coarseGranted: true };
        },
        async ensureLocationEnabled() {
            calls.push('checkServices');
            return { enabled: true, resolutionAvailable: true };
        }
    }, { disclosureValue: null, callLog: calls });

    assert.equal(await context.testGpsPrepareForRecording(), true);
    assert.deepEqual(calls.slice(0, 4), ['disclosure', 'checkPermission', 'requestPermission', 'checkServices']);
    const disclosure = context.localStorage.value;
    assert.equal(disclosure, '1');
    assert.match(disclosures[0].message, /pantalla apagada/);
});

test('declining location disclosure prevents Android permission and service requests', async () => {
    const calls = [];
    const { context } = gpsSettingsContext({
        async checkLocationPermission() { calls.push('checkPermission'); return { fineGranted: false }; },
        async requestLocationPermission() { calls.push('requestPermission'); return { fineGranted: true }; },
        async ensureLocationEnabled() { calls.push('checkServices'); return { enabled: true }; }
    }, { disclosureValue: null, modalResult: false, callLog: calls });

    assert.equal(await context.testGpsPrepareForRecording(), false);
    assert.equal(calls[0], 'disclosure');
});

test('startup asks for location disclosure before starting the GPS watcher', async () => {
    const { context, calls, disclosures } = gpsSettingsContext(null, {
        disclosureValue: null,
        callLog: []
    });

    await context.testGpsInitializeAtStartup();

    assert.equal(calls[0], 'disclosure');
    assert.deepEqual(calls[1], ['startGps']);
    assert.match(disclosures[0].message, /pantalla apagada/);
});

test('declining location disclosure prevents automatic GPS startup', async () => {
    const { context, calls } = gpsSettingsContext(null, {
        disclosureValue: null,
        modalResult: false,
        callLog: []
    });

    await context.testGpsInitializeAtStartup();

    assert.equal(calls.length, 1);
    assert.equal(calls[0], 'disclosure');
});

test('GPS watcher and one-shot reads remain blocked without stored location consent', () => {
    const accesses = [];
    const context = vm.createContext({
        gpsAppExitPrepared: false,
        gpsHasLocationDisclosure: () => false,
        gpsNativeShouldOwnLocation: () => false,
        gpsBackgroundIsActive: () => false,
        gpsPermissionDenied: false,
        gpsWatchId: null,
        gpsWatchOptions: null,
        gpsCallbackToken: 0,
        gpsOneShotPending: false,
        gpsRetryTimer: null,
        gpsRecenterPending: true,
        GPS_LOW_POWER_OPTIONS: {},
        GPS_ACTIVE_OPTIONS: {},
        GPS_FOLLOW_OPTIONS: {},
        isRecording: false,
        isPaused: false,
        autoPaused: false,
        followedRoute: null,
        navigator: {
            geolocation: {
                watchPosition() { accesses.push('watch'); },
                getCurrentPosition() { accesses.push('one-shot'); }
            }
        },
        clearTimeout() {},
        clearGpsWatch() {}
    });
    const start = source.indexOf('function requestCurrentGpsFix() {');
    const end = source.indexOf('\nfunction refreshGpsMode()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.testStartGps = startGps; globalThis.testRequestCurrentGpsFix = requestCurrentGpsFix;`,
        context
    );

    context.testStartGps();
    context.testRequestCurrentGpsFix();

    assert.deepEqual(accesses, []);
});

test('recording requests precise location permission before checking GPS services', async () => {
    const calls = [];
    const { context } = gpsSettingsContext({
        async checkLocationPermission() {
            calls.push('checkPermission');
            return { fineGranted: false, coarseGranted: false };
        },
        async requestLocationPermission() {
            calls.push('requestPermission');
            return { fineGranted: true, coarseGranted: true };
        },
        async ensureLocationEnabled() {
            calls.push('checkServices');
            return { enabled: true, resolutionAvailable: true };
        }
    });

    assert.equal(await context.testGpsPrepareForRecording(), true);
    assert.deepEqual(calls, ['checkPermission', 'requestPermission', 'checkServices']);
});

test('recording remains blocked after precise location permission is denied', async () => {
    const calls = [];
    const { context } = gpsSettingsContext({
        async checkLocationPermission() {
            calls.push('checkPermission');
            return { fineGranted: false, coarseGranted: true };
        },
        async requestLocationPermission() {
            calls.push('requestPermission');
            return { fineGranted: false, coarseGranted: true };
        },
        async ensureLocationEnabled() {
            calls.push('checkServices');
            return { enabled: true, resolutionAvailable: true };
        }
    });
    context.modal = async () => false;

    assert.equal(await context.testGpsPrepareForRecording(), false);
    assert.deepEqual(calls, ['checkPermission', 'requestPermission']);
});

test('startup asks Android to enable disabled location services and waits before starting GPS', async () => {
    const { context, calls } = gpsSettingsContext({
        async ensureLocationEnabled() {
            return { enabled: false, resolutionAvailable: true };
        }
    });

    await context.testGpsInitializeAtStartup();

    assert.equal(context.testGpsLocationServiceDisabled(), true);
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

test('foreground resume restarts a silent background watcher when its last fix is stale', async () => {
    const calls = [];
    const context = vm.createContext({
        gpsAppExitPrepared: false,
        gpsResumeCheckPending: false,
        gpsNativeShouldOwnLocation: () => false,
        gpsPermissionDenied: false,
        gpsPermissionNoticeShown: true,
        GPS_SIGNAL_STALE_MS: 15000,
        lastPositionAt: Date.now() - 30000,
        document: { visibilityState: 'visible' },
        navigator: { permissions: { async query() { return { state: 'granted' }; } } },
        window: {
            MtbGpsBackground: {
                isActive: () => true,
                async stop(options) { calls.push(['stop', options]); },
                async start() { calls.push(['restart']); return true; }
            }
        },
        gpsBackgroundIsActive: () => true,
        startGps: (...args) => calls.push(['startGps', ...args]),
        requestCurrentGpsFix: () => calls.push(['oneShot']),
        toast: message => calls.push(['toast', message]),
        console
    });
    const start = source.indexOf('async function resumeGpsAfterForeground() {');
    const end = source.indexOf('\nif (typeof document !==', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(source.slice(start, end), context);

    await context.resumeGpsAfterForeground();
    assert.deepEqual(calls.map(([name]) => name), ['stop', 'restart']);
    assert.equal(calls[0][1].resumeForegroundGps, false);
});

test('foreground resume falls back to foreground GPS if a silent watcher cannot restart', async () => {
    const calls = [];
    let active = true;
    const context = vm.createContext({
        gpsAppExitPrepared: false,
        gpsResumeCheckPending: false,
        gpsNativeShouldOwnLocation: () => false,
        gpsPermissionDenied: false,
        gpsPermissionNoticeShown: false,
        GPS_SIGNAL_STALE_MS: 15000,
        lastPositionAt: Date.now() - 30000,
        document: { visibilityState: 'visible' },
        navigator: { permissions: { async query() { return { state: 'granted' }; } } },
        window: {
            MtbGpsBackground: {
                isActive: () => active,
                async stop() { calls.push(['stop']); active = false; },
                async start() { calls.push(['restart']); return false; }
            }
        },
        gpsBackgroundIsActive: () => active,
        startGps: (...args) => calls.push(['startGps', ...args]),
        requestCurrentGpsFix: () => calls.push(['oneShot']),
        toast: message => calls.push(['toast', message]),
        console
    });
    const start = source.indexOf('async function resumeGpsAfterForeground() {');
    const end = source.indexOf('\nif (typeof document !==', start);
    vm.runInContext(source.slice(start, end), context);

    await context.resumeGpsAfterForeground();
    assert.deepEqual(calls.map(([name]) => name), ['stop', 'restart', 'startGps', 'toast', 'oneShot']);
    assert.equal(calls.find(([name]) => name === 'startGps')[1], true);
});

test('foreground resume pauses a recording if the native service stopped without an error', async () => {
    const calls = [];
    const context = vm.createContext({
        gpsAppExitPrepared: false,
        gpsResumeCheckPending: false,
        gpsNativeStartPending: false,
        isRecording: true,
        isPaused: false,
        recordingNativeGpsSessionId: 'ride-1',
        navigationNativeGpsSessionId: null,
        followedRoute: null,
        recordingHasGpsInterruption: () => false,
        recordingHandleNativeGpsInterruption: reason => calls.push(['recordingInterrupted', reason]),
        gpsNativeShouldOwnLocation: () => false,
        window: {
            MtbNativeGps: {
                isAvailable: () => true,
                async getStatus() {
                    return {
                        sessionId: 'ride-1',
                        active: false,
                        serviceRunning: false,
                        paused: false,
                        stoppedByUser: false,
                        lastError: null
                    };
                },
                handleInterruption: reason => calls.push(['nativeInterrupted', reason]),
                async start() { calls.push(['start']); },
                async flush() { calls.push(['flush']); }
            }
        },
        document: { visibilityState: 'visible' },
        navigator: { permissions: { async query() { return { state: 'granted' }; } } },
        startGps: () => calls.push(['startGps']),
        console
    });
    const start = source.indexOf('async function resumeGpsAfterForeground() {');
    const end = source.indexOf('\nif (typeof document !==', start);
    vm.runInContext(source.slice(start, end), context);

    await context.resumeGpsAfterForeground();

    assert.deepEqual(calls, [['nativeInterrupted', 'service-stopped']]);
    assert.equal(context.gpsResumeCheckPending, false);
});

test('foreground resume does not restart navigation GPS stopped from its notification', async () => {
    const calls = [];
    const context = vm.createContext({
        gpsAppExitPrepared: false,
        gpsResumeCheckPending: false,
        gpsNativeStartPending: false,
        isRecording: false,
        isPaused: false,
        recordingNativeGpsSessionId: null,
        navigationNativeGpsSessionId: 'route-1',
        followedRoute: { id: 'route-1' },
        recordingHasGpsInterruption: () => false,
        gpsNativeShouldOwnLocation: () => false,
        window: {
            MtbNativeGps: {
                isAvailable: () => true,
                async getStatus() {
                    return {
                        sessionId: 'route-1',
                        active: false,
                        serviceRunning: false,
                        stoppedByUser: true,
                        lastError: null
                    };
                },
                handleInterruption: reason => calls.push(['nativeInterrupted', reason]),
                async start() { calls.push(['start']); },
                async flush() { calls.push(['flush']); }
            }
        },
        document: { visibilityState: 'visible' },
        navigator: { permissions: { async query() { return { state: 'granted' }; } } },
        startGps: () => calls.push(['startGps']),
        console
    });
    const start = source.indexOf('async function resumeGpsAfterForeground() {');
    const end = source.indexOf('\nif (typeof document !==', start);
    vm.runInContext(source.slice(start, end), context);

    await context.resumeGpsAfterForeground();

    assert.deepEqual(calls, []);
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
        gpsBackgroundIsActive: () => false,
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

test('manual pause does not start a route-guidance watcher without a followed route', () => {
    const calls = [];
    const listeners = new Map();
    const context = vm.createContext({
        document: {
            visibilityState: 'hidden',
            getElementById: () => null,
            addEventListener: (name, callback) => listeners.set(name, callback)
        },
        window: { addEventListener() {} },
        followedRoute: null,
        isRecording: true,
        isPaused: true,
        autoPaused: false,
        gpsBackgroundIsActive: () => false,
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
    vm.runInContext(
        `${source.slice(refreshStart, refreshEnd)}\n${source.slice(listenerStart, listenerEnd)}`,
        context
    );

    listeners.get('visibilitychange')();

    assert.deepEqual(calls, []);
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
            GPS_MAX_ACC_M,
            GPS_MIN_STEP_M,
            GPS_MAX_TRACK_GAP_MS,
            isRecording: true,
            isPaused: false,
            autoPaused: false,
            followedRoute: null,
            gpsLocationServiceDisabled: false,
            gpsLocationUnavailable: false,
            lastLat: null,
            lastLon: null,
            lastAccuracy: null,
            lastPositionAt: 0,
            lastCourseFix: null,
            lastPosSave: Date.now(),
            lastReliableGpsTimestamp: null,
            pendingGpsTrackBreak: false,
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
            resolveGpsSpeedKmh,
            preferredSpeedKmh: () => 0,
            scheduleGpsVisualUpdate() {},
            updateAutoPauseMovement: (position, fixAccuracy, timestamp, nativeSpeedMs, nativeSpeedIsValid) =>
                autoPauseFixes.push([position, fixAccuracy, timestamp, nativeSpeedMs, nativeSpeedIsValid]),
            updateAutoPauseResume() {},
            dist: () => 0,
            geoDist: (from, to) => {
                const latScale = 111139;
                const latDelta = (to[0] - from[0]) * latScale;
                const lonDelta = (to[1] - from[1]) * latScale * Math.cos(from[0] * Math.PI / 180);
                return Math.sqrt(latDelta * latDelta + lonDelta * lonDelta);
            },
            publishMyLocation() {}
        });

        vm.runInContext(onPosSource, context);
        context.onPos({
            coords: { latitude: 42, longitude: -8, accuracy, speed: 0 },
            timestamp: 2000
        });
        return autoPauseFixes;
    }

    assert.deepEqual(processAccuracy(25)[0].slice(1), [25, 2000, 0, true]);
    assert.equal(processAccuracy(31).length, 0);
});

test('poor-accuracy GPS fixes do not update route progress or trigger deviation checks', () => {
    const onPosStart = source.indexOf('function onPos(pos) {');
    const onPosEnd = source.indexOf('\n// ============================================================', onPosStart);
    const calls = [];
    const context = vm.createContext({
        MAX_ACC_M: 30,
        GPS_MAX_ACC_M,
        GPS_MIN_STEP_M,
        GPS_MAX_TRACK_GAP_MS,
        isRecording: false,
        isPaused: false,
        autoPaused: false,
        followedRoute: {},
        gpsLocationServiceDisabled: false,
        gpsLocationUnavailable: false,
        lastLat: null,
        lastLon: null,
        lastAccuracy: null,
        lastPositionAt: 0,
        lastCourseFix: null,
        lastHeading: null,
        lastGpsSpeedKmh: 0,
        lastPosSave: Date.now(),
        lastReliableGpsTimestamp: null,
        pendingGpsTrackBreak: false,
        lastAccepted: null,
        lastElevationFix: null,
        resumeBreak: false,
        document: { getElementById: () => null },
        localStorage: { setItem() {} },
        navigator: {},
        map: null,
        sensorStates: { cadence: { lastCadenceAt: 0 }, power: { lastReadingAt: 0 } },
        findFollowedRouteMatch: () => { calls.push('match'); return { distance: 10, index: 0 }; },
        checkUpcomingRouteTurn: () => calls.push('turn'),
        checkOffRoute: () => calls.push('offroute'),
        gpsSpeedFromFix: () => 0,
        resolveGpsSpeedKmh,
        preferredSpeedKmh: () => 0,
        scheduleGpsVisualUpdate() {},
        dist: () => 0
    });
    assert.notEqual(onPosStart, -1);
    assert.notEqual(onPosEnd, -1);
    vm.runInContext(source.slice(onPosStart, onPosEnd), context);

    context.onPos({ coords: { latitude: 42, longitude: -8, accuracy: 80 }, timestamp: 1000 });
    assert.deepEqual(calls, []);

    context.onPos({ coords: { latitude: 42, longitude: -8, accuracy: 10 }, timestamp: 2000 });
    assert.deepEqual(calls, ['match', 'turn', 'offroute']);
});

test('recorded GPS points include heart rate only while the sensor reading is fresh', () => {
    const onPosStart = source.indexOf('function onPos(pos) {');
    const onPosEnd = source.indexOf('\n// ============================================================', onPosStart);
    assert.notEqual(onPosStart, -1);
    assert.notEqual(onPosEnd, -1);
    const onPosSource = source.slice(onPosStart, onPosEnd);

    function recordHeartRate(lastReadingAt, replayDuringPause = false) {
        const points = [];
        const visualStates = [];
        const now = Date.now();
        const context = vm.createContext({
            MAX_ACC_M: 30,
            GPS_MAX_ACC_M,
            GPS_MIN_STEP_M,
            MIN_STEP_M: 4,
            GPS_MAX_TRACK_GAP_MS,
            isRecording: true,
            isPaused: replayDuringPause,
            autoPaused: false,
            followedRoute: null,
            gpsLocationServiceDisabled: false,
            gpsLocationUnavailable: false,
            lastLat: null,
            lastLon: null,
            lastAccuracy: null,
            lastPositionAt: 0,
            lastCourseFix: null,
            lastPosSave: now,
            lastReliableGpsTimestamp: null,
            pendingGpsTrackBreak: false,
            currentBleSpeed: replayDuringPause ? 36 : null,
            currentBleSpeedAt: now,
            currentHr: 150,
            currentCadence: replayDuringPause ? 88 : null,
            currentPower: replayDuringPause ? 220 : null,
            sensorStates: {
                hr: { lastReadingAt },
                cadence: { lastCadenceAt: replayDuringPause ? now : 0 },
                power: { lastReadingAt: replayDuringPause ? now : 0 }
            },
            resumeBreak: false,
            lastAccepted: { ll: [42, -8], t: 1000 },
            lastElevationFix: null,
            points,
            totalDistance: 0,
            elev: { reset() {}, add() {} },
            document: { getElementById: () => null },
            localStorage: { setItem() {} },
            gpsSpeedFromFix: () => 0,
            resolveGpsSpeedKmh,
            preferredSpeedKmh: () => replayDuringPause ? 36 : 0,
            scheduleGpsVisualUpdate(state) { visualStates.push(state); },
            scheduleDraftSave() {},
            updateAutoPauseMovement() {},
            updateAutoPauseResume() {},
            dist: () => 10,
            publishMyLocation() {},
            isUsableAltitude: () => false
        });

        vm.runInContext(onPosSource, context);
        context.onPos({
            coords: { latitude: 42, longitude: -7.999, accuracy: 10, speed: 0 },
            timestamp: 2000,
            nativeReplayDuringPause: replayDuringPause
        });
        return { point: points[0], visualUpdates: visualStates.length };
    }

    const fresh = recordHeartRate(Date.now() - 1000);
    assert.equal(fresh.point[4], 150);
    assert.equal(fresh.visualUpdates, 1);
    const stale = recordHeartRate(Date.now() - 6000);
    assert.equal(stale.point[4], null);
    assert.equal(stale.visualUpdates, 1);

    const replay = recordHeartRate(Date.now(), true);
    assert.equal(replay.point[4], null);
    assert.equal(replay.point[6], 0);
    assert.equal(replay.point[7], null);
    assert.equal(replay.point[8], null);
});
