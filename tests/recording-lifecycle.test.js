const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
    bearingBetween,
    isUsableAltitude,
    gpsSpeedFromFix,
    resolveGpsSpeedKmh,
    resetGpsSpeedFix,
    GPS_ACTIVE_OPTIONS,
    GPS_FOLLOW_OPTIONS,
    GPS_LOW_POWER_OPTIONS,
    GPS_MAX_ACC_M,
    GPS_MIN_STEP_M,
    GPS_MAX_TRACK_GAP_MS
} = require('../app/gps.js');

const {
    buildSegments,
    autoPauseMovementThreshold,
    autoResumeMovementThreshold,
    isDraftRecoverable,
    createRecordingTimeTracker,
    reconstructOutdoorRecordingTimeStats
} = require('../app/recording.js');
const MTBElevationCorrection = require('../app/elevation-correction.js');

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
        nativeGpsRecordingSessionAvailable: () => false,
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
        modal: async options => { calls.push(['modal', options]); return true; },
        promptRequiredRouteName: async () => 'Test route',
        routePhotoProcessing: null,
        movingMs: 120000,
        segStart: null,
        draftStateVersion: 0,
        startedAt: '2026-11-24T10:00:00Z',
        isRecording: true,
        isPaused: false,
        safetyCurrentGroupTrackingScope: () => liveLocationScope,
        liveSharingGroupChoices: () => liveLocationScope
            ? [{ id: liveLocationScope, name: 'Grupo activo', active: true }]
            : [],
        selectLiveSharingGroup: async groupId => groupId === liveLocationScope,
        recordingActivityType: activityType,
        recordingGarageBikeId: 'default',
        recordingGarageOwnerIdentity: '',
        recordingAccountOwnerIdentity: '',
        recordingLocalDataScope: 'device',
        recordingSensorSamples: [],
        elev: { gain: 10 },
        getRouteNickname: () => 'Rider',
        followedRoute: null,
        recordingPois: [],
        routeActivityPrefix: type => ({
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
        Cloud: { loggedIn: () => false, localAccountIdentity: '' },
        routeBelongsToLocalAccount: (route, identity) =>
            !identity && route.localDataScope === 'device',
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
    context.pauseRecording = () => {
        if (!context.isRecording || context.isPaused) return;
        if (context.segStart !== null) {
            context.movingMs += Math.max(0, Date.now() - context.segStart);
            context.segStart = null;
        }
        if (context.recordingTimeTracker) context.recordingTimeTracker.pause(true);
        context.isPaused = true;
        calls.push(['pauseRecording']);
    };
    context.resumeRecording = () => {
        context.isPaused = false;
        if (context.recordingTimeTracker) context.recordingTimeTracker.pause(false);
        context.segStart = Date.now();
        calls.push(['resumeRecording']);
    };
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
    routeFollowing = false,
    liveSharing = false,
    stopError
} = {}) {
    const calls = [];
    const points = [[42.1, -8.6, 100, 1000, 120, null]];
    const context = vm.createContext({
        nativeGpsRecordingSessionAvailable: () => false,
        appExitInProgress: false,
        isRecording: recording,
        isPaused: paused,
        followedRoute: routeFollowing ? {} : null,
        recordingLiveLocationAllowed: () => liveSharing,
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

test('MDT05 correction runs after recording without blocking or changing GPS points', async () => {
    let resolveCalculation;
    let calculationStarted = false;
    const calls = [];
    const route = {
        id: 45,
        kind: 'recorded',
        name: 'Test route',
        remoteId: 'remote-45',
        points: [[42.1, -8.6, 100, 1000], [42.2, -8.7, 105, 2000]]
    };
    const originalPoints = structuredClone(route.points);
    const context = vm.createContext({
        DB: {
            async updateRouteElevationCorrection(id, correction) {
                calls.push(['save', id, correction]);
                return true;
            }
        },
        MTBElevationCorrection: {
            normalizeCorrection: MTBElevationCorrection.normalizeCorrection,
            calculatePreferredCorrection() {
                calculationStarted = true;
                return new Promise(resolve => { resolveCalculation = resolve; });
            }
        },
        statsInvalidateRouteAnalysis() { calls.push(['invalidate']); },
        renderSavedRoutes() { calls.push(['render']); },
        refreshStats() { calls.push(['refresh']); },
        syncRoutes() { calls.push(['sync']); },
        console: { warn() {} }
    });
    const start = recordingSource.indexOf('function scheduleRouteElevationCorrection(route) {');
    const end = recordingSource.indexOf('\nfunction saveDraft()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.scheduleCorrection = scheduleRouteElevationCorrection;`,
        context
    );

    assert.equal(context.scheduleCorrection(route), undefined);
    assert.equal(calculationStarted, false);
    assert.deepEqual(route.points, originalPoints);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calculationStarted, true);
    assert.equal(calls.length, 0);

    resolveCalculation({
        version: 1,
        source: 'IGN MDT05',
        status: 'complete',
        sampleSpacingMeters: 10,
        sampleCount: 20,
        computedAt: '2026-12-06T12:00:00.000Z',
        ascentM: 125,
        descentM: 99
    });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(route.elevationCorrection.ascentM, 125);
    assert.equal(route.dirty, true);
    assert.deepEqual(route.points, originalPoints);
    assert.equal(calls[0][0], 'save');
    assert.deepEqual(calls.slice(1).map(call => call[0]), ['invalidate', 'render', 'refresh', 'sync']);
});

test('a short activity stays paused while its discard decision is open', async () => {
    const { context, calls } = recordingFinishContext();
    context.movingMs = 119000;
    context.totalDistance = 0.49;
    let dialogs = 0;
    context.modal = async () => {
        dialogs++;
        assert.equal(context.isPaused, true);
        assert.equal(context.segStart, null);
        return 'extra';
    };
    await context.finishRecording();
    assert.equal(dialogs, 1);
    assert.equal(calls.some(call => call[0] === 'clearDraft'), true);
    assert.equal(context.isRecording, false);
});

test('cancelling finish resumes an active recording but leaves a previously paused recording paused', async () => {
    const active = recordingFinishContext();
    active.context.modal = async () => {
        assert.equal(active.context.isPaused, true);
        return false;
    };
    await active.context.finishRecording();
    assert.equal(active.context.isPaused, false);
    assert.equal(active.calls.some(call => call[0] === 'resumeRecording'), true);

    const paused = recordingFinishContext();
    paused.context.isPaused = true;
    paused.context.modal = async () => false;
    await paused.context.finishRecording();
    assert.equal(paused.context.isPaused, true);
    assert.equal(paused.calls.some(call => call[0] === 'resumeRecording'), false);
});

test('finishing a burst-processed outdoor route saves reconstructed moving time', async () => {
    const { context, calls } = recordingFinishContext();
    const startedAtMs = Date.now() - 179000;
    context.startedAt = new Date(startedAtMs).toISOString();
    context.points = Array.from({ length: 180 }, (_, index) => [
        42, -8, 100, startedAtMs + index * 1000, null, null, 12, null, null
    ]);
    context.recordingTimeTracker = createRecordingTimeTracker(null, startedAtMs);
    context.reconstructOutdoorRecordingTimeStats = reconstructOutdoorRecordingTimeStats;
    context.recordingGpsGapSummary = { count: 0, durationMs: 0, byReason: {} };
    context.recordingFinalizePendingGpsGap = () => {};

    await context.finishRecording();

    const savedRoute = calls.find(([name]) => name === 'put')[1];
    assert.equal(savedRoute.timeStats.movingMs, 179000);
    assert.equal(savedRoute.movingTimeSec, 179);
});

test('finishing an interrupted recording replays queued fixes only when recording was active', async () => {
    for (const replayPendingFixes of [true, false]) {
        const { context } = recordingFinishContext();
        let flushOptions;
        context.nativeGpsRecordingSessionAvailable = () => true;
        context.recordingNativeGpsSessionId = 'ride-interrupted';
        context.nativeGpsLifecyclePromise = Promise.resolve();
        context.recordingGpsInterruption = { replayPendingFixes };
        context.window = {
            MtbNativeGps: {
                async flush(options) { flushOptions = options; }
            }
        };
        context.saveDraft = async () => true;

        await context.finishRecording();

        assert.equal(flushOptions.recordWhilePaused, replayPendingFixes);
    }
});

test('finishing an older draft falls back to its saved time stats without GPS gap metadata', async () => {
    const { context, calls } = recordingFinishContext();
    context.recordingTimeTracker = createRecordingTimeTracker({
        movingMs: 120000,
        stoppedMs: 0,
        unknownMs: 0,
        pausedMs: 0,
        timeReconstructionReady: false
    }, Date.parse(context.startedAt));
    context.reconstructOutdoorRecordingTimeStats = reconstructOutdoorRecordingTimeStats;

    await assert.doesNotReject(context.finishRecording());

    const savedRoute = calls.find(([name]) => name === 'put')[1];
    assert.equal(savedRoute.timeStats.movingMs, 120000);
    assert.equal(savedRoute.timeStats.gpsGapCount, undefined);
});

test('cancelling the route name prompt resumes the active recording', async () => {
    const { context, calls } = recordingFinishContext();
    context.promptRequiredRouteName = async () => {
        assert.equal(context.isPaused, true);
        return null;
    };

    await context.finishRecording();

    assert.equal(context.isPaused, false);
    assert.ok(calls.some(call => call[0] === 'resumeRecording'));
});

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
        'saveDraft',
        'removeMyLiveLocation',
        'stopBgWatcher'
    ]);
    assert.deepEqual(calls[5], ['setBtnState', 'paused']);
    assert.deepEqual(calls[7], 'saveDraft');
    assert.deepEqual(calls[8], ['removeMyLiveLocation', true]);
    assert.deepEqual(calls[9], ['stopBgWatcher', false, true]);
    assert.equal(context.appExitInProgress, true);
});

test('app exit does not stop GPS or close with an unsaved recording draft', async () => {
    const { context, calls } = appExitPreparationContext({ saveResult: false });

    await assert.rejects(context.prepareAppExit(), /borrador/);

    assert.ok(calls.includes('saveDraft'));
    assert.ok(calls.includes('stopGpsForAppExit'));
    assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'removeMyLiveLocation'), false);
    assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'stopBgWatcher'), false);
    assert.equal(context.appExitInProgress, false);
});

test('a live-location removal failure is reported after the draft is saved and does not block exit preparation', async () => {
    const { context, calls } = appExitPreparationContext({ liveLocationResult: false });

    const warnings = await context.prepareAppExit();

    assert.match(warnings.join(' '), /ubicación compartida/);
    assert.ok(calls.indexOf('saveDraft') < calls.findIndex(call => Array.isArray(call) && call[0] === 'removeMyLiveLocation'));
    assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'stopBgWatcher'), true);
    assert.equal(context.appExitInProgress, true);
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

test('an idle background shutdown failure is reported as a warning', async () => {
    const { context } = appExitPreparationContext({
        recording: false,
        stopError: new Error('native removal failed')
    });

    const warnings = await context.prepareAppExit();

    assert.match(warnings.join(' '), /native removal failed/);
    assert.match(warnings.join(' '), /podría seguir activo/);
    assert.equal(context.appExitInProgress, true);
});

for (const trackingState of [
    { name: 'recording', recording: true },
    { name: 'following a route', recording: false, routeFollowing: true },
    { name: 'sharing location', recording: false, liveSharing: true }
]) {
    test(`a background shutdown failure blocks exit while ${trackingState.name}`, async () => {
        const { context } = appExitPreparationContext({
            ...trackingState,
            stopError: new Error('native removal failed')
        });

        await assert.rejects(
            context.prepareAppExit(),
            /No se pudo detener el GPS en segundo plano: native removal failed/
        );

        assert.equal(context.appExitInProgress, false);
    });
}

