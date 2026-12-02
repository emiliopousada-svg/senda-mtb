const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
    bearingBetween,
    isUsableAltitude,
    gpsSpeedFromFix,
    resetGpsSpeedFix,
    GPS_ACTIVE_OPTIONS,
    GPS_FOLLOW_OPTIONS,
    GPS_LOW_POWER_OPTIONS,
    GPS_MAX_ACC_M,
    GPS_MIN_STEP_M,
    GPS_MAX_SPEED_MS,
    GPS_MAX_TRACK_GAP_MS
} = require('../app/gps.js');

const {
    buildSegments,
    autoPauseMovementThreshold,
    autoResumeMovementThreshold,
    isDraftRecoverable
} = require('../app/recording.js');

const gpsSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'gps.js'), 'utf8');
const recordingSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'recording.js'), 'utf8');

function recordingFinishContext({
    activityType = 'mtb',
    failingEffect,
    failDatabasePut = false,
    failSafetyCleanup = false
} = {}) {
    const calls = [];
    const savedRoutes = [];
    const context = vm.createContext({
        DB: {
            async put(route) {
                calls.push(['put', route]);
                if (failDatabasePut) throw new Error('storage full');
            },
            async kvDel() { calls.push(['clearDraft']); }
        },
        points: [
            [42.1, -8.6, 100, 1000, 120, null],
            [42.2, -8.7, 105, 2000, 122, null]
        ],
        totalDistance: 1,
        routeNameWithoutActivity: route => route.name,
        fmtDate: () => '2026-11-24',
        promptRequiredRouteName: async () => 'Test route',
        routePhotoProcessing: null,
        movingMs: 1000,
        segStart: null,
        draftStateVersion: 0,
        startedAt: '2026-11-24T10:00:00Z',
        isRecording: true,
        isPaused: false,
        recordingIndoor: false,
        recordingActivityType: activityType,
        recordingSensorSamples: [],
        elev: { gain: 10 },
        getRouteNickname: () => 'Rider',
        followedRoute: null,
        recordingPois: [],
        routeActivityPrefix: (type, indoor = false) => indoor ? 'Virtual · ' : ({
            mtb: '🚵 MTB · ',
            hiking: '🥾 Senderismo · ',
            road: '🚴 Carretera · ',
            horse: '🐎 Caballo · ',
            running: '🏃 Correr · '
        })[type] || '',
        fmtDur: () => '1 min',
        savedRoutes,
        toast: message => calls.push(['toast', message]),
        console: { warn: (...args) => calls.push(['warn', ...args]) },
        navigator: { vibrate: null },
        localStorage: { getItem: () => '0' },
        communityScheduleAutomaticSegmentEffortScan() {},
        garageRouteSaved: () => true,
        renderSavedRoutes() {
            calls.push(['renderSavedRoutes']);
            if (failingEffect === 'renderSavedRoutes') throw new Error('render failed');
        },
        refreshStats() {
            calls.push(['refreshStats']);
            if (failingEffect === 'refreshStats') throw new Error('stats failed');
        },
        syncRoutes() {
            calls.push(['syncRoutes']);
            if (failingEffect === 'syncRoutes') return Promise.reject(new Error('sync failed'));
        },
        safetyOnRecordingStopped: async () => {
            calls.push(['safetyStopped']);
            if (failSafetyCleanup) throw new Error('safety cleanup failed');
        },
        safetyRender: () => calls.push(['safetyRender']),
        refreshGpsMode: () => calls.push(['refreshGpsMode']),
        resetAutoPauseState: () => calls.push(['resetAutoPauseState']),
        stopTimers: () => calls.push(['stopTimers']),
        stopRideAdvisories: () => calls.push(['stopRideAdvisories']),
        releaseWake: () => calls.push(['releaseWake']),
        stopBgWatcher: () => calls.push(['stopBgWatcher']),
        removeMyLiveLocation: () => calls.push(['removeLiveLocation']),
        resetCadenceDisplay() {},
        setBtnState: state => calls.push(['button', state]),
        $: () => ({ textContent: '' }),
        clearDraft: async () => calls.push(['clearDraft']),
        saveDraft: () => calls.push(['saveDraft']),
        download: async () => {},
        routeToGpx: () => ''
    });
    const start = recordingSource.indexOf('async function finishRecording() {');
    const end = recordingSource.indexOf('\n// --- Borrador:', start);
    const breakStart = recordingSource.indexOf('function appendRecordingBreak() {');
    const breakEnd = recordingSource.indexOf('\nasync function prepareAppExit()', breakStart);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    assert.notEqual(breakStart, -1);
    assert.notEqual(breakEnd, -1);
    vm.runInContext(
        `${recordingSource.slice(breakStart, breakEnd)}\n${recordingSource.slice(start, end)}`,
        context
    );
    return { context, calls, savedRoutes };
}

function appExitPreparationContext({
    recording = true,
    paused = false,
    saveResult = true,
    liveLocationResult = true,
    stopError
} = {}) {
    const calls = [];
    const points = [[42.1, -8.6, 100, 1000, 120, null]];
    const context = vm.createContext({
        appExitInProgress: false,
        isRecording: recording,
        isPaused: paused,
        points,
        draftStateVersion: 0,
        autoPaused: false,
        segStart: 1000,
        movingMs: 2000,
        resetAutoPauseState() { calls.push('resetAutoPauseState'); },
        stopTimers() { calls.push('stopTimers'); },
        stopRideAdvisories() { calls.push('stopRideAdvisories'); },
        resetCadenceDisplay() { calls.push('resetCadenceDisplay'); },
        setBtnState(state) { calls.push(['setBtnState', state]); },
        $: () => ({ textContent: '' }),
        async releaseWake() { calls.push('releaseWake'); },
        async saveDraft() {
            calls.push('saveDraft');
            return saveResult;
        },
        async removeMyLiveLocation(options) {
            calls.push(['removeMyLiveLocation', options.waitForPendingPush]);
            return liveLocationResult;
        },
        stopGpsForAppExit() { calls.push('stopGpsForAppExit'); },
        async stopBgWatcher(options) {
            calls.push(['stopBgWatcher', options.resumeForegroundGps, options.throwOnError]);
            if (stopError) throw stopError;
        },
        console: { warn() {} }
    });
    const start = recordingSource.indexOf('async function prepareAppExit() {');
    const end = recordingSource.indexOf('\n// Empieza a recibir posiciones', start);
    const breakStart = recordingSource.indexOf('function appendRecordingBreak() {');
    const breakEnd = recordingSource.indexOf('\nasync function prepareAppExit()', breakStart);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    assert.notEqual(breakStart, -1);
    assert.notEqual(breakEnd, -1);
    vm.runInContext(
        `${recordingSource.slice(breakStart, breakEnd)}\n${recordingSource.slice(start, end)}\nglobalThis.prepareAppExit = prepareAppExit;`,
        context
    );
    context.cancelAppExitPreparation = () => { context.appExitInProgress = false; };
    return { context, calls };
}

function bgWatcherContext(backgroundGeolocation) {
    const calls = [];
    const context = vm.createContext({
        appExitInProgress: false,
        isRecording: false,
        isPaused: false,
        bgWatcherId: null,
        bgToken: 0,
        bgDeniedShown: false,
        bgStarting: false,
        bgStartPromise: null,
        bgFailureNotificationToken: null,
        bgStartPromises: new Set(),
        bgActive: false,
        bgWatcherRemovals: new Set(),
        bgWatcherCleanupIds: new Set(),
        recordingIndoor: false,
        window: {
            Capacitor: {
                isNativePlatform: () => true,
                Plugins: { BackgroundGeolocation: backgroundGeolocation }
            }
        },
        document: { visibilityState: 'hidden' },
        MAX_ACC_M: 30,
        clearBgWatcherRecovery() {},
        scheduleBgWatcherRecovery() {},
        clearTimeout() {},
        setTimeout() { return 1; },
        async ensureNotifPermission() {},
        clearGpsWatch() {},
        onPos() {},
        startGps() {},
        toast() {},
        console: { warn() {} }
    });
    const pluginStart = recordingSource.indexOf('function bgPlugin() {');
    const pluginEnd = recordingSource.indexOf('\nfunction removeBgWatcher', pluginStart);
    const removalStart = recordingSource.indexOf('function removeBgWatcher(bg, id) {');
    const removalEnd = recordingSource.indexOf('\nasync function ensureNotifPermission', removalStart);
    const handlerStart = recordingSource.indexOf('function handleBgWatcherError(my, bg, error) {');
    const start = recordingSource.indexOf('async function startBgWatcher() {');
    const stop = recordingSource.indexOf('\nasync function stopBgWatcher(', start);
    const stopEnd = recordingSource.indexOf('\nasync function prepareAppExit()', stop);
    assert.notEqual(pluginStart, -1);
    assert.notEqual(pluginEnd, -1);
    assert.notEqual(removalStart, -1);
    assert.notEqual(removalEnd, -1);
    assert.notEqual(handlerStart, -1);
    assert.notEqual(start, -1);
    assert.notEqual(stop, -1);
    assert.notEqual(stopEnd, -1);
    vm.runInContext([
        recordingSource.slice(pluginStart, pluginEnd),
        recordingSource.slice(removalStart, removalEnd),
        recordingSource.slice(handlerStart, start),
        recordingSource.slice(start, stop),
        recordingSource.slice(stop + 1, stopEnd),
        'globalThis.startBgWatcher = startBgWatcher; globalThis.stopBgWatcher = stopBgWatcher;'
    ].join('\n'), context);
    return { context, calls };
}