test('recording cannot start or resume while app exit is in progress', async () => {
    const context = vm.createContext({
        appExitInProgress: true,
        isRecording: false,
        isPaused: true
    });
    const beginStart = recordingSource.indexOf('async function beginTracking(showToast, useGps = true) {');
    const beginEnd = recordingSource.indexOf('\nfunction elapsedSec()', beginStart);
    const startStart = recordingSource.indexOf('function startRecording(activityType, shareLiveLocation = false) {');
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

test('resumeRecording requests reconnection of registered Bluetooth sensors', () => {
    let reconnectCalls = 0;
    const context = vm.createContext({
        appExitInProgress: false,
        isPaused: true,
        autoPaused: false,
        segStart: null,
        resumeBreak: false,
        autoPauseAnchor: null,
        autoPauseLastPosition: null,
        autoPauseLastMovementAt: null,
        autoPauseLastSignalAt: null,
        autoPauseResumeCandidate: null,
        unlockOffRouteSound() {},
        refreshGpsMode() {},
        setBtnState() {},
        startTimers() {},
        startAutoPauseMonitor() {},
        startRideAdvisories() {},
        publishMyLocation() {},
        startTrackingSafely() {},
        sensorsReconnectNow() { reconnectCalls++; },
        localStorage: { getItem: () => '0' },
        navigator: {},
        toast() {}
    });
    const resumeStart = recordingSource.indexOf('function resumeRecording(');
    const resumeEnd = recordingSource.indexOf('\nconst MAP_RECORDING_HOLD_MS', resumeStart);
    assert.notEqual(resumeStart, -1);
    assert.notEqual(resumeEnd, -1);
    vm.runInContext(recordingSource.slice(resumeStart, resumeEnd), context);

    context.resumeRecording();

    assert.equal(reconnectCalls, 1);
    assert.equal(context.isPaused, false);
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
        gpsHasLocationDisclosure: () => true,
        gpsBackgroundIsActive: () => false,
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

function draftRestoreContext(
    draft,
    chunks = [],
    modalResult = true,
    poiChunks = [],
    sensorSampleChunks = [],
    modalAction = null,
    nativeGps = null
) {
    const calls = [];
    let context;
    context = vm.createContext({
        nativeGpsRecordingSessionAvailable: () => false,
        ACTIVITY_TYPES: { mtb: {}, hiking: {}, road: {}, horse: {}, running: {} },
        recordingLegacyIndoorDraftPreserved: false,
        recordingProtectedDraftPreserved: false,
        nativeGpsRecordingSessionAvailable: () => false,
        recordingNativeGpsSessionId: null,
        recordingNativeGpsLastSequence: 0,
        recordingNativeGpsPendingSequence: null,
        draftStateVersion: 0,
        points: [],
        startedAt: '',
        isRecording: false,
        isPaused: false,
        autoPaused: false,
        DRAFT_POINTS_CHUNK_SIZE: 500,
        DRAFT_SENSOR_SAMPLES_CHUNK_SIZE: 500,
        recordingAccountOwnerIdentity: '',
        recordingLocalDataScope: '',
        Cloud: { loggedIn: () => false, localAccountIdentity: '' },
        clearBgWatcherRecovery() {},
        DB: {
            async kvGet(key) {
                calls.push(['get', key]);
                return draft;
            },
            async kvGetDraftPointChunks() { return chunks; },
            async kvGetDraftPoiChunks() { return poiChunks; },
            async kvGetDraftSensorSampleChunks() { return sensorSampleChunks; }
        },
        async clearDraft() { calls.push(['delete', 'draft']); },
        restoreDraft(value) {
            context.recordingNativeGpsSessionId = value.nativeGpsSessionId;
            context.recordingNativeGpsLastSequence = value.nativeGpsLastSequence;
            context.points = value.points;
            context.startedAt = value.startedAt;
            context.isRecording = true;
            context.isPaused = true;
        },
        async saveDraft() { return true; },
        toast() {},
        async modal() {
            calls.push(['modal']);
            if (modalAction) await modalAction(context);
            return modalResult;
        }
    });
    if (nativeGps) context.window = { MtbNativeGps: nativeGps };
    const start = recordingSource.indexOf('function isLegacyIndoorDraft(d) {');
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
        recordingNativeGpsSessionId: null,
        recordingNativeGpsLastSequence: 0,
        recordingNativeGpsPendingSequence: null,
        autoPaused: false,
        DRAFT_POINTS_CHUNK_SIZE: 500,
        DRAFT_SENSOR_SAMPLES_CHUNK_SIZE: 500,
        clearBgWatcherRecovery() {},
        DB: {
            kvSaveDraft(draft, pointChunks, poiChunks, sensorSampleChunks) {
                writes.push({ draft, pointChunks, poiChunks, sensorSampleChunks });
                if (saveDraftWrite) return saveDraftWrite(draft, pointChunks, writes.length);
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
        recordingGarageBikeId: 'bike-2',
        recordingGarageOwnerIdentity: '',
        recordingAccountOwnerIdentity: '',
        recordingLocalDataScope: '',
        recordingPois: [],
        recordingSensorSamples: sensorSamples,
        recordingSensorSamplesRevision: sensorSamples.length ? 1 : 0,
        draftSavedSensorSamplesRevision: 0,
        draftSaveTimer: null,
        draftSaveMaxWaitTimer: null,
        draftSavePromise: null,
        pendingDraft: null,
        draftSessionId: 0,
        draftStateVersion: 1,
        draftRevision: 0,
        draftSavedRevision: 0,
        draftSavedPointCount: 0,
        draftSavedPointChunkCount: 0,
        draftSavedPoiCount: 0,
        draftSavedSensorSampleCount: 0,
        resetAutoPauseState() {},
        resetSensorRecordingBaselines() {},
        makeElevTracker() { return {}; },
        followedRoute: null,
        showRoutePoisOnMap() {}
    });
    const resetStart = recordingSource.indexOf('function resetRecordingState() {');
    const resetEnd = recordingSource.indexOf('\nfunction resetCadenceDisplay()', resetStart);
    const start = recordingSource.indexOf('function draftMovingMs() {');
    const end = recordingSource.indexOf('\nasync function clearDraft(', start);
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

function activitySelectionContext(lastActivityType = null, gpsReady = true, liveLocationScope = '') {
    let activeGroupScope = Array.isArray(liveLocationScope)
        ? liveLocationScope.find(group => group.active)?.id || liveLocationScope[0]?.id || ''
        : liveLocationScope;
    const liveGroups = Array.isArray(liveLocationScope)
        ? liveLocationScope
        : liveLocationScope ? [{ id: liveLocationScope, name: 'Grupo activo', active: true }] : [];
    class Element {
        constructor() {
            this.children = [];
            this.dataset = {};
            this.attributes = {};
            this.listeners = new Map();
            this.open = false;
            this.disabled = false;
            this.checked = false;
            this.textContent = '';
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
            return [];
        }
        contains(element) { return this.children.includes(element); }
        closest(selector) {
            if (selector === 'button[data-activity-type]' && this.dataset.activityType) return this;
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
        'activity-live-sharing',
        'activity-live-sharing-hint',
        'activity-live-sharing-state',
        'activity-live-sharing-group',
        'activity-live-sharing-group-wrap',
        'activity-live-sharing-scope',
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
        startRecording: (activityType, shareLiveLocation) =>
            calls.push(['startRecording', activityType, ...(shareLiveLocation ? [true] : [])]),
        pauseRecording: () => calls.push(['pauseRecording']),
        resumeRecording: () => calls.push(['resumeRecording']),
        isRecording: false,
        isPaused: false,
        safetyCurrentGroupTrackingScope: () => activeGroupScope,
        liveSharingGroupChoices: () => liveGroups.map(group => ({
            ...group,
            active: group.id === activeGroupScope
        })),
        selectLiveSharingGroup: async groupId => {
            if (!liveGroups.some(group => group.id === groupId)) return false;
            activeGroupScope = groupId;
            return true;
        },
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

test('recording minimums depend on activity and include the exact boundary', async () => {
    for (const [activityType, distance] of [['mtb', 0.5], ['road', 0.5], ['hiking', 0.1], ['running', 0.1], ['horse', 0.2]]) {
        for (const [actualDistance, movingMs, isShort] of [
            [distance - 0.001, 120000, true],
            [distance, 119999, true],
            [distance, 120000, false]
        ]) {
            const { context, calls } = recordingFinishContext({ activityType });
            context.totalDistance = actualDistance;
            context.movingMs = movingMs;
            context.modal = async options => { calls.push(['modal', options]); return false; };
            await context.finishRecording();
            assert.equal(calls.find(([name]) => name === 'modal')[1].variant === 'short-recording', isShort);
            assert.equal(context.isRecording, true);
        }
    }
});

test('short activity decisions preserve, discard or save the recording', async () => {
    for (const choice of [false, 'extra', true]) {
        const { context, calls, savedRoutes } = recordingFinishContext();
        context.totalDistance = 0.01;
        context.movingMs = 1000;
        context.recordingPois = [{ photo: 'existing' }];
        context.modal = async options => { calls.push(['modal', options]); return choice; };
        await context.finishRecording();
        const options = calls.find(([name]) => name === 'modal')[1];
        assert.equal(options.ok, 'Guardar igualmente');
        assert.equal(options.cancel, 'Seguir grabando');
        assert.equal(options.extra, 'Descartar');
        assert.equal(context.isRecording, choice === false);
        assert.equal(calls.some(([name]) => name === 'clearDraft'), choice !== false);
        assert.equal(savedRoutes.length, choice === true ? 1 : 0);
        assert.equal(context.recordingPois[0].photo, 'existing');
        if (choice === true) assert.equal(savedRoutes[0].pois[0].photo, 'existing');
    }
});

test('cancelling finish keeps the active segment time for the next finish attempt', async () => {
    const { context, calls } = recordingFinishContext();
    context.movingMs = 60000;
    context.segStart = Date.now() - 60000;
    context.modal = async options => { calls.push(['modal', options]); return false; };
    await context.finishRecording();
    assert.equal(calls.find(([name]) => name === 'modal')[1].variant, undefined);
    context.segStart = null;
    await context.finishRecording();
    assert.equal(calls.filter(([name]) => name === 'modal')[1][1].variant, undefined);
});

test('recordings on the same day suggest their start time and preserve custom names', async () => {
    const names = [];
    for (const startedAt of ['2026-11-24T08:00:00Z', '2026-11-24T11:00:00Z']) {
        const { context, savedRoutes } = recordingFinishContext();
        context.startedAt = startedAt;
        context.promptRequiredRouteName = async suggestion => suggestion;
        await context.finishRecording();
        names.push(savedRoutes[0].name);
    }
    assert.notEqual(names[0], names[1]);
    assert.match(names[0], /^🚵 MTB · 2026-11-24 · \d{2}:\d{2}$/);

    const duplicate = recordingFinishContext();
    duplicate.context.startedAt = '2026-11-24T08:00:00Z';
    duplicate.savedRoutes.push({ name: names[0] }, { name: `${names[0]} (2)` });
    duplicate.context.promptRequiredRouteName = async suggestion => suggestion;
    await duplicate.context.finishRecording();
    assert.equal(duplicate.savedRoutes[0].name, `${names[0]} (3)`);

    const { context, savedRoutes } = recordingFinishContext();
    context.promptRequiredRouteName = async () => 'Ruta personalizada';
    await context.finishRecording();
    assert.equal(savedRoutes[0].name, '🚵 MTB · Ruta personalizada');
});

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

test('clears the saved draft before waiting for live-location cleanup', async () => {
    const { context, calls } = recordingFinishContext();
    let liveLocationCleanupCount = 0;
    let releaseLiveLocationCleanup;
    let liveLocationCleanupStarted;
    const liveLocationCleanupPending = new Promise(resolve => {
        liveLocationCleanupStarted = resolve;
    });
    context.removeMyLiveLocation = () => {
        calls.push(['removeLiveLocation']);
        liveLocationCleanupCount++;
        if (liveLocationCleanupCount === 2) {
            liveLocationCleanupStarted();
            return new Promise(resolve => { releaseLiveLocationCleanup = resolve; });
        }
        return Promise.resolve();
    };

    const finishing = context.finishRecording();
    try {
        await liveLocationCleanupPending;
        assert.ok(calls.some(([name]) => name === 'clearDraft'));
    } finally {
        releaseLiveLocationCleanup();
        await finishing;
    }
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

    assert.deepEqual(calls, [['get', 'draft'], ['get', 'draft'], ['delete', 'draft']]);
});

test('orphaned native GPS recovery persists the first fix date before checkpointing', async () => {
    const calls = [];
    let recoveryDraft;
    const status = {
        active: false,
        paused: true,
        sessionId: 'orphan-1',
        mode: 'recording',
        pendingCount: 1
    };
    const context = vm.createContext({
        window: {
            MtbNativeGps: {
                isAvailable: () => true,
                async getStatus() { return { ...status }; },
                async pauseSession() {},
                async discardSession() {},
                async flush(options) {
                    calls.push(['flush', options.recordWhilePaused]);
                    await options.onFirstPosition(1001);
                }
            }
        },
        modal: async () => true,
        restoreDraft(draft) {
            recoveryDraft = draft;
            context.startedAt = draft.startedAt;
        },
        async saveDraft() {
            calls.push(['save', context.startedAt, context.draftStateVersion]);
            return true;
        },
        startedAt: null,
        draftStateVersion: 0,
        toast() {},
        console: { warn() {} }
    });
    const start = recordingSource.indexOf('async function recoverOrphanedNativeGpsRecording() {');
    const end = recordingSource.indexOf('\nasync function maybeRestoreDraftForCurrentAccount()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.recoverOrphanedNativeGpsRecording = recoverOrphanedNativeGpsRecording;`,
        context
    );

    await context.recoverOrphanedNativeGpsRecording();

    assert.equal(recoveryDraft.timeStats.timeReconstructionReady, true);
    assert.equal(context.startedAt, new Date(1001).toISOString());
    assert.equal(calls.filter(call => call[0] === 'save').length, 2);
});

test('a draft with invalid chunk hydration is discarded without replacing it', async () => {
    const { context, calls } = draftRestoreContext({
        format: 4,
        pointCount: 1,
        pointChunkCount: 1,
        poiCount: 0,
        sensorSampleCount: 0,
        sensorSampleChunkCount: 0,
        points: []
    });

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['get', 'draft'], ['delete', 'draft']]);
});

test('orphaned native recording positions are recovered into a paused draft with the original first timestamp', async () => {
    let context;
    const calls = [];
    const status = {
        sessionId: 'orphan-recording',
        mode: 'recording',
        active: true,
        paused: false,
        pendingCount: 2
    };
    const nativeGps = {
        isAvailable: () => true,
        async getStatus() { calls.push(['status']); return { ...status }; },
        async pauseSession(id) {
            calls.push(['pause', id]);
            status.paused = true;
            return true;
        },
        async flush(options) {
            calls.push(['flush', options]);
            context.points = [
                [42.1, -8.6, 100, 1700000000000],
                [42.2, -8.7, 110, 1700000001000]
            ];
            await options.onFirstPosition(context.points[0][3]);
        },
        async discardSession() { assert.fail('recovered positions must not be discarded'); }
    };
    const fixture = draftRestoreContext(null, [], true, [], [], null, nativeGps);
    context = fixture.context;
    const saved = [];
    context.saveDraft = async () => {
        saved.push({ startedAt: context.startedAt, stateVersion: context.draftStateVersion });
        return true;
    };
    context.toast = message => calls.push(['toast', message]);

    await context.maybeRestoreDraft();

    assert.equal(context.isRecording, true);
    assert.equal(context.isPaused, true);
    assert.equal(context.recordingNativeGpsSessionId, 'orphan-recording');
    assert.equal(context.startedAt, new Date(1700000000000).toISOString());
    assert.deepEqual(saved.map(item => item.stateVersion), [0, 1]);
    assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call[0] === 'flush'))), [
        'flush', { sessionId: 'orphan-recording', recordWhilePaused: true }
    ]);
    assert.ok(calls.some(call => call[0] === 'toast' && /recuperadas/.test(call[1])));
});

test('cancelling orphan GPS recovery preserves the queue and pauses the recording service', async () => {
    const calls = [];
    const status = {
        sessionId: 'orphan-recording',
        mode: 'recording',
        active: true,
        paused: false,
        pendingCount: 3
    };
    const nativeGps = {
        isAvailable: () => true,
        async getStatus() { return { ...status }; },
        async pauseSession(id) { calls.push(['pause', id]); status.paused = true; return true; },
        async flush() { assert.fail('cancelled recovery must not drain the queue'); },
        async discardSession() { assert.fail('cancelled recovery must preserve the queue'); }
    };
    const fixture = draftRestoreContext(null, [], false, [], [], null, nativeGps);
    fixture.context.toast = message => calls.push(['toast', message]);

    await fixture.context.maybeRestoreDraft();

    assert.equal(status.active, true);
    assert.equal(status.paused, true);
    assert.deepEqual(calls.map(call => call[0]), ['pause', 'toast']);
});

test('orphan route-following GPS queues are not converted into recording drafts', async () => {
    const calls = [];
    const nativeGps = {
        isAvailable: () => true,
        async getStatus() {
            return { sessionId: 'navigation-session', mode: 'following', active: true, paused: false, pendingCount: 4 };
        },
        async pauseSession() { calls.push('pause'); },
        async flush() { calls.push('flush'); }
    };
    const fixture = draftRestoreContext(null, [], true, [], [], null, nativeGps);

    await fixture.context.maybeRestoreDraft();

    assert.deepEqual(fixture.calls, [['get', 'draft']]);
    assert.deepEqual(calls, []);
});

test('a GPS draft with pause separators remains recoverable', async () => {
    const { context, calls } = draftRestoreContext({
        points: [[42.1, -8.6, 100, 1000], null, [42.2, -8.7, 110, 2000]]
    });
    context.restoreDraft = draft => calls.push(['restore', draft.points.length]);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['modal'], ['get', 'draft'], ['restore', 3]]);
});

test('a draft from an unsupported activity is preserved unless deletion is confirmed', async () => {
    const { context, calls } = draftRestoreContext({
        activityType: 'retired',
        points: [[null, null, null, 1700000000000, 140, null, 20, 80, 210]]
    }, [], false);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['modal']]);
});

test('an ownerless draft is not attributed to a signed-in account or overwritten by a new ride', async () => {
    const { context, calls } = draftRestoreContext({
        points: [[42.1, -8.6]]
    });
    context.Cloud = {
        loggedIn: () => true,
        localAccountIdentity: JSON.stringify(['https://server.example', 'user-1'])
    };

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft']]);
    assert.equal(context.recordingProtectedDraftPreserved, true);
});

test('a protected ownerless draft blocks a new recording instead of being overwritten', () => {
    const calls = [];
    const context = vm.createContext({
        recordingProtectedDraftPreserved: true,
        toast(message) { calls.push(message); }
    });
    const start = recordingSource.indexOf('function startRecording(');
    const end = recordingSource.indexOf('\nfunction pauseRecording(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.startRecording = startRecording;`,
        context
    );

    assert.equal(context.startRecording('mtb'), false);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /borrador local conservado/);
});

test('a new recording waits while the draft owner check is still pending', () => {
    const calls = [];
    const context = vm.createContext({
        recordingProtectedDraftPreserved: false,
        draftRestoreOperation: Promise.resolve(),
        toast(message) { calls.push(message); }
    });
    const start = recordingSource.indexOf('function startRecording(');
    const end = recordingSource.indexOf('\nfunction pauseRecording(', start);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.startRecording = startRecording;`,
        context
    );

    assert.equal(context.startRecording('mtb'), false);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /borrador local conservado/);
});

test('a device-scoped draft remains device-scoped when recovered while signed in', async () => {
    const { context, calls } = draftRestoreContext({
        localDataScope: 'device',
        points: [[42.1, -8.6]]
    });
    context.Cloud = {
        loggedIn: () => true,
        localAccountIdentity: JSON.stringify(['https://server.example', 'user-1'])
    };
    context.restoreDraft = draft => calls.push(['restore', draft.localDataScope]);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['modal'], ['get', 'draft'], ['restore', 'device']]);
    assert.equal(context.recordingProtectedDraftPreserved, false);
});

test('a pending draft recovery is invalidated when account deletion begins', async () => {
    const { context, calls } = draftRestoreContext(
        { localDataScope: 'device', points: [[42.1, -8.6]] },
        [], true, [], [], current => {
            current.Cloud.accountDeletionInProgress = true;
        }
    );
    context.restoreDraft = () => calls.push(['restore']);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['modal']]);
});

test('a pending draft recovery is invalidated by an auth generation change', async () => {
    const { context, calls } = draftRestoreContext(
        { localDataScope: 'device', points: [[42.1, -8.6]] },
        [], true, [], [], current => {
            current.Cloud.authGeneration++;
        }
    );
    context.Cloud = {
        accountDeletionInProgress: false,
        authGeneration: 1,
        loggedIn: () => true,
        localAccountIdentity: JSON.stringify(['https://server.example', 'user-1'])
    };
    context.restoreDraft = () => calls.push(['restore']);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['get', 'draft'], ['modal']]);
});

test('a pending draft recovery refuses to restore a draft replaced during the dialog', async () => {
    const draft = {
        localDataScope: 'device',
        points: [[42.1, -8.6]],
        savedAt: 100
    };
    const { context, calls } = draftRestoreContext(draft);
    let reads = 0;
    context.DB.kvGet = async () => {
        reads++;
        return reads === 1 ? draft : { ...draft, savedAt: 200 };
    };
    context.restoreDraft = () => calls.push(['restore']);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['modal']]);
});

test('a pending draft recovery revalidates the session after reading the draft', async () => {
    const draft = { localDataScope: 'device', points: [[42.1, -8.6]] };
    const { context, calls } = draftRestoreContext(draft);
    let reads = 0;
    context.DB.kvGet = async () => {
        reads++;
        if (reads === 1) return draft;
        context.Cloud.accountDeletionInProgress = true;
        return draft;
    };
    context.restoreDraft = () => calls.push(['restore']);

    await context.maybeRestoreDraft();

    assert.deepEqual(calls, [['modal']]);
});

test('account session ready skips draft recovery while a recording is active', () => {
    const listeners = {};
    const calls = [];
    const context = vm.createContext({
        document: {
            addEventListener(name, handler) { listeners[name] = handler; }
        },
        isRecording: true,
        maybeRestoreDraft() { calls.push('restore'); },
        clearInterval() {},
        timerInterval: null,
        clearBgWatcherRecovery() {},
        async saveDraft() {},
        startTimerDisplay() {},
        acquireWake() {},
        console: { error() {} }
    });
    const start = recordingSource.indexOf("if (typeof document !== 'undefined') {");
    const end = recordingSource.indexOf("\nif (typeof window !== 'undefined')", start);
    vm.runInContext(recordingSource.slice(start, end), context);

    listeners['senda:account-session-ready']();

    assert.deepEqual(calls, []);
});

test('draft recovery returns without effects while a recording is active', async () => {
    const calls = [];
    const context = vm.createContext({
        isRecording: true,
        Cloud: { accountDeletionInProgress: false },
        draftRestoreOperation: null,
        maybeRestoreDraftForCurrentAccount() { calls.push('restore'); }
    });
    const start = recordingSource.indexOf('function maybeRestoreDraft() {');
    const end = recordingSource.indexOf('\nif (typeof document', start);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.maybeRestoreDraft = maybeRestoreDraft;`,
        context
    );

    assert.equal(await context.maybeRestoreDraft(), false);
    assert.deepEqual(calls, []);
});