test('preparing app exit pauses and saves a recording before stopping both GPS watchers', async () => {
    const { context, calls } = appExitPreparationContext();

    await context.prepareAppExit();

    assert.equal(context.points.at(-1), null);
    assert.equal(context.draftStateVersion, 1);
    assert.equal(context.isPaused, true);
    assert.equal(context.segStart, null);
    assert.ok(context.movingMs >= 2000);
    assert.deepEqual(calls.map(call => Array.isArray(call) ? call[0] : call), [
        'stopGpsForAppExit',
        'resetCadenceDisplay',
        'resetAutoPauseState',
        'stopTimers',
        'stopRideAdvisories',
        'setBtnState',
        'releaseWake',
        'removeMyLiveLocation',
        'saveDraft',
        'stopBgWatcher'
    ]);
    assert.deepEqual(calls[5], ['setBtnState', 'paused']);
    assert.deepEqual(calls[7], ['removeMyLiveLocation', true]);
    assert.deepEqual(calls[9], ['stopBgWatcher', false, true]);
    assert.equal(context.appExitInProgress, true);
});

test('indoor recordings capture fresh sensor values in five-second samples', () => {
    let draftStateVersion = 0;
    const context = vm.createContext({
        Date: { now: () => 1000 },
        recordingIndoor: true,
        isRecording: true,
        isPaused: false,
        elapsedSec: () => 4,
        recordingSensorSamples: [],
        sensorStates: {
            hr: { lastReadingAt: 1000 },
            cadence: { lastCadenceAt: 1000 },
            speed: {},
            power: { lastReadingAt: 1000 }
        },
        currentHr: 140,
        currentCadence: 88,
        currentBleSpeed: 22,
        currentBleSpeedAt: 1000,
        currentPower: 210,
        draftStateVersion
    });
    const start = recordingSource.indexOf('function recordingCaptureSensorSample(');
    const end = recordingSource.indexOf('\nfunction totalSec()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.recordingCaptureSensorSample(1000);
    assert.equal(context.recordingSensorSamples.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(context.recordingSensorSamples[0])), {
        elapsedSec: 0,
        heartRateBpm: 140,
        cadenceRpm: 88,
        speedKmh: 22,
        powerWatts: 210
    });

    context.elapsedSec = () => 6;
    context.currentPower = 225;
    context.recordingCaptureSensorSample(1000);
    assert.equal(context.recordingSensorSamples.length, 2);
    assert.equal(context.recordingSensorSamples[1].elapsedSec, 5);

    context.isPaused = true;
    context.recordingCaptureSensorSample(1000);
    assert.equal(context.recordingSensorSamples.length, 2);
});

test('indoor wheel revolutions update distance, average speed, and the recoverable draft', () => {
    const elements = new Map([
        ['m-moving', { textContent: '' }],
        ['m-time', { textContent: '' }],
        ['m-avg-speed', { textContent: '' }],
        ['m-dist', { textContent: '' }]
    ]);
    let draftSaves = 0;
    const context = vm.createContext({
        recordingIndoor: true,
        isRecording: true,
        isPaused: false,
        totalDistance: 0,
        movingMs: 1800000,
        segStart: null,
        startedAt: '2026-11-24T10:00:00Z',
        fmtClock: value => String(value),
        $: id => elements.get(id),
        scheduleDraftSave() { draftSaves++; }
    });
    const start = recordingSource.indexOf('function elapsedSec() {');
    const end = recordingSource.indexOf('\nfunction startTimers()', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.recordingAddWheelRevolutions(300, 2100);

    assert.equal(context.totalDistance, 0.63);
    assert.equal(elements.get('m-dist').textContent, '0.63');
    assert.equal(elements.get('m-avg-speed').textContent, '1.3');
    assert.equal(draftSaves, 1);
});

test('indoor wheel movement resumes auto-pause but respects a manual pause', () => {
    let resumes = 0;
    const state = {
        recordingIndoor: true,
        isRecording: true,
        isPaused: true,
        autoPaused: true,
        autoPauseLastMovementAt: null,
        resumeRecording(automatic) {
            assert.equal(automatic, true);
            resumes++;
            state.isPaused = false;
        }
    };
    const context = vm.createContext(state);
    const start = recordingSource.indexOf('function recordingRegisterIndoorWheelMovement(');
    const end = recordingSource.indexOf('\nfunction startTimers()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(recordingSource.slice(start, end), context);

    assert.equal(context.recordingRegisterIndoorWheelMovement(1234), true);
    assert.equal(context.autoPauseLastMovementAt, 1234);
    assert.equal(resumes, 1);

    context.isPaused = true;
    context.autoPaused = false;
    assert.equal(context.recordingRegisterIndoorWheelMovement(2345), false);
    assert.equal(resumes, 1);
});

test('finishing an indoor activity saves distance and time without GPS points', async () => {
    const { context, calls, savedRoutes } = recordingFinishContext();
    context.recordingIndoor = true;
    context.points = [];
    context.totalDistance = 12.5;
    context.recordingSensorSamples = [{
        elapsedSec: 5,
        heartRateBpm: 142,
        cadenceRpm: 88,
        speedKmh: 22.4,
        powerWatts: 210
    }];

    await context.finishRecording();

    const saved = calls.find(([name]) => name === 'put')[1];
    assert.equal(saved.indoor, true);
    assert.equal(saved.distanceKm, 12.5);
    assert.equal(saved.name, 'Virtual · Test route');
    assert.equal(saved.hrAvg, 142);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.sensorSamples)), context.recordingSensorSamples);
    assert.deepEqual(Array.from(saved.points), []);
    assert.equal(savedRoutes.length, 1);
});

test('app exit does not stop GPS or close with an unsaved recording draft', async () => {
    const { context, calls } = appExitPreparationContext({ saveResult: false });

    await assert.rejects(context.prepareAppExit(), /borrador/);

    assert.ok(calls.includes('saveDraft'));
    assert.ok(calls.includes('stopGpsForAppExit'));
    assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'stopBgWatcher'), false);
    assert.equal(context.appExitInProgress, false);
});

test('a live-location removal failure saves the draft but keeps the app open', async () => {
    const { context, calls } = appExitPreparationContext({ liveLocationResult: false });

    await assert.rejects(context.prepareAppExit(), /ubicación en directo/);

    assert.ok(calls.includes('saveDraft'));
    assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'stopBgWatcher'), false);
    assert.equal(context.appExitInProgress, false);
});

test('app exit stops stale GPS services even when no recording is active', async () => {
    const { context, calls } = appExitPreparationContext({ recording: false });

    await context.prepareAppExit();

    assert.equal(calls.includes('saveDraft'), false);
    assert.deepEqual(calls, [
        'stopGpsForAppExit',
        ['stopBgWatcher', false, true]
    ]);
});

test('a failed background shutdown releases the exit gate', async () => {
    const { context } = appExitPreparationContext({ stopError: new Error('native removal failed') });

    await assert.rejects(context.prepareAppExit(), /native removal failed/);

    assert.equal(context.appExitInProgress, false);
});

test('recording cannot start or resume while app exit is in progress', async () => {
    const context = vm.createContext({
        appExitInProgress: true,
        isRecording: false,
        isPaused: true
    });
    const beginStart = recordingSource.indexOf('async function beginTracking(showToast, useGps = true) {');
    const beginEnd = recordingSource.indexOf('\nfunction elapsedSec()', beginStart);
    const startStart = recordingSource.indexOf('function startRecording(activityType, indoor = false) {');
    const startEnd = recordingSource.indexOf('\nfunction pauseRecording(', startStart);
    const resumeStart = recordingSource.indexOf('function resumeRecording(', startEnd);
    const resumeEnd = recordingSource.indexOf('\nconst MAP_RECORDING_HOLD_MS', resumeStart);
    assert.notEqual(beginStart, -1);
    assert.notEqual(beginEnd, -1);
    assert.notEqual(startStart, -1);
    assert.notEqual(startEnd, -1);
    assert.notEqual(resumeStart, -1);
    assert.notEqual(resumeEnd, -1);
    vm.runInContext([
        recordingSource.slice(beginStart, beginEnd),
        recordingSource.slice(startStart, startEnd),
        recordingSource.slice(resumeStart, resumeEnd)
    ].join('\n'), context);

    assert.equal(await context.beginTracking(false), false);
    assert.equal(context.startRecording('mtb'), false);
    assert.equal(context.resumeRecording(), false);
    assert.equal(context.isRecording, false);
    assert.equal(context.isPaused, true);
});

test('failed background watcher removal prevents app exit and retains its ID for retry', async () => {
    const { context } = bgWatcherContext({
        removeWatcher: async () => { throw new Error('native removal failed'); }
    });
    vm.runInContext('bgWatcherId = "watcher-1"; bgActive = true;', context);

    await assert.rejects(context.stopBgWatcher({
        resumeForegroundGps: false,
        throwOnError: true
    }), /native removal failed/);

    assert.equal(vm.runInContext('bgWatcherId', context), 'watcher-1');
});

test('a watcher pending cleanup is removed before a fresh background watcher replaces it', async () => {
    const calls = [];
    let removeAttempts = 0;
    const { context } = bgWatcherContext({
        async addWatcher() {
            calls.push('addWatcher');
            return 'watcher-2';
        },
        async removeWatcher({ id }) {
            calls.push(['removeWatcher', id]);
            removeAttempts++;
            if (removeAttempts === 1) throw new Error('native removal failed');
        }
    });
    vm.runInContext('bgWatcherId = "watcher-1"; bgActive = true;', context);
    await context.stopBgWatcher({ resumeForegroundGps: false });
    context.clearGpsWatch = () => calls.push('clearGpsWatch');

    assert.equal(context.bgWatcherId, 'watcher-1');
    assert.equal(context.bgWatcherCleanupIds.has('watcher-1'), true);
    assert.equal(await context.startBgWatcher(), true);

    assert.deepEqual(calls, [
        ['removeWatcher', 'watcher-1'],
        ['removeWatcher', 'watcher-1'],
        'addWatcher',
        'clearGpsWatch'
    ]);
    assert.equal(context.bgWatcherId, 'watcher-2');
});