test('legacy indoor drafts are retained unless deletion is confirmed, even without sensor samples', async () => {
    for (const sensorSamples of [
        [{ elapsedSec: 5, heartRateBpm: 140 }],
        [],
        undefined
    ]) {
        const draft = { indoor: true, activityType: 'mtb', points: [], sensorSamples };
        const retained = draftRestoreContext(draft, [], false);
        await retained.context.maybeRestoreDraft();
        assert.deepEqual(retained.calls, [['get', 'draft'], ['modal']]);
        assert.equal(retained.context.recordingLegacyIndoorDraftPreserved, true);

        const discarded = draftRestoreContext(draft, [], true);
        await discarded.context.maybeRestoreDraft();
        assert.deepEqual(discarded.calls, [['get', 'draft'], ['modal'], ['get', 'draft'], ['delete', 'draft']]);
        assert.equal(discarded.context.recordingLegacyIndoorDraftPreserved, false);
    }
});

test('a new recording asks before replacing a retained indoor draft', async () => {
    const calls = [];
    const start = recordingSource.indexOf('function confirmDiscardLegacyIndoorDraftBeforeRecording(');
    const end = recordingSource.indexOf('\nfunction pauseRecording(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const context = vm.createContext({
        recordingLegacyIndoorDraftPreserved: true,
        appExitInProgress: true,
        async modal(options) {
            calls.push(['modal', options.ok, options.cancel]);
            return false;
        },
        async clearDraft(options) { calls.push(['clearDraft', options]); return true; },
        console: { warn() {} },
        toast() {}
    });
    vm.runInContext(recordingSource.slice(start, end), context);

    assert.equal(context.startRecording('mtb'), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [['modal', 'Eliminar y empezar', 'Conservar']]);
    assert.equal(context.recordingLegacyIndoorDraftPreserved, true);
});

test('restoring a GPS draft splits the rendered track at null separators', () => {
    let renderedSegments;
    const context = vm.createContext({
        ACTIVITY_TYPES: { mtb: {} },
        points: [],
        routePolylines: [],
        following: false,
        autoPaused: false,
        draftSavedPointCount: 0,
        draftSavedPoiCount: 0,
        draftSavedSensorSampleCount: 0,
        recordingPois: [],
        recordingSensorSamples: [],
        recordingGpsInterruption: null,
        followedRoute: null,
        resetRecordingState() {},
        routePoiCoordinatesValid: () => true,
        isValidRecordingSensorSample: () => true,
        showRoutePoisOnMap() {},
        activityTypeFromName: () => null,
        elev: { reset() {}, add() {}, gain: 0 },
        $: () => ({ textContent: '' }),
        fmtClock: () => '00:00',
        totalSec: () => 0,
        recordingTimeTracker: null,
        createRecordingTimeTracker,
        recordedMovingSec: () => 0,
        resetCadenceDisplay() {},
        setBtnState() {},
        startTimers() {},
        pauseTimers() {},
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
        format: 3,
        activityType: 'mtb',
        autoPaused: true,
        gpsInterruption: {
            reason: 'heartbeat-timeout',
            detectedAt: 1700000000000,
            replayPendingFixes: true
        },
        pois: [{ lat: 42, lng: -8 }],
        sensorSamples: [{ elapsedSec: 5 }],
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
    assert.equal(context.draftSavedPoiCount, 1);
    assert.equal(context.draftSavedSensorSampleCount, 1);
    assert.equal(context.autoPaused, true);
    assert.deepEqual(JSON.parse(JSON.stringify(context.recordingGpsInterruption)), {
        reason: 'heartbeat-timeout',
        detectedAt: 1700000000000,
        replayPendingFixes: true
    });
});

test('recovering an auto-paused draft drains queued fixes without adding them to the track', async () => {
    let flushOptions;
    const { context } = draftRestoreContext({
        nativeGpsSessionId: 'ride-auto-paused',
        nativeGpsLastSequence: 0,
        autoPaused: true,
        totalDistance: 0,
        points: []
    });
    context.window = {
        MtbNativeGps: {
            isAvailable: () => true,
            async getStatus() { return { sessionId: 'ride-auto-paused', mode: 'recording' }; },
            async pauseSession() {},
            async flush(options) { flushOptions = options; }
        }
    };
    context.nativeGpsRecordingSessionAvailable = () => true;
    context.restoreDraft = draft => {
        context.isRecording = true;
        context.autoPaused = draft.autoPaused;
    };
    context.saveDraft = async () => true;

    await context.maybeRestoreDraft();

    assert.equal(context.autoPaused, true);
    assert.equal(flushOptions.recordWhilePaused, false);
});

test('draft autosaves persist only new point chunks and small metadata', async () => {
    const points = Array.from({ length: 600 }, (_, index) => [42, -8, null, index, null]);
    const { context, writes } = draftSaveContext(points);

    await context.saveDraft();
    assert.equal(writes[0].draft.format, 4);
    assert.equal(writes[0].draft.garageBikeId, 'bike-2');
    assert.equal(writes[0].draft.autoPaused, false);
    assert.equal('points' in writes[0].draft, false);
    assert.deepEqual(Array.from(writes[0].pointChunks, chunk => chunk.points.length), [500, 100]);
    assert.equal(writes[0].draft.pointChunkCount, 2);

    context.points.push([42, -8, null, 600, null], [42, -8, null, 601, null]);
    context.draftStateVersion++;
    await context.saveDraft();
    assert.deepEqual(
        Array.from(writes[1].pointChunks, chunk => [chunk.index, chunk.points.length]),
        [[2, 2]]
    );
    assert.equal(writes[1].draft.pointChunkCount, 3);

    context.movingMs += 1000;
    await context.saveDraft();
    assert.equal(writes[2].pointChunks.length, 0);
    assert.equal(writes[2].draft.pointChunkCount, 3);

    const restored = draftSaveContext(points);
    restored.context.draftSavedPointCount = points.length;
    restored.context.draftSavedPointChunkCount = 2;
    restored.context.points.push([42, -8, null, 602, null]);
    await restored.context.saveDraft();
    assert.deepEqual(
        Array.from(restored.writes[0].pointChunks, chunk => [chunk.index, chunk.points.length]),
        [[2, 1]]
    );
});

test('draft autosaves preserve automatic pause state for GPS queue recovery', async () => {
    const { context, writes } = draftSaveContext([]);
    context.autoPaused = true;

    await context.saveDraft();

    assert.equal(writes[0].draft.autoPaused, true);
});

test('draft snapshots preserve queued-fix replay eligibility after GPS interruption', async () => {
    const { context, writes } = draftSaveContext([]);
    context.recordingGpsInterruption = {
        reason: 'heartbeat-timeout',
        detectedAt: 1700000000000,
        replayPendingFixes: true
    };

    await context.saveDraft();

    assert.equal(writes[0].draft.gpsInterruption.replayPendingFixes, true);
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
        Array.from(writes[1].pointChunks, chunk => [chunk.index, chunk.points.length]),
        [[0, 2]]
    );
    assert.equal(context.draftSavedPointCount, 2);
    assert.equal(context.draftSavedRevision, 1);
});

test('draft snapshots preserve and isolate sensor samples', async () => {
    const samples = [{ elapsedSec: 5, heartRateBpm: 140, powerWatts: 210 }];
    const { context, writes } = draftSaveContext([], samples);

    await context.saveDraft();
    samples[0].powerWatts = 300;

    assert.equal('sensorSamples' in writes[0].draft, false);
    assert.deepEqual(JSON.parse(JSON.stringify(writes[0].sensorSampleChunks[0].samples)), [
        { elapsedSec: 5, heartRateBpm: 140, powerWatts: 210 }
    ]);
});

test('draft autosaves append new POIs and sensor samples without copying prior photo data', async () => {
    const firstPoi = { lat: 42, lng: -8, photo: `data:image/jpeg;base64,${'a'.repeat(1000)}` };
    const secondPoi = { lat: 43, lng: -9, photo: `data:image/jpeg;base64,${'b'.repeat(1000)}` };
    const samples = Array.from({ length: 510 }, (_, index) => ({
        elapsedSec: index * 5,
        heartRateBpm: 140
    }));
    const { context, writes } = draftSaveContext([], samples);
    context.recordingPois.push(firstPoi);

    await context.saveDraft();
    assert.equal(writes[0].draft.format, 4);
    assert.equal('pois' in writes[0].draft, false);
    assert.equal('sensorSamples' in writes[0].draft, false);
    assert.deepEqual(Array.from(writes[0].poiChunks, chunk => chunk.index), [0]);
    assert.deepEqual(Array.from(writes[0].sensorSampleChunks, chunk => [chunk.index, chunk.samples.length]), [
        [0, 500], [1, 10]
    ]);

    context.recordingPois.push(secondPoi);
    context.recordingSensorSamples.push({ elapsedSec: 2550, heartRateBpm: 141 });
    context.recordingSensorSamplesRevision++;
    context.draftStateVersion++;
    await context.saveDraft();

    assert.deepEqual(Array.from(writes[1].poiChunks, chunk => chunk.index), [1]);
    assert.deepEqual(Array.from(writes[1].sensorSampleChunks, chunk => [chunk.index, chunk.samples.length]), [
        [1, 11]
    ]);
});

test('draft checkpoints do not rewrite unchanged sensor sample chunks', async () => {
    const samples = [{ elapsedSec: 5, heartRateBpm: 140 }];
    const { context, writes } = draftSaveContext([], samples);

    await context.saveDraft();
    context.draftStateVersion++;
    await context.saveDraft();

    assert.equal(writes.length, 2);
    assert.equal(writes[0].sensorSampleChunks.length, 1);
    assert.equal(Array.from(writes[1].sensorSampleChunks).length, 0);
});

test('draft snapshots preserve the time categories for recovery', async () => {
    const { context, writes } = draftSaveContext([]);
    const tracker = createRecordingTimeTracker(null, Date.now() - 4000);
    tracker.observe('wheel', 0, Date.now() - 3000);
    context.recordingTimeTracker = tracker;
    await context.saveDraft();
    assert.ok(writes[0].draft.timeStats.unknownMs >= 1000);
    assert.ok(writes[0].draft.timeStats.stoppedMs >= 3000);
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

test('format-three drafts hydrate POIs and sensor sample chunks and reject missing chunks', async () => {
    const poi = { lat: 42, lng: -8, photo: 'data:image/jpeg;base64,photo' };
    const samples = [{ elapsedSec: 5, heartRateBpm: 142 }];
    const draft = {
        format: 3,
        pointCount: 1,
        pointChunkCount: 1,
        poiCount: 1,
        sensorSampleCount: 1,
        sensorSampleChunkCount: 1,
    };
    const { context } = draftRestoreContext(
        draft,
        [{ index: 0, points: [[42, -8, null, 1000, null]] }],
        true,
        [{ index: 0, poi }],
        [{ index: 0, samples }]
    );

    const hydrated = await context.hydrateDraft(draft);
    assert.deepEqual(JSON.parse(JSON.stringify(hydrated.pois)), [poi]);
    assert.deepEqual(JSON.parse(JSON.stringify(hydrated.sensorSamples)), samples);
    assert.equal(await context.hydrateDraft({ ...draft, poiCount: 2 }), null);
});

test('format-four drafts hydrate append-only point chunks', async () => {
    const points = Array.from({ length: 503 }, (_, index) => [42, -8, null, index, null]);
    const draft = {
        format: 4,
        pointCount: 503,
        pointChunkCount: 3,
        poiCount: 0,
        sensorSampleCount: 0,
        sensorSampleChunkCount: 0
    };
    const { context } = draftRestoreContext(draft, [
        { index: 0, points: points.slice(0, 500) },
        { index: 1, points: points.slice(500, 501) },
        { index: 2, points: points.slice(501) }
    ]);

    const hydrated = await context.hydrateDraft(draft);
    assert.equal(hydrated.points.length, 503);
    assert.deepEqual(hydrated.points[501], points[501]);
    assert.equal(await context.hydrateDraft({ ...draft, pointChunkCount: 2 }), null);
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
    assert.equal(elements['activity-live-sharing'].disabled, true);
    assert.deepEqual(options.children.map(option => option.dataset.activityType), ['mtb', 'hiking', 'road', 'horse', 'running']);
    assert.ok(options.children.every(option => option.children[0].children[0].src.startsWith('app/activity-icons/')));
    const mountainBike = options.children[0];
    assert.equal(mountainBike.attributes['aria-pressed'], 'true');
    assert.deepEqual(calls, []);

    const road = options.children.find(option => option.dataset.activityType === 'road');
    await options.trigger('click', { target: road });
    assert.equal(road.attributes['aria-pressed'], 'true');
    assert.equal(mountainBike.attributes['aria-pressed'], 'false');
    assert.deepEqual(calls, []);

    await elements['activity-type-start'].trigger('click');

    assert.equal(dialog.open, false);
    assert.deepEqual(calls, [
        ['gpsPrepareForRecording'],
        ['startRecording', 'road']
    ]);
});

test('live sharing is opt-in per activity and switches to only the selected member group', async () => {
    const groups = [
        { id: 'group-one', name: 'Grupo uno', active: true },
        { id: 'group-two', name: 'Grupo dos', active: false }
    ];
    const { context, elements, calls } = activitySelectionContext(null, true, groups);
    const button = elements['activity-live-sharing'];
    const groupSelect = elements['activity-live-sharing-group'];

    await elements['btn-start'].trigger('click');
    assert.equal(button.disabled, false);
    assert.equal(button.attributes['aria-pressed'], 'false');
    assert.equal(elements['activity-live-sharing-group-wrap'].hidden, true);

    await button.trigger('click');
    assert.equal(button.attributes['aria-pressed'], 'true');
    assert.equal(elements['activity-live-sharing-group-wrap'].hidden, false);
    assert.deepEqual(groupSelect.children.map(option => option.value), ['group-one', 'group-two']);
    groupSelect.value = 'group-two';
    await groupSelect.trigger('change');
    await elements['activity-type-start'].trigger('click');

    assert.deepEqual(calls, [
        ['gpsPrepareForRecording'],
        ['startRecording', 'mtb', true]
    ]);
    assert.equal(context.safetyCurrentGroupTrackingScope(), 'group-two');

    await elements['btn-start'].trigger('click');
    assert.equal(button.attributes['aria-pressed'], 'false');
    assert.equal(groupSelect.value, 'group-two');
});

test('live sharing requires the opted-in session, group scope, and an active outdoor recording', () => {
    let activeScope = 'server|user|group-one';
    const context = vm.createContext({
        recordingLiveLocationEnabled: true,
        recordingLiveLocationScope: 'server|user|group-one',
        isRecording: true,
        isPaused: false,
        safetyCurrentGroupTrackingScope: () => activeScope
    });
    const start = recordingSource.indexOf('function recordingLiveLocationAllowed() {');
    const end = recordingSource.indexOf('\nfunction clearRoutePolylines()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(recordingSource.slice(start, end), context);

    assert.equal(context.recordingLiveLocationAllowed(), true);
    activeScope = 'server|user|group-two';
    assert.equal(context.recordingLiveLocationAllowed(), false);
    activeScope = 'server|user|group-one';
    context.isPaused = true;
    assert.equal(context.recordingLiveLocationAllowed(), false);
    context.isPaused = false;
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
        ['startRecording', 'mtb']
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

test('starting a route during session restoration keeps it device-scoped', () => {
    const calls = [];
    const context = vm.createContext({
        appExitInProgress: false,
        unlockOffRouteSound() {},
        navigator: { vibrate: null },
        localStorage: { getItem: () => '0' },
        Cloud: {
            sessionState: 'pending',
            server: 'https://server.example',
            uid: 'cached-user',
            loggedIn: () => false,
            localAccountIdentity: ''
        },
        resetRecordingState() {},
        batteryWarnings: { clear() {} },
        batteryPollAt: 0,
        $: () => ({ textContent: '' }),
        ACTIVITY_TYPES: { mtb: {}, horse: {} },
        recordingActivityType: 'mtb',
        recordingAccountOwnerIdentity: '',
        recordingLocalDataScope: '',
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
        followedRoute: { hasReachedRoute: true },
        updateCenterBtn() {},
        publishMyLocation() {},
        startTrackingSafely() { calls.push(['tracking']); }
    });
    const start = recordingSource.indexOf('function startRecording(activityType, shareLiveLocation = false) {');
    const end = recordingSource.indexOf('\nfunction pauseRecording(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.startRecording('horse');

    assert.equal(context.recordingActivityType, 'horse');
    assert.equal(context.recordingAccountOwnerIdentity, '');
    assert.equal(context.recordingLocalDataScope, 'device');
    assert.deepEqual(calls, [['remember', 'horse'], ['tracking']]);
    assert.equal(context.followedRoute.hasReachedRoute, false);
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
        nativeGpsRecordingSessionAvailable: () => false,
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
        GPS_MAX_ACC_M: 50,
        GPS_MIN_STEP_M: 4,
        dist: () => 0,
        gpsSpeedFromFix: () => null,
        resolveGpsSpeedKmh,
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

test('GPS rendering respects manual map position and ignores coarse recenter fixes', () => {
    const viewChanges = [];
    const pans = [];
    const context = vm.createContext({
        firstFix: true,
        gpsRecenterPending: true,
        following: false,
        mapRotationEnabled: false,
        currentPage: 0,
        isRecording: false,
        isPaused: false,
        totalDistance: 0,
        elev: { gain: 0 },
        userMarker: { setLatLng() {} },
        GPS_RECENTER_ACCURACY_M: 100,
        map: {
            latLngToContainerPoint: () => ({ x: 1000, y: 50 }),
            getSize: () => ({ x: 100, y: 100 }),
            getZoom: () => 14,
            setView: (...args) => viewChanges.push(args),
            panTo: (...args) => pans.push(args)
        },
        $: () => ({ textContent: '' }),
        displayedSpeedKmh: value => value,
        updateCenterBtn() {},
        renderPendingRoutePoints() {},
        appStateUpdate() {}
    });
    const start = gpsSource.indexOf('function renderGpsVisualUpdate(state) {');
    const end = gpsSource.indexOf('\nfunction clearGpsWatch()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(gpsSource.slice(start, end), context);

    context.renderGpsVisualUpdate({ ll: [42, -8], speedKmh: 0, heading: null, accuracy: 5 });
    assert.equal(viewChanges.length, 0);
    assert.equal(pans.length, 0);

    context.following = true;
    context.renderGpsVisualUpdate({ ll: [42, -8], speedKmh: 0, heading: null, accuracy: 150 });
    assert.equal(viewChanges.length, 0);
    assert.equal(pans.length, 0);

    context.renderGpsVisualUpdate({ ll: [42, -8], speedKmh: 0, heading: null, accuracy: 5 });
    assert.equal(viewChanges.length, 1);
    assert.equal(pans.length, 1);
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

test('recording time separates movement, stops and missing data', () => {
    const tracker = createRecordingTimeTracker(null, 1000);
    tracker.observe('gps', 12, 1000);
    tracker.observe('gps', 0, 4000);
    tracker.snapshot(12000);
    tracker.pause(true, 12000);
    tracker.pause(false, 14000);
    const result = tracker.snapshot(15000);
    assert.equal(result.movingMs, 3000);
    assert.equal(result.stoppedMs, 7000);
    assert.equal(result.unknownMs, 4000);
});

test('recording time prefers fresh wheel speed and preserves unknown recovery time', () => {
    const tracker = createRecordingTimeTracker(null, 0);
    tracker.observe('gps', 0, 0);
    tracker.observe('wheel', 10, 1000);
    const saved = tracker.snapshot(4000);
    const recovered = createRecordingTimeTracker(saved, 9000).snapshot(10000);
    assert.equal(recovered.movingMs, 3000);
    assert.equal(recovered.stoppedMs, 1000);
    assert.equal(recovered.unknownMs, 6000);
});

test('outdoor time reconstruction recovers movement from a burst of delayed fixes', () => {
    const startedAt = 100000;
    const points = Array.from({ length: 60 }, (_, index) => [
        42, -8, 100, startedAt + index * 1000, null, null,
        index < 30 ? 12 : 0, null, null
    ]);

    const stats = reconstructOutdoorRecordingTimeStats(
        points,
        startedAt,
        startedAt + 59000,
        { timeReconstructionReady: true, pausedMs: 0 }
    );

    assert.equal(stats.movingMs, 29000);
    assert.equal(stats.stoppedMs, 30000);
    assert.equal(stats.unknownMs, 0);
});

test('outdoor time reconstruction preserves tracker-confirmed stationary time without track points', () => {
    const startedAt = 100000;
    const finishedAt = startedAt + 20000;
    const tracker = createRecordingTimeTracker(null, startedAt);
    for (let at = startedAt; at <= finishedAt; at += 1000) {
        tracker.observe('gps', 0, at);
    }

    const stats = reconstructOutdoorRecordingTimeStats(
        [],
        startedAt,
        finishedAt,
        tracker.snapshot(finishedAt)
    );

    assert.equal(stats.movingMs, 0);
    assert.equal(stats.stoppedMs, 20000);
    assert.equal(stats.unknownMs, 0);
});

test('outdoor reconstruction does not double-count tracker stops overlapping movement fixes', () => {
    const startedAt = 100000;
    const points = Array.from({ length: 5 }, (_, index) => [
        42, -8, 100, startedAt + (index + 1) * 1000, null, null, 12, null, null
    ]);

    const stats = reconstructOutdoorRecordingTimeStats(
        points,
        startedAt,
        startedAt + 10000,
        { timeReconstructionReady: true, stoppedMs: 5000, pausedMs: 0 }
    );

    assert.equal(stats.movingMs, 4000);
    assert.equal(stats.stoppedMs, 1000);
    assert.equal(stats.unknownMs, 5000);
});

test('outdoor time reconstruction leaves long GPS gaps unknown and preserves explicit pauses', () => {
    const startedAt = 100000;
    const tracker = createRecordingTimeTracker(null, startedAt);
    tracker.pause(true, startedAt + 9000);
    tracker.pause(false, startedAt + 14000);
    const points = [
        [42, -8, 100, startedAt, null, null, 10, null, null],
        [42, -8, 100, startedAt + 1000, null, null, 10, null, null],
        [42, -8, 100, startedAt + 2000, null, null, 10, null, null],
        [42, -8, 100, startedAt + 22000, null, 1, 10, null, null],
        [42, -8, 100, startedAt + 23000, null, null, 10, null, null]
    ];

    const stats = reconstructOutdoorRecordingTimeStats(
        points,
        startedAt,
        startedAt + 23000,
        tracker.snapshot(startedAt + 23000)
    );

    assert.equal(stats.movingMs, 3000);
    assert.equal(stats.stoppedMs, 5000);
    assert.equal(stats.unknownMs, 15000);
    assert.equal(stats.gpsGapCount, 1);
    assert.equal(stats.gpsGapDurationMs, 20000);
});

test('a native GPS interruption pauses recording and keeps a manual-resume reason in the draft state', () => {
    const interruptions = [];
    const context = vm.createContext({
        isRecording: true,
        isPaused: false,
        autoPaused: false,
        recordingGpsInterruption: null,
        recordingPendingGpsGap: null,
        recordingGpsGapSummary: { count: 0, durationMs: 0, byReason: {} },
        draftStateVersion: 4,
        window: {
            MtbNativeGps: {
                isInterrupted: () => false,
                requireManualResume: () => interruptions.push('manual-resume-required')
            }
        },
        pauseRecording() {
            interruptions.push('paused');
            context.isPaused = true;
        },
        renderRecordingGpsInterruption() {
            interruptions.push('rendered');
        },
        scheduleDraftSave(delay) {
            interruptions.push(['saved', delay]);
        },
        Date
    });
    const start = recordingSource.indexOf('function recordingHandleNativeGpsInterruption(reason) {');
    const end = recordingSource.indexOf('\nfunction recordingResolveGpsGap', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.recordingHandleNativeGpsInterruption('user-stopped');

    assert.equal(context.isPaused, true);
    assert.equal(context.recordingGpsInterruption.reason, 'user-stopped');
    assert.equal(context.recordingGpsInterruption.replayPendingFixes, true);
    assert.equal(context.recordingPendingGpsGap.reason, 'user-stopped');
    context.recordingHandleNativeGpsInterruption('user-stopped');
    assert.equal(context.recordingGpsInterruption.replayPendingFixes, true);
    assert.equal(context.recordingPendingGpsGap.notBeforeMs, context.recordingGpsInterruption.detectedAt);
    assert.ok(interruptions.includes('manual-resume-required'));
    assert.ok(interruptions.includes('paused'));
    assert.ok(interruptions.some(call => Array.isArray(call) && call[0] === 'saved' && call[1] === 0));
});

test('a GPS interruption while already paused does not replay following-only fixes', () => {
    const context = vm.createContext({
        isRecording: true,
        isPaused: true,
        autoPaused: false,
        recordingGpsInterruption: null,
        recordingPendingGpsGap: null,
        recordingGpsGapSummary: { count: 0, durationMs: 0, byReason: {} },
        draftStateVersion: 0,
        window: { MtbNativeGps: { isInterrupted: () => true } },
        pauseRecording() { assert.fail('an already paused recording must not be paused again'); },
        renderRecordingGpsInterruption() {},
        scheduleDraftSave() {},
        Date
    });
    const start = recordingSource.indexOf('function recordingHandleNativeGpsInterruption(reason) {');
    const end = recordingSource.indexOf('\nfunction recordingResolveGpsGap', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.recordingHandleNativeGpsInterruption('heartbeat-timeout');

    assert.equal(context.recordingGpsInterruption.replayPendingFixes, false);
});

test('automatic pause triggers after the movement timeout only while GPS fixes are fresh', () => {
    const intervals = [];
    const pauses = [];
    let now = 100000;
    const context = vm.createContext({
        autoPauseInterval: 4,
        autoPauseLastSignalAt: now - 1000,
        autoPauseLastMovementAt: now - 20000,
        AUTO_PAUSE_AFTER_MS: 20000,
        AUTO_PAUSE_SIGNAL_STALE_MS: 15000,
        isRecording: true,
        isPaused: false,
        Date: { now: () => now },
        clearInterval() {},
        setInterval(callback) { intervals.push(callback); return intervals.length; }
    });
    context.pauseRecording = automatic => pauses.push(automatic);
    const start = recordingSource.indexOf('function autoPauseMovementThreshold(');
    const end = recordingSource.indexOf('\nfunction resetAutoPauseState()', start);
    vm.runInContext(recordingSource.slice(start, end), context);
    context.startAutoPauseMonitor();
    assert.equal(intervals.length, 1);
    intervals[0]();
    assert.deepEqual(pauses, [true]);

    now += 16000;
    intervals[0]();
    assert.deepEqual(pauses, [true]);
});

test('automatic pause movement state ignores stale and out-of-order fixes', () => {
    let now = 100000;
    const context = vm.createContext({
        Date: { now: () => now },
        AUTO_PAUSE_SIGNAL_STALE_MS: 15000,
        AUTO_PAUSE_MOVEMENT_SPEED_KMH: 1.8,
        autoPauseAnchor: null,
        autoPauseLastPosition: null,
        autoPauseLastMovementAt: null,
        autoPauseLastSignalAt: null,
        autoPauseResumeCandidate: null,
        dist: () => 0
    });
    const start = recordingSource.indexOf('function autoPauseMovementThreshold(');
    const end = recordingSource.indexOf('\nfunction startAutoPauseMonitor()', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.updateAutoPauseMovement([42, -8], 5, now - 16000, 0, true);
    assert.equal(context.autoPauseLastSignalAt, null);

    context.updateAutoPauseMovement([42, -8], 5, now - 1000, 0, true);
    const lastMovementAt = context.autoPauseLastMovementAt;
    context.updateAutoPauseMovement([42, -8], 5, now - 2000, 0, true);
    assert.equal(context.autoPauseLastSignalAt, now - 1000);
    assert.equal(context.autoPauseLastMovementAt, lastMovementAt);
});

test('native GPS shares one service between route navigation and recording modes', async () => {
    async function startWatcher({
        recording = false,
        paused = false,
        autoPaused = false,
        followed = true,
        recordingSessionId = null,
        navigationSessionId = null
    } = {}) {
        const calls = [];
        let currentSessionId = navigationSessionId || recordingSessionId;
        let context;
        const nativeGps = {
            isAvailable: () => true,
            getSessionId: () => currentSessionId,
            async getStatus() {
                return { active: Boolean(currentSessionId), sessionId: currentSessionId };
            },
            async discardSession(sessionId) {
                calls.push(['discard', sessionId]);
                currentSessionId = null;
                return true;
            },
            async start(options) {
                calls.push(['nativeStart', options]);
                currentSessionId = context.recordingNativeGpsSessionId
                    || context.navigationNativeGpsSessionId;
                return true;
            }
        };
        context = vm.createContext({
            isRecording: recording,
            isPaused: paused,
            autoPaused,
            followedRoute: followed ? { id: 'route-1' } : null,
            recordingNativeGpsSessionId: recordingSessionId,
            recordingNativeGpsLastSequence: 0,
            recordingNativeGpsPendingSequence: null,
            navigationNativeGpsSessionId: navigationSessionId,
            navigationNativeGpsLastSequence: 0,
            nativeGpsLifecyclePromise: Promise.resolve(),
            gpsNativeStartPending: false,
            appExitInProgress: false,
            window: { MtbNativeGps: nativeGps },
            document: { visibilityState: 'hidden' },
            localStorage: { removeItem() {} },
            gpsBackgroundService: {
                async stop() { calls.push(['legacyStop']); },
                async start() { calls.push(['legacyStart']); return true; }
            },
            startGps() {},
            console: { warn() {} }
        });
        const start = recordingSource.indexOf('function nativeGpsRecordingSessionAvailable() {');
        const end = recordingSource.indexOf('\nfunction clearBgWatcherRecovery()', start);
        vm.runInContext(recordingSource.slice(start, end), context);
        await context.startBgWatcher();
        return { calls, context };
    }

    const navigationOnly = await startWatcher();
    assert.ok(navigationOnly.context.navigationNativeGpsSessionId);
    assert.deepEqual(
        JSON.parse(JSON.stringify(navigationOnly.calls.find(([name]) => name === 'nativeStart')[1])),
        { mode: 'following', lowPower: false, paused: false, recordWhilePaused: false }
    );
    assert.equal(navigationOnly.calls.some(([name]) => name === 'legacyStart'), false);
    const navigationSessionId = navigationOnly.context.navigationNativeGpsSessionId;
    await navigationOnly.context.stopBgWatcher({ resumeForegroundGps: false });
    assert.ok(navigationOnly.calls.some(([name, id]) => name === 'discard' && id === navigationSessionId));
    assert.equal(navigationOnly.context.navigationNativeGpsSessionId, null);

    const recordingAndNavigation = await startWatcher({
        recording: true,
        recordingSessionId: 'ride-1'
    });
    assert.equal(recordingAndNavigation.context.navigationNativeGpsSessionId, null);
    assert.deepEqual(
        JSON.parse(JSON.stringify(recordingAndNavigation.calls.find(([name]) => name === 'nativeStart')[1])),
        { mode: 'recording', lowPower: false, paused: false, recordWhilePaused: false }
    );

    const manuallyPaused = await startWatcher({
        recording: true,
        paused: true,
        recordingSessionId: 'ride-paused'
    });
    assert.deepEqual(
        JSON.parse(JSON.stringify(manuallyPaused.calls.find(([name]) => name === 'nativeStart')[1])),
        { mode: 'following', lowPower: false, paused: false, recordWhilePaused: true }
    );

    const automaticallyPaused = await startWatcher({
        recording: true,
        paused: true,
        autoPaused: true,
        recordingSessionId: 'ride-auto-paused'
    });
    assert.deepEqual(
        JSON.parse(JSON.stringify(automaticallyPaused.calls.find(([name]) => name === 'nativeStart')[1])),
        { mode: 'recording', lowPower: true, paused: false, recordWhilePaused: false }
    );
});

test('automatic and manual pauses release the wake lock', () => {
    const calls = [];
    const context = vm.createContext({
        AUTO_PAUSE_AFTER_MS: 20000,
        isRecording: true,
        isPaused: false,
        autoPaused: false,
        autoPauseLastMovementAt: Date.now(),
        autoPauseLastPosition: null,
        autoPauseAnchor: null,
        autoPauseResumeCandidate: null,
        followedRoute: null,
        segStart: null,
        movingMs: 0,
        recordingTimeTracker: null,
        nativeGpsRecordingSessionAvailable: () => false,
        resetCadenceDisplay() {},
        resetSensorRecordingBaselines() {},
        refreshGpsMode() {},
        stopAutoPauseMonitor() {},
        pauseTimers() {},
        stopRideAdvisories() {},
        releaseWake() { calls.push('releaseWake'); },
        stopBgWatcher() {},
        removeMyLiveLocation() {},
        setBtnState() {},
        navigator: { vibrate: null },
        localStorage: { getItem: () => '0' },
        $: () => ({ textContent: '' }),
        scheduleDraftSave() {},
        safetyRender() {},
        toast() {}
    });
    const start = recordingSource.indexOf('function pauseRecording(automatic = false) {');
    const end = recordingSource.indexOf('\nfunction resumeRecording(', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.pauseRecording(true);
    assert.deepEqual(calls, ['releaseWake']);

    calls.length = 0;
    context.isPaused = false;
    context.pauseRecording(false);
    assert.deepEqual(calls, ['releaseWake']);
});


test('clearDraft keeps its tolerant default but can surface deletion failures', async () => {
    const error = new Error('storage unavailable');
    const warnings = [];
    const context = vm.createContext({
        DB: { async kvClearDraft() { throw error; } },
        clearTimeout() {},
        console: { warn(...args) { warnings.push(args); } },
        draftSaveTimer: null,
        draftSaveMaxWaitTimer: null,
        pendingDraft: null,
        draftSavePromise: null,
        recordingNativeGpsSessionId: null
    });
    const start = recordingSource.indexOf('async function clearDraft(');
    const end = recordingSource.indexOf('\nfunction buildSegments(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.clearDraft = clearDraft;`,
        context
    );

    await assert.doesNotReject(context.clearDraft());
    await assert.rejects(context.clearDraft({ throwOnError: true }), error);
    assert.equal(warnings.length, 2);
});

test('clearDraft strict mode propagates pending-save and native-session failures', async () => {
    const discardError = new Error('native cleanup failed');
    const context = vm.createContext({
        clearTimeout() {},
        console: { warn() {} },
        toast() {},
        draftSaveTimer: null,
        draftSaveMaxWaitTimer: null,
        pendingDraft: null,
        draftSavePromise: Promise.resolve(false),
        recordingNativeGpsSessionId: null
    });
    const start = recordingSource.indexOf('async function clearDraft(');
    const end = recordingSource.indexOf('\nfunction buildSegments(', start);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.clearDraft = clearDraft;`,
        context
    );

    assert.equal(await context.clearDraft(), false);
    await assert.rejects(context.clearDraft({ throwOnError: true }), /última posición GPS/);

    context.draftSavePromise = null;
    context.recordingNativeGpsSessionId = 'session-1';
    context.nativeGpsLifecyclePromise = Promise.resolve();
    context.window = {
        MtbNativeGps: {
            isAvailable: () => true,
            async discardSession() { throw discardError; }
        }
    };
    assert.equal(await context.clearDraft(), false);
    await assert.rejects(context.clearDraft({ throwOnError: true }), discardError);
});

test('account deletion waits for an in-flight draft write and then clears it even if that write failed', async () => {
    const calls = [];
    const context = vm.createContext({
        DB: { async kvClearDraft() { calls.push('clear'); } },
        clearTimeout() {},
        console: { warn() {} },
        toast() {},
        draftSaveTimer: null,
        draftSaveMaxWaitTimer: null,
        pendingDraft: { sessionId: 1 },
        draftSessionId: 1,
        draftSavePromise: Promise.resolve(false),
        recordingNativeGpsSessionId: null
    });
    const start = recordingSource.indexOf('async function clearDraft(');
    const end = recordingSource.indexOf('\nfunction buildSegments(', start);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.clearDraft = clearDraft;`,
        context
    );

    assert.equal(await context.clearDraft({ throwOnError: true, discardPending: true }), true);
    assert.deepEqual(calls, ['clear']);
    assert.equal(context.pendingDraft, null);
});

function accountDeletionRecordingContext({
    isRecording = false,
    draft = null,
    status = null,
    recordingOwner,
    recordingScope
} = {}) {
    const calls = [];
    const identity = JSON.stringify(['https://server.example', 'user-1']);
    const nativeStatus = status || { active: false, sessionId: null, pendingCount: 0 };
    const db = {
        db: {},
        async kvGet(key) {
            calls.push(['kvGet', key]);
            return key === 'draft' ? draft : null;
        },
        async kvClearDraft() { calls.push(['kvClearDraft']); }
    };
    const context = vm.createContext({
        DB: db,
        window: {
            Capacitor: { isNativePlatform: () => true },
            MtbNativeGps: {
                isAvailable: () => true,
                async getStatus() { calls.push(['getStatus']); return { ...nativeStatus }; },
                async stop(options) { calls.push(['stop', options]); nativeStatus.active = false; },
                async discardSession(sessionId) {
                    calls.push(['discardSession', sessionId]);
                    nativeStatus.active = false;
                    nativeStatus.pendingCount = 0;
                    nativeStatus.sessionId = null;
                }
            }
        },
        Cloud: { accountDeletionInProgress: true, loggedIn: () => true, localAccountIdentity: identity },
        recordingAccountOwnerIdentity: recordingOwner === undefined
            ? (isRecording ? identity : '') : recordingOwner,
        recordingLocalDataScope: recordingScope === undefined
            ? (isRecording ? 'account' : '') : recordingScope,
        recordingNativeGpsSessionId: draft && draft.nativeGpsSessionId || null,
        navigationNativeGpsSessionId: null,
        NAVIGATION_NATIVE_GPS_CHECKPOINT_KEY: 'mtb_native_gps_navigation_checkpoint',
        nativeGpsLifecyclePromise: Promise.resolve(),
        isRecording,
        isPaused: false,
        autoPaused: false,
        followedRoute: null,
        clearGpsWatch() { calls.push(['clearGpsWatch']); },
        stopBgWatcher(options) { calls.push(['stopBgWatcher', options]); return Promise.resolve(true); },
        pauseRecording() { calls.push(['pauseRecording']); context.isPaused = true; },
        async saveDraft() { calls.push(['saveDraft']); return true; },
        clearTimeout() {},
        stopTimers() { calls.push(['stopTimers']); },
        stopRideAdvisories() { calls.push(['stopRideAdvisories']); },
        releaseWake() { calls.push(['releaseWake']); },
        resetRecordingState() { calls.push(['resetRecordingState']); },
        clearNavigationNativeGpsSession() { calls.push(['clearNavigationNativeGpsSession']); },
        setBtnState(state) { calls.push(['setBtnState', state]); },
        unfollowRoute() { calls.push(['unfollowRoute']); },
        localStorage: { removeItem(key) { calls.push(['removeItem', key]); } },
        console: { warn() {} },
        DB: db,
        identity
    });
    const checkStart = recordingSource.indexOf('async function recordingCheckAccountDeletionReadiness(');
    const checkEnd = recordingSource.indexOf('\nfunction clearBgWatcherRecovery()', checkStart);
    assert.notEqual(checkStart, -1);
    assert.notEqual(checkEnd, -1);
    vm.runInContext(recordingSource.slice(checkStart, checkEnd), context);
    return { context, calls, nativeStatus, identity };
}

test('account deletion preparation leaves an already stopped GPS service stopped', async () => {
    const { context, calls } = accountDeletionRecordingContext({
        status: { active: false, sessionId: null, pendingCount: 0 }
    });

    assert.equal(await context.recordingPrepareForAccountDeletion('https://server.example', 'user-1'), true);
    assert.equal(calls.some(call => call[0] === 'stop'), false);
    assert.equal(calls.some(call => call[0] === 'clearGpsWatch'), true);
});

test('account deletion pauses and stops an active recording without draining queued GPS', async () => {
    const identity = JSON.stringify(['https://server.example', 'user-1']);
    const { context, calls } = accountDeletionRecordingContext({
        isRecording: true,
        draft: { accountOwnerIdentity: identity, nativeGpsSessionId: 'ride-active' },
        status: { active: true, sessionId: 'ride-active', pendingCount: 3 }
    });
    assert.equal(await context.recordingPrepareForAccountDeletion('https://server.example', 'user-1'), true);
    assert.equal(calls.some(call => call[0] === 'pauseRecording'), true);
    const stop = calls.find(call => call[0] === 'stop');
    assert.equal(stop[1].sessionId, 'ride-active');
    assert.equal(stop[1].drain, false);
    assert.equal(stop[1].preserveQueue, true);
    assert.equal(calls.some(call => call[0] === 'saveDraft'), true);
});

test('account deletion does not stop or change an active recording without a verified owner', async () => {
    const { context, calls } = accountDeletionRecordingContext({
        isRecording: true,
        recordingOwner: '',
        recordingScope: 'device',
        status: { active: true, sessionId: 'device-ride', pendingCount: 2 }
    });

    await assert.rejects(
        context.recordingPrepareForAccountDeletion('https://server.example', 'user-1'),
        /grabación local o de otra cuenta/
    );
    assert.equal(calls.some(call => call[0] === 'pauseRecording'), false);
    assert.equal(calls.some(call => call[0] === 'stop'), false);
    assert.equal(calls.some(call => call[0] === 'discardSession'), false);
});

test('account deletion preserves a device draft even if stale metadata names that account', async () => {
    const identity = JSON.stringify(['https://server.example', 'user-1']);
    const { context, calls } = accountDeletionRecordingContext({
        draft: {
            accountOwnerIdentity: identity,
            localDataScope: 'device',
            nativeGpsSessionId: 'device-ride'
        },
        status: { active: false, sessionId: 'device-ride', pendingCount: 1 }
    });

    await assert.rejects(
        context.recordingPrepareForAccountDeletion('https://server.example', 'user-1'),
        /borrador de dispositivo/
    );
    assert.equal(calls.some(call => call[0] === 'getStatus'), false);
    assert.equal(calls.some(call => call[0] === 'stop'), false);
    assert.equal(calls.some(call => call[0] === 'discardSession'), false);
});

test('account deletion discards a pending native GPS queue and clears its draft', async () => {
    const identity = JSON.stringify(['https://server.example', 'user-1']);
    const { context, calls } = accountDeletionRecordingContext({
        isRecording: false,
        draft: { accountOwnerIdentity: identity, nativeGpsSessionId: 'ride-pending' },
        status: { active: false, sessionId: 'ride-pending', pendingCount: 2 }
    });
    context.clearDraft = async options => {
        calls.push(['clearDraft', options]);
        await context.DB.kvClearDraft();
        return true;
    };
    const accountCleanupStart = recordingSource.indexOf('async function recordingClearDeletedAccountData(');
    const accountCleanupEnd = recordingSource.indexOf('\nfunction buildSegments(', accountCleanupStart);
    assert.notEqual(accountCleanupStart, -1);
    assert.notEqual(accountCleanupEnd, -1);
    vm.runInContext(recordingSource.slice(accountCleanupStart, accountCleanupEnd), context);

    assert.equal(await context.recordingClearDeletedAccountData('https://server.example', 'user-1'), true);
    assert.equal(calls.some(call => call[0] === 'discardSession' && call[1] === 'ride-pending'), true);
    const clearDraftOptions = calls.find(call => call[0] === 'clearDraft')[1];
    assert.equal(clearDraftOptions.throwOnError, true);
    assert.equal(clearDraftOptions.discardPending, true);
});

test('a draft from another account is neither recovered nor accessed by the current account', async () => {
    const otherIdentity = JSON.stringify(['https://server.example', 'user-2']);
    const calls = [];
    const context = vm.createContext({
        DB: { async kvGet() { return { accountOwnerIdentity: otherIdentity, nativeGpsSessionId: 'other-ride' }; } },
        Cloud: {
            accountDeletionInProgress: false,
            loggedIn: () => true,
            localAccountIdentity: JSON.stringify(['https://server.example', 'user-1'])
        },
        window: {
            MtbNativeGps: {
                isAvailable: () => true,
                async getStatus() { return { active: true, sessionId: 'other-ride' }; },
                async pauseSession(sessionId) { calls.push(['pauseSession', sessionId]); }
            }
        },
        console: { warn() {} },
        modal: async () => { calls.push(['modal']); return true; }
    });
    const start = recordingSource.indexOf('async function maybeRestoreDraftForCurrentAccount() {');
    const end = recordingSource.indexOf('\nlet draftRestoreOperation', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(recordingSource.slice(start, end), context);

    await context.maybeRestoreDraftForCurrentAccount();

    assert.deepEqual(calls, []);
    assert.equal(context.recordingProtectedDraftPreserved, true);
});

test('automatic pause resets its movement baseline after a stale GPS gap', () => {
    let now = 20000;
    const context = vm.createContext({
        AUTO_PAUSE_SIGNAL_STALE_MS: 15000,
        Date: { now: () => now },
        autoPauseAnchor: [42, -8],
        autoPauseLastMovementAt: 1000,
        autoPauseLastSignalAt: 1000,
        autoPauseLastPosition: [42, -8],
        dist: () => 1
    });
    const start = recordingSource.indexOf('function updateAutoPauseMovement(position, accuracy, timestamp, nativeSpeedMs, nativeSpeedIsValid) {');
    const end = recordingSource.indexOf('\nfunction updateAutoPauseResume', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.updateAutoPauseMovement([42.00001, -8], 5, now - 1000);

    assert.equal(context.autoPauseLastMovementAt, 19000);
    assert.equal(context.autoPauseLastSignalAt, 19000);
});

test('slow continuous GPS speed keeps the automatic-pause movement baseline fresh', () => {
    let now = 1000;
    const context = vm.createContext({
        AUTO_PAUSE_SIGNAL_STALE_MS: 15000,
        AUTO_PAUSE_MOVEMENT_SPEED_KMH: 1.8,
        Date: { now: () => now },
        autoPauseAnchor: [42, -8],
        autoPauseLastMovementAt: 1000,
        autoPauseLastSignalAt: 1000,
        autoPauseLastPosition: [42, -8],
        autoPauseMovementThreshold: () => 30,
        dist: () => 0
    });
    const start = recordingSource.indexOf('function updateAutoPauseMovement(position, accuracy, timestamp, nativeSpeedMs, nativeSpeedIsValid) {');
    const end = recordingSource.indexOf('\nfunction updateAutoPauseResume', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    for (let second = 1; second <= 20; second++) {
        now = 1000 + second * 1000;
        context.updateAutoPauseMovement([42, -8], 20, now, 3 / 3.6, true);
    }

    assert.equal(context.autoPauseAnchor[0], 42);
    assert.equal(context.autoPauseLastMovementAt, 21000);
});

test('derived GPS speed does not override the accuracy-based movement threshold', () => {
    let now = 20000;
    const context = vm.createContext({
        AUTO_PAUSE_SIGNAL_STALE_MS: 15000,
        AUTO_PAUSE_MOVEMENT_SPEED_KMH: 1.8,
        Date: { now: () => now },
        autoPauseAnchor: [42, -8],
        autoPauseLastMovementAt: 1000,
        autoPauseLastSignalAt: 19000,
        autoPauseLastPosition: [42, -8],
        autoPauseMovementThreshold: () => 30,
        dist: () => 5
    });
    const start = recordingSource.indexOf('function updateAutoPauseMovement(position, accuracy, timestamp, nativeSpeedMs, nativeSpeedIsValid) {');
    const end = recordingSource.indexOf('\nfunction updateAutoPauseResume', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.updateAutoPauseMovement([42.00005, -8], 25, now, 5, false);

    assert.equal(context.autoPauseLastMovementAt, 1000);
    assert.equal(context.autoPauseLastSignalAt, now);
});

test('automatic pause ignores stale and future GPS timestamps', () => {
    const now = 20000;
    const context = vm.createContext({
        AUTO_PAUSE_SIGNAL_STALE_MS: 15000,
        Date: { now: () => now },
        autoPauseAnchor: [42, -8],
        autoPauseLastMovementAt: 1000,
        autoPauseLastSignalAt: 1000,
        autoPauseLastPosition: [42, -8],
        dist: () => 1
    });
    const start = recordingSource.indexOf('function updateAutoPauseMovement(position, accuracy, timestamp, nativeSpeedMs, nativeSpeedIsValid) {');
    const end = recordingSource.indexOf('\nfunction updateAutoPauseResume', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.updateAutoPauseMovement([42.00001, -8], 5, now - 16000);
    context.updateAutoPauseMovement([42.00001, -8], 5, now + 1);

    assert.equal(context.autoPauseLastMovementAt, 1000);
    assert.equal(context.autoPauseLastSignalAt, 1000);
});

test('auto-resume requires fresh, increasing GPS timestamps and confirms movement', () => {
    let now = 20000;
    let distance = 50;
    const resumed = [];
    const context = vm.createContext({
        AUTO_PAUSE_SIGNAL_STALE_MS: 15000,
        AUTO_RESUME_CONFIRM_MS: 5000,
        Date: { now: () => now },
        autoPauseAnchor: [42, -8],
        autoPauseLastSignalAt: 1000,
        autoPauseResumeCandidate: null,
        autoResumeMovementThreshold: () => 20,
        dist: () => distance,
        resumeRecording(...args) { resumed.push(args); }
    });
    const start = recordingSource.indexOf('function updateAutoPauseResume(position, accuracy, timestamp) {');
    const end = recordingSource.indexOf('\nfunction startAutoPauseMonitor()', start);
    vm.runInContext(recordingSource.slice(start, end), context);

    context.updateAutoPauseResume([42.001, -8], 5, now - 16000);
    assert.equal(context.autoPauseResumeCandidate, null);
    context.updateAutoPauseResume([42.001, -8], 5, 15000);
    distance = 60;
    now = 20000;
    context.updateAutoPauseResume([42.001, -8], 5, 20000);

    assert.equal(resumed.length, 1);
    assert.equal(resumed[0][2], 20000);
});

test('GPS recording splits long fix gaps without counting the unobserved distance', () => {
    function createContext() {
        const context = vm.createContext({
            MAX_ACC_M: 30,
            MIN_STEP_M: 4,
            GPS_MAX_ACC_M: 30,
            GPS_MIN_STEP_M: 4,
            GPS_MAX_TRACK_GAP_MS,
            isRecording: true,
            isPaused: false,
            autoPaused: false,
            autoPauseAnchor: null,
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
            resolveGpsSpeedKmh,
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

    const timeContext = createContext();
    const readings = [];
    timeContext.recordingObserveSpeed = (source, speed) => readings.push([source, speed]);
    const now = Date.now();
    timeContext.testOnPos({ coords: { latitude: 42, longitude: -8, accuracy: 5, speed: null }, timestamp: now - 1 });
    timeContext.testOnPos({ coords: { latitude: 42, longitude: -8, accuracy: 5, speed: 0 }, timestamp: now });
    timeContext.testOnPos({ coords: { latitude: 42, longitude: -8, accuracy: 5, speed: 0 }, timestamp: now - 10000 });
    assert.deepEqual(readings, [['gps', null], ['gps', 0]]);

    const continuousContext = createContext();
    addFix(continuousContext, 42, 1000);
    for (let timestamp = 2000; timestamp <= 17000; timestamp += 1000) {
        addFix(continuousContext, 42, timestamp);
    }
    addFix(continuousContext, 42.00005, 18000);

    assert.equal(continuousContext.points.length, 2);
    assert.equal(continuousContext.points[1][5], null);
    assert.ok(continuousContext.totalDistance > 0);

    const unobservedJumpContext = createContext();
    addFix(unobservedJumpContext, 42, 1000);
    for (let timestamp = 11000; timestamp <= 291000; timestamp += 10000) {
        addFix(unobservedJumpContext, 42, timestamp);
    }
    addFix(unobservedJumpContext, 42.0077, 292000);

    assert.equal(unobservedJumpContext.points.length, 2);
    assert.equal(unobservedJumpContext.points[1][5], 1);
    assert.equal(unobservedJumpContext.totalDistance, 0);
    assert.equal(buildSegments(unobservedJumpContext.points).length, 2);

    const longStopContext = createContext();
    addFix(longStopContext, 42, 1000);
    for (let timestamp = 11000; timestamp <= 291000; timestamp += 10000) {
        addFix(longStopContext, 42, timestamp);
    }
    addFix(longStopContext, 42.00005, 292000);

    assert.equal(longStopContext.points.length, 2);
    assert.equal(longStopContext.points[1][5], null);
    assert.ok(longStopContext.totalDistance > 0);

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
        MTBGeoDistance: require('../app/geo-distance.js'),
        document: { visibilityState: 'hidden', addEventListener() {} },
        map: { layers: [] },
        L: {
            polyline(latlngs) {
                return {
                    latlngs: latlngs.slice(),
                    setLatLngsCalls: 0,
                    addLatLngCalls: 0,
                    setLatLngs(next) { this.setLatLngsCalls++; this.latlngs = next.slice(); },
                    addLatLng(ll) { this.addLatLngCalls++; this.latlngs.push(ll); },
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
    const updatedLayer = context.routePolyline;
    points.push([42.01, -8, null, 1002, null, null]);
    context.renderPendingRoutePoints();
    assert.equal(updatedLayer.addLatLngCalls, 1, 'a single incremental point should use addLatLng');

    points.push([42.02, -8, null, 1003, null, null], [42.03, -8, null, 1004, null, null]);
    context.renderPendingRoutePoints();
    assert.equal(updatedLayer.setLatLngsCalls, 1, 'batched points should redraw the layer only once');
});

test('recording timer interval pauses while hidden and resumes when visible', () => {
    const listeners = new Map();
    const intervals = new Map();
    const cleared = [];
    let nextTimerId = 0;
    let updates = 0;
    const context = vm.createContext({
        document: {
            visibilityState: 'hidden',
            addEventListener(name, callback) { listeners.set(name, callback); }
        },
        window: { addEventListener() {} },
        isRecording: true,
        isPaused: false,
        timerInterval: null,
        draftInterval: null,
        draftSaveTimer: null,
        draftSaveMaxWaitTimer: null,
        setInterval(callback, delay) {
            const id = ++nextTimerId;
            intervals.set(id, { callback, delay });
            return id;
        },
        clearInterval(id) { cleared.push(id); intervals.delete(id); },
        clearTimeout() {},
        updateTimerDisplay() { updates++; },
        saveDraft() {},
        startTimerDisplay: undefined,
        acquireWake() {}
    });
    const timerStart = recordingSource.indexOf('function startTimerDisplay() {');
    const timerEnd = recordingSource.indexOf('\nfunction setBtnState(', timerStart);
    const visibilityListener = recordingSource.indexOf(
        "document.addEventListener('visibilitychange', async () => {",
        timerEnd
    );
    const visibilityStart = recordingSource.lastIndexOf("if (typeof document !== 'undefined') {", visibilityListener);
    const visibilityEnd = recordingSource.indexOf("\nif (typeof window !== 'undefined') {", visibilityStart);
    assert.notEqual(timerStart, -1);
    assert.notEqual(timerEnd, -1);
    assert.notEqual(visibilityStart, -1);
    assert.notEqual(visibilityEnd, -1);
    vm.runInContext(
        `${recordingSource.slice(timerStart, timerEnd)}\n${recordingSource.slice(visibilityStart, visibilityEnd)}`,
        context
    );
    context.startTimerDisplay();
    assert.equal(intervals.size, 0);
    assert.equal(updates, 0);

    context.document.visibilityState = 'visible';
    listeners.get('visibilitychange')();
    assert.equal(intervals.size, 1);
    assert.equal(Array.from(intervals.values())[0].delay, 1000);
    assert.equal(updates, 1);

    context.document.visibilityState = 'hidden';
    listeners.get('visibilitychange')();
    assert.equal(intervals.size, 0);
    assert.ok(cleared.length > 0);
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

    // Un desplazamiento inferior al umbral conserva brevemente la última velocidad válida.
    const jitterSpeed = gpsSpeedFromFix([42.00019, -8.0], 4000, 8);
    assert.ok(jitterSpeed > 30 && jitterSpeed < 40,
        `Velocidad conservada ~36 km/h, obtenida: ${jitterSpeed}`);

    // Velocidad GPS superior a 90 km/h: no debe limitarse.
    const jumpSpeed = gpsSpeedFromFix([42.01000, -8.0], 5000, 8);
    assert.ok(jumpSpeed > 90, `Velocidad sin l?mite artificial: ${jumpSpeed}`);

    // El salto rechazado se convierte en nueva referencia para que no contamine el siguiente cálculo.
    const speedAfterJump = gpsSpeedFromFix([42.01009, -8.0], 7000, 8);
    assert.ok(speedAfterJump > 15 && speedAfterJump < 25,
        `Velocidad tras reiniciar la referencia debe rondar 20 km/h, obtenida: ${speedAfterJump}`);
});

test('derived GPS speed overrides a stopped native speed when coordinates show movement', () => {
    assert.equal(resolveGpsSpeedKmh(0, 36, true), 36);
    assert.equal(resolveGpsSpeedKmh(0, 1.2, true), 0);
    assert.equal(resolveGpsSpeedKmh(5, 36, true), 18);
    assert.equal(resolveGpsSpeedKmh(null, 36, false), 36);
    assert.equal(resolveGpsSpeedKmh(0, null, true), 0);
    assert.equal(resolveGpsSpeedKmh(0, null, false), null);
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