test('background watcher startup is blocked while app exit is in progress', async () => {
    const calls = [];
    const { context } = bgWatcherContext({
        addWatcher() { calls.push('addWatcher'); }
    });
    context.appExitInProgress = true;

    assert.equal(await context.startBgWatcher(), false);
    assert.deepEqual(calls, []);
});

test('background watcher startup reuses an existing watcher before its first usable fix', async () => {
    const calls = [];
    const { context } = bgWatcherContext({
        addWatcher() { calls.push('addWatcher'); }
    });
    vm.runInContext('bgWatcherId = "watcher-1"; bgActive = false;', context);
    context.clearGpsWatch = () => calls.push('clearGpsWatch');

    assert.equal(await context.startBgWatcher(), true);
    assert.equal(context.bgActive, true);
    assert.deepEqual(calls, ['clearGpsWatch']);
});

test('a registered background watcher becomes active before its first GPS fix', async () => {
    const calls = [];
    const { context } = bgWatcherContext({
        async addWatcher() {
            calls.push('addWatcher');
            return 'watcher-1';
        }
    });
    context.clearGpsWatch = () => calls.push('clearGpsWatch');

    assert.equal(await context.startBgWatcher(), true);

    assert.equal(context.bgWatcherId, 'watcher-1');
    assert.equal(context.bgActive, true);
    assert.equal(context.bgStarting, false);
    assert.deepEqual(calls, ['addWatcher', 'clearGpsWatch']);
});

test('background GPS disables the distance filter during recording but keeps it for route following', async () => {
    const options = [];
    const { context: recordingContext } = bgWatcherContext({
        async addWatcher(settings) { options.push(settings); return 'recording-watcher'; }
    });
    recordingContext.isRecording = true;
    await recordingContext.startBgWatcher();

    assert.equal(options[0].distanceFilter, 0);

    const { context: followingContext } = bgWatcherContext({
        async addWatcher(settings) { options.push(settings); return 'following-watcher'; }
    });
    await followingContext.startBgWatcher();

    assert.equal(options[1].distanceFilter, 6);
});

test('background watcher failure while recording hidden sends a local notification', async () => {
    const { context } = bgWatcherContext({ async removeWatcher() {} });
    const notifications = [];
    context.isRecording = true;
    context.bgToken = 7;
    context.bgWatcherId = 'watcher-1';
    context.window.Capacitor.Plugins.LocalNotifications = {
        async checkPermissions() { return { display: 'granted' }; },
        async schedule(value) { notifications.push(value); }
    };

    context.handleBgWatcherError(
        7,
        context.window.Capacitor.Plugins.BackgroundGeolocation,
        new Error('location provider stopped')
    );
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(notifications.length, 1);
    assert.match(notifications[0].notifications[0].body, /GPS en segundo plano ha fallado/);
});

test('background watcher failure keeps foreground GPS active and schedules recovery', () => {
    const { context } = bgWatcherContext({ async removeWatcher() {} });
    const calls = [];
    context.isRecording = true;
    context.document.visibilityState = 'visible';
    context.bgToken = 7;
    context.bgWatcherId = 'watcher-1';
    context.startGps = () => calls.push('startGps');
    context.scheduleBgWatcherRecovery = () => calls.push('scheduleRecovery');
    context.toast = () => {};

    context.handleBgWatcherError(
        7,
        context.window.Capacitor.Plugins.BackgroundGeolocation,
        new Error('location provider stopped')
    );

    assert.deepEqual(calls, ['startGps', 'scheduleRecovery']);
});

test('stale background GPS notification is skipped after recording resumes or app becomes visible', async () => {
    let resolvePermission;
    const notifications = [];
    const { context } = bgWatcherContext({ async removeWatcher() {} });
    context.isRecording = true;
    context.bgToken = 7;
    context.bgWatcherId = 'watcher-1';
    context.window.Capacitor.Plugins.LocalNotifications = {
        checkPermissions() {
            return new Promise(resolve => { resolvePermission = resolve; });
        },
        async schedule(value) { notifications.push(value); }
    };

    context.handleBgWatcherError(
        7,
        context.window.Capacitor.Plugins.BackgroundGeolocation,
        new Error('location provider stopped')
    );
    await new Promise(resolve => setImmediate(resolve));
    context.document.visibilityState = 'visible';
    resolvePermission({ display: 'granted' });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(notifications, []);
});

test('resuming waits for a paused watcher removal and retains the ID after a delayed failure', async () => {
    let rejectFirstRemoval;
    let removeAttempts = 0;
    let addAttempts = 0;
    const calls = [];
    const { context } = bgWatcherContext({
        addWatcher() {
            addAttempts++;
            return Promise.resolve('watcher-2');
        },
        removeWatcher({ id }) {
            calls.push(['removeWatcher', id]);
            removeAttempts++;
            if (removeAttempts === 1) {
                return new Promise((resolve, reject) => { rejectFirstRemoval = reject; });
            }
            return Promise.resolve();
        }
    });
    vm.runInContext('bgWatcherId = "watcher-1"; bgActive = true;', context);

    const stopping = context.stopBgWatcher({ resumeForegroundGps: false });
    await new Promise(resolve => setImmediate(resolve));
    const starting = context.startBgWatcher();
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(calls, [['removeWatcher', 'watcher-1']]);
    assert.equal(addAttempts, 0);

    rejectFirstRemoval(new Error('delayed removal failure'));
    assert.equal(await starting, false);
    await stopping;
    assert.equal(vm.runInContext('bgWatcherId', context), 'watcher-1');

    await context.stopBgWatcher({ resumeForegroundGps: false, throwOnError: true });

    assert.deepEqual(calls, [
        ['removeWatcher', 'watcher-1'],
        ['removeWatcher', 'watcher-1']
    ]);
    assert.equal(addAttempts, 0);
    assert.equal(vm.runInContext('bgWatcherId', context), null);
});

test('stopping an active background watcher waits for native removal', async () => {
    let resolveRemoval;
    const calls = [];
    const { context } = bgWatcherContext({
        removeWatcher({ id }) {
            calls.push(['removeWatcher', id]);
            return new Promise(resolve => { resolveRemoval = resolve; });
        }
    });
    vm.runInContext('bgWatcherId = "watcher-1"; bgActive = true;', context);

    let stopped = false;
    const stopping = context.stopBgWatcher({
        resumeForegroundGps: false,
        throwOnError: true
    }).then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(calls, [['removeWatcher', 'watcher-1']]);
    assert.equal(stopped, false);

    resolveRemoval();
    await stopping;
    assert.equal(stopped, true);
});

test('app exit clears foreground GPS watch and retry timer', () => {
    const calls = [];
    const context = vm.createContext({
        gpsCallbackToken: 0,
        gpsAppExitPrepared: false,
        gpsWatchId: 7,
        gpsRetryTimer: 9,
        navigator: {
            geolocation: {
                clearWatch(id) { calls.push(['clearWatch', id]); }
            }
        },
        clearTimeout(id) { calls.push(['clearTimeout', id]); }
    });
    const start = gpsSource.indexOf('function clearGpsWatch() {');
    const end = gpsSource.indexOf('\nfunction scheduleGpsRetry()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${gpsSource.slice(start, end)}\nglobalThis.stopGpsForAppExit = stopGpsForAppExit;`,
        context
    );

    context.stopGpsForAppExit();

    assert.deepEqual(calls, [['clearWatch', 7], ['clearTimeout', 9]]);
    assert.equal(vm.runInContext('gpsWatchId', context), null);
    assert.equal(vm.runInContext('gpsRetryTimer', context), null);
});

test('app exit invalidates pending one-shot GPS callbacks before they can retry', () => {
    const callbacks = {};
    let retryCount = 0;
    const context = vm.createContext({
        gpsCallbackToken: 0,
        gpsAppExitPrepared: false,
        gpsWatchId: null,
        gpsOneShotPending: false,
        gpsRetryTimer: null,
        gpsRetryDelay: 2000,
        gpsPermissionDenied: false,
        gpsPermissionNoticeShown: false,
        bgActive: false,
        navigator: {
            geolocation: {
                getCurrentPosition(success, error) {
                    callbacks.success = success;
                    callbacks.error = error;
                }
            }
        },
        clearTimeout() {},
        setTimeout() { retryCount++; return 1; },
        onPos() {},
        toast() {},
        console: { warn() {} }
    });
    const start = gpsSource.indexOf('function clearGpsWatch() {');
    const end = gpsSource.indexOf('\nfunction startGps(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${gpsSource.slice(start, end)}\nglobalThis.requestCurrentGpsFix = requestCurrentGpsFix; globalThis.stopGpsForAppExit = stopGpsForAppExit;`,
        context
    );

    context.requestCurrentGpsFix();
    assert.equal(context.gpsOneShotPending, true);
    context.stopGpsForAppExit();
    callbacks.error({ code: 2 });

    assert.equal(context.gpsOneShotPending, false);
    assert.equal(retryCount, 0);
    assert.equal(context.gpsAppExitPrepared, true);
});

test('stopping during watcher startup waits until the newly added watcher is removed', async () => {
    let resolveAdd;
    let resolveRemoval;
    let notifyAdd;
    const calls = [];
    const addCalled = new Promise(resolve => { notifyAdd = resolve; });
    const { context } = bgWatcherContext({
        addWatcher() {
            calls.push('addWatcher');
            notifyAdd();
            return new Promise(resolve => { resolveAdd = resolve; });
        },
        removeWatcher({ id }) {
            calls.push(['removeWatcher', id]);
            return new Promise(resolve => { resolveRemoval = resolve; });
        }
    });

    const starting = context.startBgWatcher();
    await addCalled;
    const stopping = context.stopBgWatcher({
        resumeForegroundGps: false,
        throwOnError: true
    });
    resolveAdd('watcher-2');
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(calls, ['addWatcher', ['removeWatcher', 'watcher-2']]);
    let stopped = false;
    stopping.then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(stopped, false);

    resolveRemoval();
    assert.equal(await starting, false);
    await stopping;
    assert.equal(stopped, true);
});

function draftRestoreContext(draft, chunks = [], modalResult = true) {
    const calls = [];
    const context = vm.createContext({
        ACTIVITY_TYPES: { mtb: {}, hiking: {}, road: {}, horse: {}, running: {} },
        DRAFT_POINTS_CHUNK_SIZE: 500,
        clearBgWatcherRecovery() {},
        DB: {
            async kvGet(key) {
                calls.push(['get', key]);
                return draft;
            },
            async kvGetDraftPointChunks() { return chunks; }
        },
        async clearDraft() { calls.push(['delete', 'draft']); },
        async modal() {
            calls.push(['modal']);
            return modalResult;
        }
    });
    const start = recordingSource.indexOf('function isDraftRecoverable(d) {');
    const end = recordingSource.indexOf('\nif (typeof document', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.maybeRestoreDraft = maybeRestoreDraft; globalThis.hydrateDraft = hydrateDraft;`,
        context
    );
    return { context, calls };
}

function draftSaveContext(initialPoints, sensorSamples = [], saveDraftWrite = null) {
    const writes = [];
    const context = vm.createContext({
        DRAFT_POINTS_CHUNK_SIZE: 500,
        clearBgWatcherRecovery() {},
        DB: {
            kvSaveDraft(draft, chunks) {
                writes.push({ draft, chunks });
                if (saveDraftWrite) return saveDraftWrite(draft, chunks, writes.length);
            }
        },
        Date,
        clearTimeout() {},
        console: { warn() {} },
        isRecording: true,
        points: initialPoints,
        totalDistance: 1,
        movingMs: 1000,
        segStart: null,
        startedAt: '2026-11-24T10:00:00Z',
        recordingActivityType: 'mtb',
        recordingIndoor: false,
        recordingPois: [],
        recordingSensorSamples: sensorSamples,
        draftSaveTimer: null,
        draftSaveMaxWaitTimer: null,
        draftSavePromise: null,
        pendingDraft: null,
        draftSessionId: 0,
        draftStateVersion: 1,
        draftRevision: 0,
        draftSavedRevision: 0,
        draftSavedPointCount: 0,
        resetAutoPauseState() {},
        resetSensorRecordingBaselines() {},
        makeElevTracker() { return {}; },
        followedRoute: null,
        showRoutePoisOnMap() {}
    });
    const resetStart = recordingSource.indexOf('function resetRecordingState() {');
    const resetEnd = recordingSource.indexOf('\nfunction resetCadenceDisplay()', resetStart);
    const start = recordingSource.indexOf('function draftMovingMs() {');
    const end = recordingSource.indexOf('\nasync function clearDraft()', start);
    assert.notEqual(resetStart, -1);
    assert.notEqual(resetEnd, -1);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(resetStart, resetEnd)}\n${recordingSource.slice(start, end)}\nglobalThis.saveDraft = saveDraft;`,
        context
    );
    return { context, writes };
}

function recordingWakeContext(nativeKeepAwakeResult = true) {
    const calls = [];
    const context = vm.createContext({
        async screenSetRecordingKeepAwake(enabled) {
            calls.push(['native', enabled]);
            return nativeKeepAwakeResult;
        },
        screenReleaseWakeLock() { calls.push(['releaseWebWakeLock']); },
        async screenEnsureAwake(allowNativeFallback) { calls.push(['ensureAwake', allowNativeFallback]); },
        navigator: {}
    });
    const start = recordingSource.indexOf('async function acquireWake() {');
    const end = recordingSource.indexOf('\n// ---- GPS en segundo plano', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.acquireWake = acquireWake; globalThis.releaseWake = releaseWake;`,
        context
    );
    return { context, calls };
}

function recordingHoldContext() {
    const listeners = new Map();
    const classes = new Set();
    const timers = new Map();
    let nextTimerId = 1;
    const button = {
        disabled: false,
        classList: {
            add(name) { classes.add(name); },
            remove(name) { classes.delete(name); },
            contains(name) { return classes.has(name); }
        },
        addEventListener(type, handler, options) {
            const entries = listeners.get(type) || [];
            entries.push({ handler, capture: options === true || Boolean(options && options.capture) });
            listeners.set(type, entries);
        },
        setPointerCapture(pointerId) { this.capturedPointerId = pointerId; },
        dispatch(type, values = {}) {
            const event = {
                type,
                pointerId: 1,
                button: 0,
                clientX: 0,
                clientY: 0,
                key: '',
                repeat: false,
                isPrimary: true,
                detail: 1,
                isTrusted: true,
                defaultPrevented: false,
                immediatePropagationStopped: false,
                preventDefault() { this.defaultPrevented = true; },
                stopImmediatePropagation() { this.immediatePropagationStopped = true; },
                ...values
            };
            const entries = [...(listeners.get(type) || [])].sort((a, b) => Number(b.capture) - Number(a.capture));
            for (const { handler } of entries) {
                handler.call(this, event);
                if (event.immediatePropagationStopped) break;
            }
            return event;
        },
        click() { this.dispatch('click', { detail: 0, isTrusted: false }); }
    };
    const context = vm.createContext({
        window: {
            setTimeout(callback, delay) {
                const id = nextTimerId++;
                timers.set(id, { callback, delay });
                return id;
            },
            clearTimeout(id) { timers.delete(id); }
        }
    });
    const start = recordingSource.indexOf('const MAP_RECORDING_HOLD_MS = 1000;');
    const end = recordingSource.indexOf('\nif (typeof btnStart', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.bindMapRecordingHold = bindMapRecordingHold;`,
        context
    );
    context.bindMapRecordingHold(button);
    const activations = { count: 0 };
    button.addEventListener('click', () => { activations.count++; });
    return { button, timers, activations };
}

function activitySelectionContext(lastActivityType = null, gpsReady = true) {
    class Element {
        constructor() {
            this.children = [];
            this.dataset = {};
            this.attributes = {};
            this.listeners = new Map();
            this.open = false;
        }
        addEventListener(type, handler) {
            const handlers = this.listeners.get(type) || [];
            handlers.push(handler);
            this.listeners.set(type, handlers);
        }
        async trigger(type, event = {}) {
            return Promise.all((this.listeners.get(type) || []).map(handler => handler.call(this, event)));
        }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        setAttribute(name, value) { this.attributes[name] = String(value); }
        querySelectorAll(selector) {
            if (selector === 'button[data-activity-type]') return this.children.filter(child => child.dataset.activityType);
            if (selector === 'button[data-recording-mode="indoor"]') return this.children.filter(child => child.dataset.recordingMode === 'indoor');
            return [];
        }
        contains(element) { return this.children.includes(element); }
        closest(selector) {
            if (selector === 'button[data-activity-type]' && this.dataset.activityType) return this;
            if (selector === 'button[data-recording-mode="indoor"]' && this.dataset.recordingMode) return this;
            return null;
        }
        showModal() { this.open = true; }
        close() { this.open = false; }
    }

    const elements = Object.fromEntries([
        'activity-type-options',
        'activity-type-dialog',
        'activity-type-close',
        'activity-type-cancel',
        'activity-type-start',
        'btn-start'
    ].map(id => [id, new Element()]));
    const calls = [];
    const storageCalls = [];
    const context = vm.createContext({
        ACTIVITY_TYPES: {
            mtb: { label: 'MTB', icon: '🚵' },
            hiking: { label: 'Senderismo', icon: '🥾' },
            road: { label: 'Carretera', icon: '🚴' },
            horse: { label: 'Caballo', icon: '🐎' },
            running: { label: 'Correr', icon: '🏃' }
        },
        btnStart: elements['btn-start'],
        bindMapRecordingHold() {},
        gpsPrepareForRecording: async () => {
            calls.push(['gpsPrepareForRecording']);
            return gpsReady;
        },
        startRecording: (activityType, indoor) => calls.push(['startRecording', activityType, indoor]),
        pauseRecording: () => calls.push(['pauseRecording']),
        resumeRecording: () => calls.push(['resumeRecording']),
        isRecording: false,
        isPaused: false,
        $: id => elements[id],
        document: { createElement: () => new Element() },
        localStorage: {
            getItem(key) {
                storageCalls.push(['getItem', key]);
                return key === 'mtb_pro_last_activity_type' ? lastActivityType : null;
            },
            setItem(key, value) { storageCalls.push(['setItem', key, value]); }
        },
        console: { error() {} }
    });
    const start = recordingSource.indexOf('const LAST_RECORDING_ACTIVITY_TYPE_KEY =');
    const end = recordingSource.indexOf('\nif (typeof btnStop', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext([
        recordingSource.slice(start, end),
        'globalThis.testReadLastRecordingActivityType = readLastRecordingActivityType;',
        'globalThis.testRememberLastRecordingActivityType = rememberLastRecordingActivityType;'
    ].join('\n'), context);
    return { context, elements, calls, storageCalls };
}

for (const failingEffect of ['renderSavedRoutes', 'refreshStats', 'syncRoutes']) {
    test(`finishing a saved route still clears recording state if ${failingEffect} fails`, async () => {
        const { context, calls, savedRoutes } = recordingFinishContext({ failingEffect });

        await assert.doesNotReject(context.finishRecording());
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(savedRoutes.length, 1);
        assert.equal(context.isRecording, false);
        assert.equal(context.isPaused, false);
        assert.ok(calls.some(([name]) => name === 'stopBgWatcher'));
        assert.ok(calls.some(([name]) => name === 'clearDraft'));
        assert.ok(calls.some(([name, value]) => name === 'button' && value === 'idle'));
        assert.ok(calls.some(([name]) => name === 'warn'));
    });
}

test('a cleanup error does not prevent clearing the draft after saving', async () => {
    const { context, calls } = recordingFinishContext({ failSafetyCleanup: true });

    await assert.doesNotReject(context.finishRecording());

    assert.equal(context.isRecording, false);
    assert.equal(context.isPaused, false);
    assert.ok(calls.some(([name]) => name === 'clearDraft'));
    assert.ok(calls.some(([name, value]) => name === 'button' && value === 'idle'));
    assert.ok(calls.some(([name]) => name === 'warn'));
});

test('finishing a saved recording disconnects its sensors after recording stops', async () => {
    const { context } = recordingFinishContext();
    let recordingStateAtDisconnect;
    context.sensorsDisconnectForIdle = async () => {
        recordingStateAtDisconnect = context.isRecording;
    };

    await context.finishRecording();

    assert.equal(recordingStateAtDisconnect, false);
});

test('a failed route save keeps its sensors connected for a retry', async () => {
    const { context } = recordingFinishContext({ failDatabasePut: true });
    let disconnected = false;
    context.sensorsDisconnectForIdle = async () => {
        disconnected = true;
    };

    await context.finishRecording();

    assert.equal(context.isRecording, true);
    assert.equal(disconnected, false);
});

test('a storage failure preserves the paused recording and draft for retry', async () => {
    const { context, calls, savedRoutes } = recordingFinishContext({ failDatabasePut: true });

    await assert.doesNotReject(context.finishRecording());

    assert.equal(savedRoutes.length, 0);
    assert.equal(context.isRecording, true);
    assert.equal(context.isPaused, true);
    assert.ok(calls.some(([name]) => name === 'saveDraft'));
    assert.equal(calls.some(([name]) => name === 'clearDraft'), false);
});

test('saved routes keep the selected activity type and matching name prefix', async () => {
    const activities = [
        ['mtb', '🚵 MTB · '],
        ['hiking', '🥾 Senderismo · '],
        ['road', '🚴 Carretera · '],
        ['horse', '🐎 Caballo · '],
        ['running', '🏃 Correr · ']
    ];

    for (const [activityType, prefix] of activities) {
        const { context, calls, savedRoutes } = recordingFinishContext({ activityType });
        await context.finishRecording();

        const persistedRoute = calls.find(([name]) => name === 'put')[1];
        assert.equal(persistedRoute.activityType, activityType);
        assert.equal(persistedRoute.name, `${prefix}Test route`);
        assert.equal(savedRoutes[0].activityType, activityType);
    }
});

test('finishing an active recording does not persist an unnecessary trailing separator', async () => {
    const { context, savedRoutes } = recordingFinishContext();

    await context.finishRecording();

    assert.equal(savedRoutes.length, 1);
    assert.ok(Array.isArray(savedRoutes[0].points.at(-1)));
});

test('finishing a recovered GPS draft trims its trailing separator before saving', async () => {
    const { context, calls } = recordingFinishContext();
    context.points.push(null);
    context.isPaused = true;

    await context.finishRecording();

    const persistedRoute = calls.find(([name]) => name === 'put')[1];
    assert.equal(persistedRoute.points.length, 2);
    assert.ok(Array.isArray(persistedRoute.points.at(-1)));
});

test('isDraftRecoverable validates raw draft objects before user recovery prompt', () => {
    assert.equal(isDraftRecoverable(null), false);
    assert.equal(isDraftRecoverable(undefined), false);
    assert.equal(isDraftRecoverable({}), false);
    assert.equal(isDraftRecoverable({ points: [] }), false);
    assert.equal(isDraftRecoverable({ points: [], indoor: true }), true);
    assert.equal(isDraftRecoverable({
        points: [],
        indoor: true,
        sensorSamples: [{ elapsedSec: 5, powerWatts: 210 }]
    }), true);
    assert.equal(isDraftRecoverable({
        points: [],
        indoor: true,
        sensorSamples: [{ elapsedSec: -1, powerWatts: 210 }]
    }), false);
    assert.equal(isDraftRecoverable({ points: [], indoor: true, totalDistance: -1 }), false);
    assert.equal(isDraftRecoverable({ points: 'not an array' }), false);
    assert.equal(isDraftRecoverable({ points: [[NaN, -8.6]] }), false);
    assert.equal(isDraftRecoverable({ points: [[42.1, null]] }), false);
    for (const totalDistance of ['12.5', 'corrupt', {}, -1, NaN, Infinity]) {
        assert.equal(isDraftRecoverable({
            totalDistance,
            points: [[42.1, -8.6]]
        }), false);
    }
    assert.equal(isDraftRecoverable({ points: [[42.1, -8.6]] }), true);
    assert.equal(isDraftRecoverable({ totalDistance: null, points: [[42.1, -8.6]] }), true);
    assert.equal(isDraftRecoverable({
        points: [[42.1, -8.6], null, [42.2, -8.7]]
    }), true);
    assert.equal(isDraftRecoverable({ points: [null] }), false);
    assert.equal(isDraftRecoverable({ points: [[42.1, -8.6], undefined] }), false);
    assert.equal(isDraftRecoverable({
        startedAt: '2026-11-16T10:00:00Z',
        totalDistance: 12.5,
        points: [
            [42.235, -8.725, 120, 1700000000000, 145, null],
            [42.236, -8.726, 125, 1700000005000, 148, null]
        ]
    }), true);
});

test('a draft with corrupt distance is discarded before prompting or restoring', async () => {
    const { context, calls } = draftRestoreContext({
        totalDistance: 'corrupt',
        points: [[42.1, -8.6]]
    });

    await assert.doesNotReject(context.maybeRestoreDraft());

    assert.deepEqual(calls, [['get', 'draft'], ['delete', 'draft']]);
});

test('a GPS draft with pause separators remains recoverable', async () => {
    const { context, calls } = draftRestoreContext({
        points: [[42.1, -8.6, 100, 1000], null, [42.2, -8.7, 110, 2000]]
    });
    context.restoreDraft = draft => calls.push(['restore', draft.points.length]);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['modal'], ['restore', 3]]);
});

test('a draft from an unsupported activity is preserved unless deletion is confirmed', async () => {
    const { context, calls } = draftRestoreContext({
        activityType: 'retired',
        points: [[null, null, null, 1700000000000, 140, null, 20, 80, 210]]
    }, [], false);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['modal']]);
});

test('restoring a GPS draft splits the rendered track at null separators', () => {
    let renderedSegments;
    const context = vm.createContext({
        ACTIVITY_TYPES: { mtb: {} },
        points: [],
        routePolylines: [],
        following: false,
        draftSavedPointCount: 0,
        recordingPois: [],
        followedRoute: null,
        resetRecordingState() {},
        routePoiCoordinatesValid: () => true,
        showRoutePoisOnMap() {},
        activityTypeFromName: () => null,
        elev: { reset() {}, add() {}, gain: 0 },
        $: () => ({ textContent: '' }),
        fmtClock: () => '00:00',
        totalSec: () => 0,
        resetCadenceDisplay() {},
        setBtnState() {},
        toast() {},
        map: { fitBounds() {} },
        L: { latLngBounds: () => ({ extend() {}, isValid: () => false }) },
        renderRecordingSegments(segments) { renderedSegments = segments; },
        updateCenterBtn() {}
    });
    const start = recordingSource.indexOf('function buildSegments(pts) {');
    const end = recordingSource.indexOf('\nfunction isDraftRecoverable(d)', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.testRestoreDraft = restoreDraft;`,
        context
    );

    context.testRestoreDraft({
        activityType: 'mtb',
        points: [
            [42.1, -8.6, 100, 1000],
            null,
            [42.2, -8.7, 110, 2000]
        ]
    });

    assert.deepEqual(JSON.parse(JSON.stringify(renderedSegments)), [
        [[42.1, -8.6]],
        [[42.2, -8.7]]
    ]);
});

test('draft autosaves persist only new point chunks and small metadata', async () => {
    const points = Array.from({ length: 600 }, (_, index) => [42, -8, null, index, null]);
    const { context, writes } = draftSaveContext(points);

    await context.saveDraft();
    assert.equal(writes[0].draft.format, 2);
    assert.equal('points' in writes[0].draft, false);
    assert.deepEqual(Array.from(writes[0].chunks, chunk => chunk.points.length), [500, 100]);

    context.points.push([42, -8, null, 600, null], [42, -8, null, 601, null]);
    context.draftStateVersion++;
    await context.saveDraft();
    assert.deepEqual(
        Array.from(writes[1].chunks, chunk => [chunk.index, chunk.points.length]),
        [[1, 102]]
    );

    context.movingMs += 1000;
    await context.saveDraft();
    assert.equal(writes[2].chunks.length, 0);
});

test('a draft write completing after reset cannot advance the new session chunk pointer', async () => {
    let finishFirstWrite;
    const oldPoints = Array.from({ length: 501 }, (_, index) => [42, -8, null, index, null]);
    const { context, writes } = draftSaveContext(oldPoints, [], (_draft, _chunks, writeNumber) => {
        if (writeNumber === 1) return new Promise(resolve => { finishFirstWrite = resolve; });
    });

    const previousSave = context.saveDraft();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].draft.pointCount, 501);

    context.resetRecordingState();
    context.points = [[43, -9, null, 1, null], [43.1, -9.1, null, 2, null]];
    context.startedAt = '2026-12-02T09:00:00Z';
    const currentSave = context.saveDraft();
    assert.equal(writes.length, 1);

    finishFirstWrite();
    await Promise.all([previousSave, currentSave]);

    assert.equal(writes.length, 2);
    assert.equal(writes[1].draft.pointCount, 2);
    assert.deepEqual(
        Array.from(writes[1].chunks, chunk => [chunk.index, chunk.points.length]),
        [[0, 2]]
    );
    assert.equal(context.draftSavedPointCount, 2);
    assert.equal(context.draftSavedRevision, 1);
});

test('draft snapshots preserve and isolate virtual sensor samples', async () => {
    const samples = [{ elapsedSec: 5, heartRateBpm: 140, powerWatts: 210 }];
    const { context, writes } = draftSaveContext([], samples);

    await context.saveDraft();
    samples[0].powerWatts = 300;

    assert.deepEqual(JSON.parse(JSON.stringify(writes[0].draft.sensorSamples)), [
        { elapsedSec: 5, heartRateBpm: 140, powerWatts: 210 }
    ]);
});

test('chunked draft hydration validates and combines contiguous point chunks', async () => {
    const { context } = draftRestoreContext({
        format: 2,
        pointCount: 3,
        pointChunkCount: 1,
        totalDistance: 0.1
    }, [{
        index: 0,
        points: [[42, -8], [42.1, -8.1], [42.2, -8.2]]
    }]);

    const draft = await context.hydrateDraft({
        format: 2,
        pointCount: 3,
        pointChunkCount: 1,
        totalDistance: 0.1
    });
    assert.equal(draft.points.length, 3);

    const corrupt = await context.hydrateDraft({
        format: 2,
        pointCount: 3,
        pointChunkCount: 2,
        totalDistance: 0.1
    });
    assert.equal(corrupt, null);
});

test('recording acquires native screen-on state and releases it on pause or finish', async () => {
    const { context, calls } = recordingWakeContext();

    await context.acquireWake();
    await context.releaseWake();

    assert.deepEqual(calls, [
        ['native', true],
        ['native', false],
        ['releaseWebWakeLock']
    ]);
});

test('recording falls back to the web wake lock when native screen-on fails', async () => {
    const { context, calls } = recordingWakeContext(false);

    await context.acquireWake();

    assert.deepEqual(calls, [
        ['native', true],
        ['ensureAwake', true]
    ]);
});

test('map recording tap is canceled before the one-second hold completes', () => {
    const { button, timers, activations } = recordingHoldContext();
    button.dispatch('pointerdown', { pointerId: 7 });

    assert.deepEqual([...timers.values()].map(timer => timer.delay), [1000]);
    button.dispatch('pointerup', { pointerId: 7 });
    const click = button.dispatch('click', { detail: 1 });

    assert.equal(timers.size, 0);
    assert.equal(activations.count, 0);
    assert.equal(click.defaultPrevented, true);
});

test('map recording hold cancels when the pointer moves away from the button', () => {
    const { button, timers, activations } = recordingHoldContext();
    button.dispatch('pointerdown', { pointerId: 5, clientX: 10, clientY: 10 });
    button.dispatch('pointermove', { pointerId: 5, clientX: 60, clientY: 10 });

    assert.equal(timers.size, 0);
    assert.equal(activations.count, 0);
});

test('map recording action activates once after a full hold and ignores pointer release click', () => {
    const { button, timers, activations } = recordingHoldContext();
    button.dispatch('pointerdown', { pointerId: 3 });
    const [timerId, timer] = [...timers.entries()][0];
    assert.equal(timer.delay, 1000);

    timers.delete(timerId);
    timer.callback();
    button.dispatch('pointerup', { pointerId: 3 });
    const click = button.dispatch('click', { detail: 1 });

    assert.equal(activations.count, 1);
    assert.equal(click.defaultPrevented, true);
});

test('map recording hold supports keyboard input and leaves programmatic clicks available', () => {
    const { button, timers, activations } = recordingHoldContext();
    button.click();
    assert.equal(activations.count, 1);

    const keydown = button.dispatch('keydown', { key: 'Enter' });
    assert.equal(keydown.defaultPrevented, true);
    const [timerId, timer] = [...timers.entries()].find(([, value]) => value.delay === 1000);
    timers.delete(timerId);
    timer.callback();
    button.dispatch('keyup', { key: 'Enter' });
    const keyboardClick = button.dispatch('click', { detail: 0 });

    assert.equal(activations.count, 2);
    assert.equal(keyboardClick.defaultPrevented, true);
});

test('activity choice shows the supported types and starts only the confirmed selection', async () => {
    const { elements, calls } = activitySelectionContext();
    const options = elements['activity-type-options'];
    const dialog = elements['activity-type-dialog'];

    await elements['btn-start'].trigger('click');

    assert.equal(dialog.open, true);
    assert.deepEqual(options.children.slice(0, -1).map(option => option.dataset.activityType), ['mtb', 'hiking', 'road', 'horse', 'running']);
    assert.ok(options.children.every(option => option.children[0].children[0].src.startsWith('app/activity-icons/')));
    const indoorOption = options.children[options.children.length - 1];
    assert.equal(indoorOption.dataset.recordingMode, 'indoor');
    assert.equal(indoorOption.attributes['aria-pressed'], 'false');
    const mountainBike = options.children[0];
    assert.equal(mountainBike.attributes['aria-pressed'], 'true');
    assert.deepEqual(calls, []);

    const road = options.children.find(option => option.dataset.activityType === 'road');
    await options.trigger('click', { target: road });
    assert.equal(road.attributes['aria-pressed'], 'true');
    assert.equal(mountainBike.attributes['aria-pressed'], 'false');
    assert.equal(indoorOption.attributes['aria-pressed'], 'false');
    assert.deepEqual(calls, []);

    await elements['activity-type-start'].trigger('click');

    assert.equal(dialog.open, false);
    assert.deepEqual(calls, [
        ['gpsPrepareForRecording'],
        ['startRecording', 'road', false]
    ]);
});

test('indoor mode is independent and deselects the previous activity', async () => {
    const { elements, calls } = activitySelectionContext();
    await elements['btn-start'].trigger('click');
    const options = elements['activity-type-options'];
    const road = options.children.find(option => option.dataset.activityType === 'road');
    const indoorOption = options.children.find(option => option.dataset.recordingMode === 'indoor');
    await options.trigger('click', { target: road });
    await options.trigger('click', { target: indoorOption });

    assert.equal(road.attributes['aria-pressed'], 'false');
    assert.equal(indoorOption.attributes['aria-pressed'], 'true');

    await elements['activity-type-start'].trigger('click');

    assert.deepEqual(calls, [
        ['startRecording', 'mtb', true]
    ]);
});

test('selecting an activity deselects indoor', async () => {
    const { elements, calls } = activitySelectionContext();
    await elements['btn-start'].trigger('click');
    const options = elements['activity-type-options'];
    const road = options.children.find(option => option.dataset.activityType === 'road');
    const indoorOption = options.children.find(option => option.dataset.recordingMode === 'indoor');
    await options.trigger('click', { target: indoorOption });
    await options.trigger('click', { target: road });

    assert.equal(indoorOption.attributes['aria-pressed'], 'false');
    assert.equal(road.attributes['aria-pressed'], 'true');

    await elements['activity-type-start'].trigger('click');

    assert.deepEqual(calls, [
        ['gpsPrepareForRecording'],
        ['startRecording', 'road', false]
    ]);
});

test('indoor activity skips GPS preparation and starts in no-track mode', async () => {
    const { elements, calls } = activitySelectionContext();
    await elements['btn-start'].trigger('click');
    const indoorOption = elements['activity-type-options'].children.find(option => option.dataset.recordingMode === 'indoor');
    await elements['activity-type-options'].trigger('click', { target: indoorOption });
    await elements['activity-type-start'].trigger('click');

    assert.deepEqual(calls, [
        ['startRecording', 'mtb', true]
    ]);
});

test('canceling activity choice does not start or authenticate', async () => {
    const { elements, calls } = activitySelectionContext();
    const dialog = elements['activity-type-dialog'];

    await elements['btn-start'].trigger('click');
    await elements['activity-type-cancel'].trigger('click');

    assert.equal(dialog.open, false);
    assert.deepEqual(calls, []);
});

test('activity choice starts locally without an account when GPS is available', async () => {
    const { elements, calls } = activitySelectionContext();
    const dialog = elements['activity-type-dialog'];

    await elements['btn-start'].trigger('click');
    await elements['activity-type-start'].trigger('click');

    assert.equal(dialog.open, false);
    assert.deepEqual(calls, [
        ['gpsPrepareForRecording'],
        ['startRecording', 'mtb', false]
    ]);
});

test('activity choice does not start recording when GPS services remain disabled', async () => {
    const { elements, calls } = activitySelectionContext(null, false);

    await elements['btn-start'].trigger('click');
    await elements['activity-type-start'].trigger('click');

    assert.deepEqual(calls, [['gpsPrepareForRecording']]);
});

test('activity chooser defaults to the last saved activity and falls back for unknown values', async () => {
    const { elements, storageCalls } = activitySelectionContext('horse');

    await elements['btn-start'].trigger('click');

    const horse = elements['activity-type-options'].children.find(option => option.dataset.activityType === 'horse');
    assert.equal(horse.attributes['aria-pressed'], 'true');
    assert.deepEqual(storageCalls, [['getItem', 'mtb_pro_last_activity_type']]);

    const unknown = activitySelectionContext('unsupported');
    await unknown.elements['btn-start'].trigger('click');
    const mountainBike = unknown.elements['activity-type-options'].children[0];
    assert.equal(mountainBike.attributes['aria-pressed'], 'true');
});

test('last activity preference only stores supported activity types', () => {
    const { context, storageCalls } = activitySelectionContext();

    context.testRememberLastRecordingActivityType('running');
    context.testRememberLastRecordingActivityType('unsupported');

    assert.deepEqual(storageCalls, [['setItem', 'mtb_pro_last_activity_type', 'running']]);
});

test('starting a route remembers its normalized activity type', () => {
    const calls = [];
    const context = vm.createContext({
        appExitInProgress: false,
        unlockOffRouteSound() {},
        navigator: { vibrate: null },
        localStorage: { getItem: () => '0' },
        resetRecordingState() {},
        batteryWarnings: { clear() {} },
        batteryPollAt: 0,
        $: () => ({ textContent: '' }),
        ACTIVITY_TYPES: { mtb: {}, horse: {} },
        recordingActivityType: 'mtb',
        isRecording: false,
        isPaused: true,
        rememberLastRecordingActivityType: activityType => calls.push(['remember', activityType]),
        refreshGpsMode() {},
        clearRoutePolylines() {},
        clearLastRideMapPreview() {},
        setBtnState() {},
        startTimers() {},
        startAutoPauseMonitor() {},
        startRideAdvisories() {},
        following: false,
        updateCenterBtn() {},
        publishMyLocation() {},
        startTrackingSafely() { calls.push(['tracking']); }
    });
    const start = recordingSource.indexOf('function startRecording(activityType, indoor = false) {');
    const end = recordingSource.indexOf('\nfunction pauseRecording(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.startRecording('horse');

    assert.equal(context.recordingActivityType, 'horse');
    assert.deepEqual(calls, [['remember', 'horse'], ['tracking']]);
});

test('adding a recording break updates draft state only when a separator is inserted', () => {
    const points = [[42.1, -8.6, 100, 1000, 120, null]];
    const context = vm.createContext({ points, draftStateVersion: 4 });
    const start = recordingSource.indexOf('function appendRecordingBreak() {');
    const end = recordingSource.indexOf('\nasync function prepareAppExit()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.appendRecordingBreak();
    assert.equal(context.draftStateVersion, 5);
    assert.equal(points.length, 2);

    context.appendRecordingBreak();
    assert.equal(context.draftStateVersion, 5);
    assert.equal(points.length, 2);
});

test('recording starts GPS and speed prefers a fresh Bluetooth sensor', async () => {
    const speedContext = vm.createContext({
        currentBleSpeed: 18,
        currentBleSpeedAt: 1000
    });
    const speedStart = gpsSource.indexOf('function preferredSpeedKmh(');
    const speedEnd = gpsSource.indexOf('\nfunction stopGpsForAppExit()', speedStart);
    assert.notEqual(speedStart, -1);
    assert.notEqual(speedEnd, -1);
    vm.runInContext(
        `${gpsSource.slice(speedStart, speedEnd)}\nglobalThis.testPreferredSpeedKmh = preferredSpeedKmh;`,
        speedContext
    );
    assert.equal(speedContext.testPreferredSpeedKmh(12, 2000), 18);
    speedContext.currentBleSpeedAt = 0;
    assert.equal(speedContext.testPreferredSpeedKmh(12, 7000), 12);

    const calls = [];
    const trackingContext = vm.createContext({
        appExitInProgress: false,
        acquireWake: async () => calls.push('wake'),
        startBgWatcher: async () => { calls.push('gps'); return false; },
        notifyBgTrackingInterrupted() {},
        toast: message => calls.push(message),
        navigator: {}
    });
    const trackingStart = recordingSource.indexOf('async function beginTracking(');
    const trackingEnd = recordingSource.indexOf('\nfunction elapsedSec(', trackingStart);
    assert.notEqual(trackingStart, -1);
    assert.notEqual(trackingEnd, -1);
    vm.runInContext(
        `${recordingSource.slice(trackingStart, trackingEnd)}\nglobalThis.testBeginTracking = beginTracking;`,
        trackingContext
    );
    assert.equal(await trackingContext.testBeginTracking(true), false);
    assert.equal(calls.includes('gps'), true);
    assert.equal(calls[0], 'wake');
});

test('deferred GPS rendering falls back to the raw GPS speed after Bluetooth expires', () => {
    let displayedSpeed = '';
    const visualStates = [];
    const context = vm.createContext({
        isRecording: false,
        recordingActivityType: 'mtb',
        currentBleSpeed: 30,
        currentBleSpeedAt: Date.now(),
        isPaused: false,
        followedRoute: null,
        map: null,
        lastCourseFix: null,
        lastHeading: null,
        lastGpsSpeedKmh: 0,
        lastPosSave: Date.now(),
        lastReliableGpsTimestamp: null,
        pendingGpsTrackBreak: false,
        GPS_MAX_TRACK_GAP_MS,
        MAX_ACC_M: 50,
        MAX_SPEED_MS: 40,
        dist: () => 0,
        gpsSpeedFromFix: () => null,
        scheduleGpsVisualUpdate: state => visualStates.push(state),
        renderPendingRoutePoints() {},
        $: () => ({ set textContent(value) { displayedSpeed = value; } })
    });
    const speedStart = gpsSource.indexOf('function preferredSpeedKmh(');
    const speedEnd = gpsSource.indexOf('\nfunction stopGpsForAppExit()', speedStart);
    const renderStart = gpsSource.indexOf('function renderGpsVisualUpdate(state) {');
    const renderEnd = gpsSource.indexOf('\nfunction clearGpsWatch()', renderStart);
    const positionStart = gpsSource.indexOf('function onPos(pos) {');
    const positionEnd = gpsSource.indexOf('\n// ============================================================', positionStart);
    assert.notEqual(speedStart, -1);
    assert.notEqual(speedEnd, -1);
    assert.notEqual(renderStart, -1);
    assert.notEqual(renderEnd, -1);
    assert.notEqual(positionStart, -1);
    assert.notEqual(positionEnd, -1);
    vm.runInContext([
        gpsSource.slice(speedStart, speedEnd),
        gpsSource.slice(renderStart, renderEnd),
        gpsSource.slice(positionStart, positionEnd),
        'globalThis.testOnPos = onPos; globalThis.testRenderGpsVisualUpdate = renderGpsVisualUpdate; globalThis.testUpdateSpeedDisplay = updateSpeedDisplay;'
    ].join('\n'), context);

    context.testOnPos({
        coords: { latitude: 40, longitude: -3, accuracy: 5, speed: 10 / 3.6 },
        timestamp: Date.now()
    });
    assert.equal(visualStates[0].speedKmh, 10);

    context.currentBleSpeedAt = Date.now() - 6000;
    context.testRenderGpsVisualUpdate(visualStates[0]);

    assert.equal(displayedSpeed, '10.0');
    context.testUpdateSpeedDisplay();
    assert.equal(displayedSpeed, '10.0');

    context.testOnPos({
        coords: { latitude: 40.001, longitude: -3, accuracy: 5, speed: 0.1 },
        timestamp: Date.now()
    });
    assert.ok(Math.abs(visualStates[1].speedKmh - 0.36) < 1e-9);
    assert.ok(Math.abs(context.lastGpsSpeedKmh - 0.36) < 1e-9);
    context.testRenderGpsVisualUpdate(visualStates[1]);
    assert.equal(displayedSpeed, '0.0');
    context.testUpdateSpeedDisplay();
    assert.equal(displayedSpeed, '0.0');
});

test('buildSegments splits multi-segment tracks on pause breaks without cross-gap connection', () => {
    // Un track continuo sin breaks genera un único segmento
    const continuousPoints = [
        [42.100, -8.600, 100, 1000, 120, null],
        [42.101, -8.601, 105, 2000, 122, null],
        [42.102, -8.602, 110, 3000, 125, null]
    ];
    const singleSegment = buildSegments(continuousPoints);
    assert.equal(singleSegment.length, 1);
    assert.equal(singleSegment[0].length, 3);
    assert.deepEqual(singleSegment[0][0], [42.100, -8.600]);

    // Un track con pausa (point[5] === 1) divide en dos segmentos separados
    const brokenPoints = [
        [42.100, -8.600, 100, 1000, 120, null],
        [42.101, -8.601, 105, 2000, 122, null],
        [42.150, -8.650, 150, 50000, 110, 1], // reanudación tras pausa
        [42.151, -8.651, 152, 52000, 115, null]
    ];
    const twoSegments = buildSegments(brokenPoints);
    assert.equal(twoSegments.length, 2);
    assert.equal(twoSegments[0].length, 2);
    assert.equal(twoSegments[1].length, 2);
    assert.deepEqual(twoSegments[0][1], [42.101, -8.601]);
    assert.deepEqual(twoSegments[1][0], [42.150, -8.650]);

    const nullSeparated = buildSegments([
        [42.1, -8.6, 100, 1000, 120, null],
        null,
        [42.2, -8.7, 110, 2000, 122, null]
    ]);
    assert.equal(nullSeparated.length, 2);
    assert.equal(nullSeparated[0].length, 1);
    assert.equal(nullSeparated[1].length, 1);
});

test('GPS recording splits long fix gaps without counting the unobserved distance', () => {
    function createContext() {
        const context = vm.createContext({
            MAX_ACC_M: 30,
            MIN_STEP_M: 4,
            MAX_SPEED_MS: 25,
            GPS_MAX_TRACK_GAP_MS,
            isRecording: true,
            isPaused: false,
            autoPaused: false,
            autoPauseAnchor: null,
            recordingIndoor: false,
            followedRoute: null,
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
            totalDistance: 0,
            points: [],
            currentHr: null,
            currentCadence: null,
            currentPower: null,
            sensorStates: {
                cadence: { lastCadenceAt: 0 },
                power: { lastReadingAt: 0 }
            },
            document: { getElementById: () => null },
            localStorage: { setItem() {} },
            dist(a, b) {
                const latitudeMeters = (b[0] - a[0]) * 111320;
                const longitudeMeters = (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180);
                return Math.hypot(latitudeMeters, longitudeMeters);
            },
            gpsSpeedFromFix: () => null,
            preferredSpeedKmh: () => 0,
            scheduleGpsVisualUpdate() {},
            updateAutoPauseMovement() {},
            updateAutoPauseResume() {},
            publishMyLocation() {},
            isUsableAltitude: () => false,
            elev: { reset() {}, add() {} },
            scheduleDraftSave() {}
        });
        const positionStart = gpsSource.indexOf('function onPos(pos) {');
        const positionEnd = gpsSource.indexOf('\n// ============================================================', positionStart);
        assert.notEqual(positionStart, -1);
        assert.notEqual(positionEnd, -1);
        vm.runInContext(
            `${gpsSource.slice(positionStart, positionEnd)}\nglobalThis.testOnPos = onPos;`,
            context
        );
        return context;
    }

    function addFix(context, latitude, timestamp) {
        context.testOnPos({
            coords: {
                latitude,
                longitude: -8,
                accuracy: 5,
                speed: 5,
                heading: 90
            },
            timestamp
        });
    }

    const gapContext = createContext();
    addFix(gapContext, 42, 1000);
    addFix(gapContext, 42.001, 1000 + GPS_MAX_TRACK_GAP_MS + 1000);
    addFix(gapContext, 42.0012, 1000 + GPS_MAX_TRACK_GAP_MS + 6000);

    assert.equal(gapContext.points.length, 3);
    assert.equal(gapContext.points[1][5], 1);
    assert.equal(gapContext.points[2][5], null);
    const expectedDistance = gapContext.dist([42.001, -8], [42.0012, -8]) / 1000;
    assert.ok(Math.abs(gapContext.totalDistance - expectedDistance) < 1e-12);
    assert.equal(buildSegments(gapContext.points).length, 2);

    const normalContext = createContext();
    addFix(normalContext, 42, 1000);
    addFix(normalContext, 42.0002, 10000);
    assert.equal(normalContext.points[1][5], null);
    assert.ok(normalContext.totalDistance > 0);

    const continuousContext = createContext();
    addFix(continuousContext, 42, 1000);
    for (let timestamp = 2000; timestamp <= 17000; timestamp += 1000) {
        addFix(continuousContext, 42, timestamp);
    }
    addFix(continuousContext, 42.00005, 18000);

    assert.equal(continuousContext.points.length, 2);
    assert.equal(continuousContext.points[1][5], null);
    assert.ok(continuousContext.totalDistance > 0);

    const recoveredNearLastPointContext = createContext();
    addFix(recoveredNearLastPointContext, 42, 1000);
    addFix(recoveredNearLastPointContext, 42, 1000 + GPS_MAX_TRACK_GAP_MS + 1000);
    addFix(recoveredNearLastPointContext, 42.00005, 1000 + GPS_MAX_TRACK_GAP_MS + 2000);

    assert.equal(recoveredNearLastPointContext.points.length, 2);
    assert.equal(recoveredNearLastPointContext.points[1][5], 1);
    assert.equal(recoveredNearLastPointContext.totalDistance, 0);

    const autoPausedContext = createContext();
    addFix(autoPausedContext, 42, 1000);
    autoPausedContext.isPaused = true;
    autoPausedContext.autoPaused = true;
    addFix(autoPausedContext, 42, 11000);
    addFix(autoPausedContext, 42, 21000);
    addFix(autoPausedContext, 42, 31000);
    autoPausedContext.isPaused = false;
    autoPausedContext.autoPaused = false;
    addFix(autoPausedContext, 42.0003, 36000);

    assert.equal(autoPausedContext.points.length, 2);
    assert.equal(autoPausedContext.points[1][5], null);
    assert.ok(autoPausedContext.totalDistance > 0);
});

test('GPS route rendering catches up in bounded foreground batches without bridging pause breaks', () => {
    const gpsSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'gps.js'), 'utf8');
    const points = Array.from({ length: 1001 }, (_, index) => [
        42 + index * 0.00001, -8, null, index, null, index === 501 ? 1 : null
    ]);
    points[500] = null;
    const frames = [];
    const timeouts = [];
    const context = vm.createContext({
        points,
        routeRenderedPointCount: 0,
        routePolyline: null,
        routePolylines: [],
        routePolylinePointCount: 0,
        routePolylinePoints: [],
        routePolylineLastPoint: null,
        MAX_ROUTE_RENDER_POINTS: 250,
        document: { visibilityState: 'hidden', addEventListener() {} },
        map: { layers: [] },
        L: {
            polyline(latlngs) {
                return {
                    latlngs: latlngs.slice(),
                    setLatLngs(next) { this.latlngs = next.slice(); },
                    addTo(target) { target.layers.push(this); return this; }
                };
            }
        },
        requestAnimationFrame(callback) { frames.push(callback); return frames.length; },
        cancelAnimationFrame() {},
        setTimeout(callback) { timeouts.push(callback); return timeouts.length; },
        clearTimeout() {}
    });
    vm.runInContext(gpsSource, context);

    context.scheduleGpsVisualUpdate({ ll: [42, -8], speedKmh: 0 });
    assert.equal(timeouts.length, 0, 'hidden pages should not schedule visual timers');
    context.renderPendingRoutePoints();
    assert.equal(context.routeRenderedPointCount, 0);
    assert.equal(context.map.layers.length, 0);

    context.document.visibilityState = 'visible';
    context.renderPendingRoutePoints();
    assert.equal(context.routeRenderedPointCount, 1000);
    assert.equal(frames.length, 1, 'remaining points should continue in another frame');
    while (frames.length) frames.shift()();
    assert.equal(context.routeRenderedPointCount, points.length);

    const beforeBreak = [points[499][0], points[499][1]];
    const afterBreak = [points[501][0], points[501][1]];
    assert.equal(context.routePolylines.some(layer =>
        layer.latlngs.some(point => point[0] === beforeBreak[0] && point[1] === beforeBreak[1])
        && layer.latlngs.some(point => point[0] === afterBreak[0] && point[1] === afterBreak[1])
    ), false);
});

test('gpsSpeedFromFix calculates realistic speeds and discards poor fixes', () => {
    resetGpsSpeedFix();

    // Precisión inaceptable (> 30 m)
    assert.equal(gpsSpeedFromFix([42.0, -8.0], 1000, 35), null);
    assert.equal(gpsSpeedFromFix([42.0, -8.0], 1000, -1), null);

    // Primer fix establece el punto de anclaje inicial -> velocidad 0
    assert.equal(gpsSpeedFromFix([42.0, -8.0], 1000, 10), 0);

    // Movimiento realista: 20 metros al norte en 2 segundos (~10 m/s = ~36 km/h)
    // 1 grado latitud ~ 111.139 metros -> 20 m ~ 0.00018 grados
    const speed = gpsSpeedFromFix([42.00018, -8.0], 3000, 8);
    assert.ok(speed > 30 && speed < 40, `Velocidad esperada ~36 km/h, obtenida: ${speed}`);

    // Ruido parado (< 4 metros en 1 segundo): debe dar 0 km/h
    const jitterSpeed = gpsSpeedFromFix([42.00019, -8.0], 4000, 8);
    assert.equal(jitterSpeed, 0);

    // Salto imposible de GPS (> 90 km/h = 25 m/s): 1000 metros en 1 segundo -> da 0 km/h
    const jumpSpeed = gpsSpeedFromFix([42.01000, -8.0], 5000, 8);
    assert.equal(jumpSpeed, 0);

    // El salto rechazado se convierte en nueva referencia para que no contamine el siguiente cálculo.
    const speedAfterJump = gpsSpeedFromFix([42.01009, -8.0], 7000, 8);
    assert.ok(speedAfterJump > 15 && speedAfterJump < 25,
        `Velocidad tras reiniciar la referencia debe rondar 20 km/h, obtenida: ${speedAfterJump}`);
});

test('isUsableAltitude filters invalid barometric or vertical GPS noise', () => {
    // Altitud imposible en la Tierra
    assert.equal(isUsableAltitude({ altitude: 10000, altitudeAccuracy: 5 }, null, 1), false);
    assert.equal(isUsableAltitude({ altitude: -600, altitudeAccuracy: 5 }, null, 1), false);
    assert.equal(isUsableAltitude({ altitude: NaN, altitudeAccuracy: 5 }, null, 1), false);

    // Precisión vertical deficiente (> 15 m)
    assert.equal(isUsableAltitude({ altitude: 500, altitudeAccuracy: 25 }, null, 1), false);

    // Salto vertical irreal (> 5 m/s de ascenso/descenso)
    const prev = { altitude: 500 };
    assert.equal(isUsableAltitude({ altitude: 550, altitudeAccuracy: 5 }, prev, 2), false); // 25 m/s

    // Lectura válida
    assert.equal(isUsableAltitude({ altitude: 502, altitudeAccuracy: 4 }, prev, 2), true); // 1 m/s
    assert.equal(isUsableAltitude({ altitude: 450, altitudeAccuracy: 6 }, null, 0), true);
});

test('bearingBetween computes accurate compass azimuths', () => {
    // Hacia el Norte exacto: 0°
    const north = bearingBetween([0, 0], [1, 0]);
    assert.equal(Math.round(north), 0);

    // Hacia el Este exacto: 90°
    const east = bearingBetween([0, 0], [0, 1]);
    assert.equal(Math.round(east), 90);

    // Hacia el Sur exacto: 180°
    const south = bearingBetween([1, 0], [0, 0]);
    assert.equal(Math.round(south), 180);

    // Hacia el Oeste exacto: 270°
    const west = bearingBetween([0, 1], [0, 0]);
    assert.equal(Math.round(west), 270);
});

test('auto-pause and auto-resume thresholds adapt safely to GPS accuracy', () => {
    // Con precisión excelente (5 m)
    const pause5 = autoPauseMovementThreshold(5);
    const resume5 = autoResumeMovementThreshold(5);
    assert.ok(pause5 >= 12, 'Umbral mínimo de pausa al menos 12 m');
    assert.ok(resume5 > pause5, 'Reanudación debe requerir más distancia que pausa para evitar oscilaciones');

    // Con precisión moderada (20 m)
    const pause20 = autoPauseMovementThreshold(20);
    const resume20 = autoResumeMovementThreshold(20);
    assert.ok(pause20 <= 30, 'Umbral máximo de pausa acotado a 30 m');
    assert.ok(resume20 <= 35, 'Umbral máximo de reanudación acotado a 35 m');
    assert.ok(resume20 >= pause20);
});

test('GPS tracking options configure high accuracy appropriately', () => {
    assert.equal(GPS_ACTIVE_OPTIONS.enableHighAccuracy, true);
    assert.equal(GPS_ACTIVE_OPTIONS.maximumAge, 0);
    assert.equal(GPS_LOW_POWER_OPTIONS.enableHighAccuracy, false);
    assert.equal(GPS_LOW_POWER_OPTIONS.maximumAge, 10000);
});
