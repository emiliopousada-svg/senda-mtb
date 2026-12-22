'use strict';

//  CONTROL DE GRABACIÓN
// ============================================================
let wakeLock = null;
let recordingNativeGpsSessionId = null;
let recordingNativeGpsLastSequence = 0;
let recordingNativeGpsPendingSequence = null;
let navigationNativeGpsSessionId = null;
let navigationNativeGpsLastSequence = 0;
let nativeGpsLifecyclePromise = Promise.resolve();
const NAVIGATION_NATIVE_GPS_CHECKPOINT_KEY = 'mtb_native_gps_navigation_checkpoint';
let recordingPois = [];
let recordingSensorSamples = [];
let recordingLiveLocationEnabled = false;
let recordingLiveLocationScope = '';
let routePhotoCapturePosition = null;
let routePhotoProcessing = null;
let recordingGpsInterruption = null;
let recordingPendingGpsGap = null;
let recordingGpsGapSummary = { count: 0, durationMs: 0, byReason: {} };
const DRAFT_SAVE_DEBOUNCE_MS = 1500;
const DRAFT_SAVE_MAX_WAIT_MS = 5000;
const DRAFT_POINTS_CHUNK_SIZE = 500;
const DRAFT_SENSOR_SAMPLES_CHUNK_SIZE = 500;
const GPS_TIME_RECONSTRUCTION_MAX_GAP_MS = 5000;
let draftSaveTimer = null;
let draftSaveMaxWaitTimer = null;
let draftSavePromise = null;
let pendingDraft = null;
let draftStateVersion = 0;
let draftRevision = 0;
let draftSavedRevision = 0;
let draftSavedPointCount = 0;
let draftSavedPointChunkCount = 0;
let draftSavedPoiCount = 0;
let draftSavedSensorSampleCount = 0;
let recordingSensorSamplesRevision = 0;
let draftSavedSensorSamplesRevision = 0;
let draftSessionId = 0;
let recordingLegacyIndoorDraftPreserved = false;
let recordingProtectedDraftPreserved = false;

function recordingLiveLocationAllowed() {
    if (!recordingLiveLocationEnabled || typeof isRecording === 'undefined' || !isRecording
        || typeof isPaused === 'undefined' || isPaused
        ) return false;
    const activeScope = typeof safetyCurrentGroupTrackingScope === 'function'
        ? safetyCurrentGroupTrackingScope()
        : '';
    return Boolean(activeScope) && activeScope === recordingLiveLocationScope;
}

function clearRoutePolylines() {
    if (typeof resetGpsRouteRenderer === 'function') resetGpsRouteRenderer();
    routePolylines.forEach(polyline => { if (map) map.removeLayer(polyline); });
    routePolylines = [];
    routePolyline = null;
    routePolylinePointCount = 0;
    routePolylinePoints = [];
    routePolylineLastPoint = null;
}

function renderRecordingSegments(routeSegments) {
    clearRoutePolylines();
    if (!map) return;
    routeSegments.forEach(segment => {
        if (!segment.length) return;
        let start = 0;
        while (start < segment.length) {
            const end = Math.min(start + MAX_ROUTE_RENDER_POINTS, segment.length);
            const polyline = L.polyline(segment.slice(start, end), { color: '#ff9800', weight: 5 }).addTo(map);
            routePolylines.push(polyline);
            routePolyline = polyline;
            routePolylinePointCount = end - start;
            routePolylinePoints = segment.slice(start, end);
            routePolylineLastPoint = routePolylinePoints[routePolylinePoints.length - 1];
            if (end === segment.length) break;
            start = end - 1;
        }
    });
    for (let index = points.length - 1; index >= 0; index--) {
        const point = points[index];
        if (Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])
            && Number.isFinite(point[3])) {
            lastAccepted = { ll: [point[0], point[1]], t: point[3] };
            break;
        }
    }
    routeRenderedPointCount = points.length;
}

async function acquireWake() {
    if (typeof screenSetRecordingKeepAwake === 'function'
        && await screenSetRecordingKeepAwake(true)) return;
    if (typeof screenEnsureAwake === 'function') {
        await screenEnsureAwake(true);
        return;
    }
    try {
        if ('wakeLock' in navigator) {
            wakeLock = await navigator.wakeLock.request('screen');
            wakeLock.addEventListener('release', () => { wakeLock = null; });
        }
    } catch (e) {}
}
function releaseWake() {
    let nativeRelease;
    if (typeof screenSetRecordingKeepAwake === 'function') {
        nativeRelease = screenSetRecordingKeepAwake(false);
    }
    if (typeof screenReleaseWakeLock === 'function') screenReleaseWakeLock();
    else if (typeof screenEnsureAwake !== 'function' && wakeLock) {
        wakeLock.release().catch(() => {});
        wakeLock = null;
    }
    return nativeRelease;
}

// ---- GPS en segundo plano (solo dentro del APK) ----
let appExitInProgress = false;
let gpsBackgroundService = null;
if (typeof window !== 'undefined' && typeof createGpsBackgroundService === 'function') {
    gpsBackgroundService = createGpsBackgroundService({
        getPlugin() {
            const capacitor = window.Capacitor;
            if (!(capacitor && capacitor.isNativePlatform && capacitor.isNativePlatform())) return null;
            return capacitor.Plugins && capacitor.Plugins.BackgroundGeolocation || null;
        },
        getNotificationsPlugin() {
            const capacitor = window.Capacitor;
            return capacitor && capacitor.Plugins && capacitor.Plugins.LocalNotifications;
        },
        isAppExiting: () => appExitInProgress,
        isRecording: () => isRecording,
        isPaused: () => isPaused,
        isAutoPaused: () => autoPaused,
        isFollowingRoute: () => Boolean(followedRoute),
        maxAccuracy: GPS_MAX_ACC_M,
        isVisible: () => document.visibilityState === 'visible',
        isHidden: () => document.visibilityState === 'hidden',
        async ensureNotificationPermission() {
            try {
                const capacitor = window.Capacitor;
                const notifications = capacitor && capacitor.Plugins && capacitor.Plugins.LocalNotifications;
                if (!notifications) return;
                const permission = await notifications.checkPermissions();
                if (permission.display !== 'granted') await notifications.requestPermissions();
            } catch (error) {
                console.warn('Permiso de notificaciones:', error);
            }
        },
        confirmLocationSettings: message => modal({
            message,
            ok: 'Abrir ajustes',
            cancel: 'Ahora no'
        }),
        clearForegroundGps: clearGpsWatch,
        startForegroundGps: startGps,
        onPosition: onPos,
        toast,
        warn: (...args) => console.warn(...args)
    });
    window.MtbGpsBackground = gpsBackgroundService;
}

function nativeGpsRecordingSessionAvailable() {
    return Boolean(recordingNativeGpsSessionId
        && typeof window !== 'undefined'
        && window.MtbNativeGps
        && window.MtbNativeGps.isAvailable());
}

function nativeGpsTrackingSessionAvailable() {
    const sessionId = recordingNativeGpsSessionId || navigationNativeGpsSessionId;
    return Boolean(sessionId
        && typeof window !== 'undefined'
        && window.MtbNativeGps
        && window.MtbNativeGps.isAvailable());
}

function ensureNavigationNativeGpsSession() {
    if (!navigationNativeGpsSessionId) {
        navigationNativeGpsSessionId = createNativeGpsRecordingSessionId();
        navigationNativeGpsLastSequence = 0;
        try {
            localStorage.removeItem(NAVIGATION_NATIVE_GPS_CHECKPOINT_KEY);
        } catch (error) {
            console.warn('No se pudo reiniciar el checkpoint de navegación GPS:', error);
        }
    }
    return navigationNativeGpsSessionId;
}

function clearNavigationNativeGpsSession(sessionId = null) {
    if (sessionId && navigationNativeGpsSessionId !== sessionId) return;
    navigationNativeGpsSessionId = null;
    navigationNativeGpsLastSequence = 0;
    try {
        localStorage.removeItem(NAVIGATION_NATIVE_GPS_CHECKPOINT_KEY);
    } catch (error) {
        console.warn('No se pudo borrar el checkpoint de navegación GPS:', error);
    }
}

function createNativeGpsRecordingSessionId() {
    const cryptoApi = typeof crypto !== 'undefined' ? crypto : null;
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        cryptoApi.getRandomValues(bytes);
        return 'senda-gps-' + Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    }
    return 'senda-gps-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

function startBgWatcher() {
    if (typeof recordingGpsInterruption !== 'undefined' && recordingGpsInterruption) {
        return Promise.resolve(false);
    }
    const nativeGps = typeof window !== 'undefined' && window.MtbNativeGps;
    const recordingNeedsGps = isRecording && (!isPaused || autoPaused);
    const hasRecording = isRecording;
    if (hasRecording && !recordingNativeGpsSessionId) {
        recordingNativeGpsSessionId = createNativeGpsRecordingSessionId();
        recordingNativeGpsLastSequence = 0;
        recordingNativeGpsPendingSequence = null;
    }
    const hasRecordingGpsSession = hasRecording && recordingNativeGpsSessionId;
    const navigationNeedsGps = Boolean(followedRoute);
    if (nativeGps && nativeGps.isAvailable() && (recordingNeedsGps || navigationNeedsGps)) {
        const sessionId = hasRecordingGpsSession
            ? recordingNativeGpsSessionId
            : ensureNavigationNativeGpsSession();
        if (!sessionId) throw new Error('No se pudo crear una sesión GPS nativa.');
        const mode = recordingNeedsGps ? 'recording' : 'following';
        const lowPower = recordingNeedsGps && isPaused && autoPaused;
        if (typeof gpsNativeStartPending !== 'undefined') gpsNativeStartPending = true;
        const operation = nativeGpsLifecyclePromise.catch(() => {}).then(async () => {
            if (gpsBackgroundService) {
                if (typeof gpsBackgroundService.ensureNotificationPermission === 'function') {
                    await gpsBackgroundService.ensureNotificationPermission();
                }
                await gpsBackgroundService.stop({
                    resumeForegroundGps: false,
                    throwOnError: true
                });
            }
            const status = await nativeGps.getStatus();
            const previousSessionId = nativeGps.getSessionId()
                || (status && status.active ? status.sessionId : navigationNativeGpsSessionId);
            if (previousSessionId && previousSessionId !== sessionId) {
                if (previousSessionId !== navigationNativeGpsSessionId
                    || previousSessionId === recordingNativeGpsSessionId) {
                    throw new Error('Android mantiene otra sesión GPS que debe recuperarse antes de iniciar un seguimiento.');
                }
                await nativeGps.discardSession(previousSessionId);
                clearNavigationNativeGpsSession(previousSessionId);
            }
            const started = await nativeGps.start({
                mode,
                lowPower,
                paused: false,
                recordWhilePaused: isRecording && isPaused && !autoPaused
                    && Boolean(followedRoute)
            });
            if (!started) throw new Error('Android no confirmó que el GPS nativo esté activo.');
            return true;
        }).catch(error => {
            if (!recordingNeedsGps && navigationNeedsGps
                && document.visibilityState === 'visible' && typeof startGps === 'function') {
                if (typeof gpsNativeStartPending !== 'undefined') gpsNativeStartPending = false;
                startGps(true);
            }
            throw error;
        }).finally(() => {
            if (typeof gpsNativeStartPending !== 'undefined') gpsNativeStartPending = false;
        });
        nativeGpsLifecyclePromise = operation;
        return operation;
    }
    return gpsBackgroundService ? gpsBackgroundService.start() : Promise.resolve(false);
}

function stopBgWatcher(options = {}) {
    if (nativeGpsTrackingSessionAvailable()) {
        const nativeGps = window.MtbNativeGps;
        const sessionId = recordingNativeGpsSessionId || navigationNativeGpsSessionId;
        const navigationOnly = sessionId === navigationNativeGpsSessionId
            && sessionId !== recordingNativeGpsSessionId;
        const operation = nativeGpsLifecyclePromise.catch(() => {}).then(async () => {
            if (options.stopService) {
                return nativeGps.stop({ sessionId, drain: false, preserveQueue: true });
            }
            if (appExitInProgress || !isRecording) {
                if (navigationOnly) {
                    const discarded = await nativeGps.discardSession(sessionId);
                    if (discarded) clearNavigationNativeGpsSession(sessionId);
                    return discarded;
                }
                return nativeGps.stop({ sessionId, drain: false, preserveQueue: true });
            }
            if (isPaused && autoPaused) {
                return nativeGps.start({
                    mode: 'recording',
                    lowPower: true,
                    paused: false,
                    recordWhilePaused: false
                });
            }
            if (followedRoute && isPaused && !autoPaused) {
                return nativeGps.start({
                    mode: 'following',
                    paused: false,
                    recordWhilePaused: true
                });
            }

            await nativeGps.pause({
                sessionId,
                mode: 'recording',
                recordWhilePaused: true
            });
            await nativeGps.stop({ sessionId, drain: false, preserveQueue: true });
            if (navigationOnly) {
                const discarded = await nativeGps.discardSession(sessionId);
                if (discarded) clearNavigationNativeGpsSession(sessionId);
            }
            if (options.resumeForegroundGps !== false && document.visibilityState === 'visible') {
                startGps(true);
            }
            return true;
        });
        nativeGpsLifecyclePromise = operation;
        return operation;
    }
    return gpsBackgroundService ? gpsBackgroundService.stop(options) : Promise.resolve();
}

async function recordingCheckAccountDeletionReadiness(server, uid) {
    if (!server || !uid) throw new Error('account-delete-identity-required');
    if (typeof DB === 'undefined' || !DB || typeof DB.kvGet !== 'function') {
        throw new Error('local-database-unavailable');
    }
    if (!DB.db) {
        if (typeof DB.open !== 'function') throw new Error('local-database-unavailable');
        await DB.open();
    }
    const identity = JSON.stringify([server, uid]);
    const activeRecordingOwner = typeof recordingAccountOwnerIdentity === 'string'
        ? recordingAccountOwnerIdentity : '';
    const activeRecordingScope = typeof recordingLocalDataScope === 'string'
        ? recordingLocalDataScope : '';
    if (isRecording && (activeRecordingOwner !== identity || activeRecordingScope === 'device')) {
        throw new Error('Hay una grabación local o de otra cuenta activa. Guárdala o termínala antes de eliminar esta cuenta; no se modificará el GPS.');
    }
    const draft = await DB.kvGet('draft');
    if (draft) {
        const draftOwner = typeof draft.accountOwnerIdentity === 'string'
            ? draft.accountOwnerIdentity : '';
        const isAccountDraft = draftOwner === identity && draft.localDataScope !== 'device';
        if (!isAccountDraft) {
            throw new Error(draft.localDataScope === 'device'
                ? 'Hay un borrador de dispositivo que se conserva sin modificar.'
                : draftOwner
                ? 'Hay un borrador de otra cuenta; se conserva sin modificar. Elimina la cuenta desde su sesión propietaria.'
                : 'Hay un borrador local sin propietario identificable; se conserva sin modificar. Recupéralo o guárdalo antes de eliminar una cuenta.');
        }
    }

    const capacitor = typeof window !== 'undefined' ? window.Capacitor : null;
    const nativePlatform = Boolean(capacitor && typeof capacitor.isNativePlatform === 'function'
        && capacitor.isNativePlatform());
    const nativeGps = typeof window !== 'undefined' ? window.MtbNativeGps : null;
    if (nativePlatform && (!nativeGps || !nativeGps.isAvailable())) {
        throw new Error('No se pudo verificar el estado del servicio GPS antes de eliminar la cuenta.');
    }
    if (nativeGps && nativeGps.isAvailable()) {
        const status = await nativeGps.getStatus();
        const knownSessionIds = new Set([
            draft && draft.nativeGpsSessionId,
            activeRecordingOwner === identity && activeRecordingScope !== 'device'
                && typeof recordingNativeGpsSessionId !== 'undefined'
                ? recordingNativeGpsSessionId : null
        ].filter(sessionId => typeof sessionId === 'string' && sessionId.trim()));
        if (status && (status.active || Number(status.pendingCount) > 0)
            && (!status.sessionId || !knownSessionIds.has(status.sessionId))) {
            throw new Error('Hay una sesión GPS cuyo propietario no se puede identificar; se conserva y no se modificará.');
        }
    }
    return true;
}

async function recordingPrepareForAccountDeletion(server, uid) {
    await recordingCheckAccountDeletionReadiness(server, uid);
    if (isRecording && !isPaused) pauseRecording();
    const stoppingGps = stopBgWatcher({
        resumeForegroundGps: false,
        stopService: true,
        throwOnError: true
    });
    if (stoppingGps && typeof stoppingGps.then === 'function') await stoppingGps;
    await nativeGpsLifecyclePromise;
    if (typeof clearGpsWatch === 'function') clearGpsWatch();
    const capacitor = typeof window !== 'undefined' ? window.Capacitor : null;
    const nativePlatform = Boolean(capacitor && typeof capacitor.isNativePlatform === 'function'
        && capacitor.isNativePlatform());
    const nativeGps = typeof window !== 'undefined' ? window.MtbNativeGps : null;
    if (nativePlatform && (!nativeGps || !nativeGps.isAvailable())) {
        throw new Error('No se pudo verificar ni detener el servicio GPS nativo.');
    }
    if (nativeGps && nativeGps.isAvailable()) {
        const status = await nativeGps.getStatus();
        if (status && status.active && status.sessionId) {
            await nativeGps.stop({ sessionId: status.sessionId, drain: false, preserveQueue: true });
        }
    }
    if (isRecording && !await saveDraft()) {
        throw new Error('No se pudo conservar el borrador local antes de solicitar el borrado de la cuenta.');
    }
    return true;
}

function clearBgWatcherRecovery() {
    if (gpsBackgroundService) gpsBackgroundService.clearRecovery();
}

function scheduleBgWatcherRecovery() {
    if (gpsBackgroundService) gpsBackgroundService.scheduleRecovery();
}

function notifyBgTrackingInterrupted() {
    if (gpsBackgroundService) gpsBackgroundService.notifyInterrupted();
}

function setMapBattery(battery) {
    const box = $('map-battery');
    if (!battery || !Number.isFinite(battery.level)) { box.hidden = true; return; }
    const pct = Math.max(0, Math.min(100, Math.round(battery.level * 100)));
    box.hidden = false;
    box.classList.toggle('charging', !!battery.charging);
    box.classList.toggle('low', pct <= 20 && !battery.charging);
    box.classList.toggle('mid', pct > 20 && pct <= 40 && !battery.charging);
    $('map-battery-text').textContent = `${pct}%`;
    document.querySelector('#map-battery-icon i').style.width = `${Math.max(8, pct)}%`;
}

let idleBattery = null;
async function pollMapBattery() {
    if (rideBattery || nativeBatteryInfo) { setMapBattery(rideBattery || nativeBatteryInfo); }
    try {
        const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.BatteryInfo;
        if (plugin) { setMapBattery(await plugin.getInfo()); return; }
        if (typeof navigator.getBattery === 'function') {
            if (!idleBattery) {
                idleBattery = await navigator.getBattery();
                idleBattery.addEventListener('levelchange', () => setMapBattery(idleBattery));
                idleBattery.addEventListener('chargingchange', () => setMapBattery(idleBattery));
            }
            setMapBattery(idleBattery);
        }
    } catch (e) { console.warn('Batería no disponible:', e); }
}
if (typeof window !== 'undefined') {
    pollMapBattery();
    setInterval(pollMapBattery, 300000);
}

function updateBatteryStatus() {
    const label = $('ride-battery');
    const battery = rideBattery || nativeBatteryInfo;
    setMapBattery(battery);
    if (!battery || !Number.isFinite(battery.level)) {
        label.textContent = '🔋 No disponible';
        return;
    }
    const percentage = Math.round(battery.level * 100);
    label.textContent = `${battery.charging ? '🔌' : '🔋'} ${percentage}%`;
    if (battery.charging) return;

    if (percentage <= 10 && !batteryWarnings.has(10)) {
        batteryWarnings.add(20);
        batteryWarnings.add(10);
        notifyBatteryWarning('Batería crítica: queda un 10% o menos.');
    } else if (percentage <= 20 && !batteryWarnings.has(20)) {
        batteryWarnings.add(20);
        notifyBatteryWarning('Batería baja: queda un 20% o menos.');
    }
}

async function refreshBatteryStatus() {
    if (!isRecording || isPaused) return;
    if (rideBattery) { updateBatteryStatus(); return; }
    const cap = window.Capacitor;
    const plugin = cap && cap.Plugins && cap.Plugins.BatteryInfo;
    if (!plugin || Date.now() - batteryPollAt < 55000) {
        updateBatteryStatus();
        return;
    }
    batteryPollAt = Date.now();
    try {
        nativeBatteryInfo = await plugin.getInfo();
        if (isRecording && !isPaused) updateBatteryStatus();
    } catch (error) {
        console.warn('No se pudo consultar la batería del dispositivo:', error);
        $('ride-battery').textContent = '🔋 No disponible';
    }
}

function notifyBatteryWarning(message) {
    toast(`⚠️ ${message}`, 7000);
    if (document.visibilityState !== 'hidden') return;
    const cap = window.Capacitor;
    const ln = cap && cap.Plugins && cap.Plugins.LocalNotifications;
    if (!ln) return;
    ln.checkPermissions().then(permission => {
        if (permission.display !== 'granted') return;
        return ln.schedule({
            notifications: [{
                id: (Date.now() % 2147483647) + 1,
                title: 'senda-mtb · Batería',
                body: message,
                schedule: { at: new Date(Date.now() + 1000) }
            }]
        });
    }).catch(error => console.warn('No se pudo mostrar el aviso de batería:', error));
}

function startRideAdvisories() {
    const token = ++rideAdvisoryToken;
    batteryPollAt = 0;
    $('ride-status').classList.add('show');
    if (!rideBattery) $('ride-battery').textContent = '🔋 --';
    refreshBatteryStatus();
    const getBattery = navigator.getBattery;
    if (typeof getBattery !== 'function') {
        updateBatteryStatus();
    } else {
        getBattery.call(navigator).then(battery => {
            if (token !== rideAdvisoryToken || !isRecording || isPaused) return;
            if (rideBattery) {
                rideBattery.removeEventListener('levelchange', updateBatteryStatus);
                rideBattery.removeEventListener('chargingchange', updateBatteryStatus);
            }
            rideBattery = battery;
            nativeBatteryInfo = null;
            rideBattery.addEventListener('levelchange', updateBatteryStatus);
            rideBattery.addEventListener('chargingchange', updateBatteryStatus);
            updateBatteryStatus();
        }).catch(error => {
            console.warn('No se pudo consultar la batería del dispositivo:', error);
            $('ride-battery').textContent = '🔋 No disponible';
        });
    }
    batteryCheckInterval = setInterval(refreshBatteryStatus, 60000);
}

function stopRideAdvisories() {
    rideAdvisoryToken++;
    clearInterval(batteryCheckInterval);
    batteryCheckInterval = null;
    if (rideBattery) {
        rideBattery.removeEventListener('levelchange', updateBatteryStatus);
        rideBattery.removeEventListener('chargingchange', updateBatteryStatus);
        rideBattery = null;
    }
    nativeBatteryInfo = null;
    $('ride-status').classList.remove('show');
}

function cancelAppExitPreparation() {
    if (!appExitInProgress) return;
    appExitInProgress = false;
    if (typeof resumeGpsAfterAppExitFailure === 'function') resumeGpsAfterAppExitFailure();
}

function appendRecordingBreak() {
    if (points.length && Array.isArray(points[points.length - 1])) {
        points.push(null);
        draftStateVersion++;
    }
}

async function prepareAppExit() {
    if (appExitInProgress) throw new Error('El cierre seguro ya está en curso.');
    appExitInProgress = true;
    const warnings = [];
    try {
        if (typeof stopGpsForAppExit === 'function') stopGpsForAppExit();
        if (isRecording) {
            if (!isPaused) appendRecordingBreak();
            if (!isPaused && segStart !== null) {
                movingMs += Math.max(0, Date.now() - segStart);
                segStart = null;
            }
            const shouldRecordQueuedFixes = !isPaused && !autoPaused;
            if (!isPaused && nativeGpsRecordingSessionAvailable()) {
                window.MtbNativeGps.beginPauseTransition();
            }
            isPaused = true;
            autoPaused = false;
            resetCadenceDisplay();
            resetAutoPauseState();
            stopTimers();
            stopRideAdvisories();
            setBtnState('paused');
            if (typeof renderRecordingGpsInterruption === 'function') renderRecordingGpsInterruption();
            $('m-speed').textContent = '0.0';
            try { await releaseWake(); }
            catch (error) { console.warn('No se pudo liberar el bloqueo de pantalla al salir:', error); }
            if (nativeGpsRecordingSessionAvailable()) {
                try {
                    await nativeGpsLifecyclePromise;
                    await window.MtbNativeGps.pause({
                        sessionId: recordingNativeGpsSessionId,
                        mode: 'recording',
                        recordWhilePaused: shouldRecordQueuedFixes
                    });
                } finally {
                    if (window.MtbNativeGps.endPauseTransition) {
                        window.MtbNativeGps.endPauseTransition();
                    }
                }
            }
            if (!await saveDraft()) throw new Error('No se pudo guardar el borrador de la ruta.');
            let liveLocationRemovalFailed = false;
            if (typeof removeMyLiveLocation === 'function') {
                try {
                    liveLocationRemovalFailed = await removeMyLiveLocation({ waitForPendingPush: true }) === false;
                } catch (error) {
                    console.warn('No se pudo retirar la ubicación en directo antes de salir:', error);
                    liveLocationRemovalFailed = true;
                }
            }
            if (liveLocationRemovalFailed) {
                warnings.push('No se pudo confirmar la retirada de la ubicación compartida; podría seguir visible temporalmente.');
            }
        }
        try {
            await stopBgWatcher({ resumeForegroundGps: false, throwOnError: true });
        } catch (error) {
            console.warn('No se pudo detener el GPS en segundo plano antes de salir:', error);
            const detail = error && typeof error.message === 'string' ? `: ${error.message}` : '';
            const message = `No se pudo detener el GPS en segundo plano${detail}.`;
            const groupSharingEnabled = typeof recordingLiveLocationAllowed === 'function'
                ? recordingLiveLocationAllowed() : false;
            const trackingActive = isRecording
                || Boolean(typeof followedRoute !== 'undefined' && followedRoute)
                || groupSharingEnabled;
            if (trackingActive) throw new Error(message);
            warnings.push(`${message} El servicio podría seguir activo.`);
        }
        return warnings;
    } catch (error) {
        cancelAppExitPreparation();
        throw error;
    }
}

// Empieza a recibir posiciones: en segundo plano si se puede; si no, pantalla encendida
async function beginTracking(showToast, useGps = true) {
    if (appExitInProgress) return false;
    await acquireWake();
    if (!useGps) return true;
    let ok = false;
    let startError = null;
    try { ok = await startBgWatcher(); }
    catch (error) {
        startError = error;
        console.warn('No se pudo completar el inicio del GPS en segundo plano:', error);
    }
    if (ok) {
        if (showToast) {
            const nativeActive = nativeGpsRecordingSessionAvailable()
                && window.MtbNativeGps.isActive();
            toast(nativeActive
                ? 'GPS Android nativo activo: puedes bloquear la pantalla.'
                : gpsBackgroundService && gpsBackgroundService.isActive()
                    ? 'Grabando en segundo plano: puedes bloquear la pantalla.'
                    : 'Activando GPS en segundo plano. Mantén la app abierta hasta recibir una posición precisa.', 5000);
        }
        return true;
    }
    if (nativeGpsRecordingSessionAvailable()) {
        const nativeGps = window.MtbNativeGps;
        const detail = String(startError && startError.message
            || (nativeGps && typeof nativeGps.getLastError === 'function'
                && nativeGps.getLastError() && nativeGps.getLastError().message) || '');
        const reason = /permiso.*ubicaci[oó]n/i.test(detail)
            ? 'permission-revoked'
            : /ubicaci[oó]n.*desactivad/i.test(detail)
                ? 'location-disabled' : 'service-start-failed';
        if (showToast) {
            toast(reason === 'permission-revoked'
                ? 'Android no permite el GPS: restablece el permiso de ubicación y pulsa REANUDAR.'
                : reason === 'location-disabled'
                    ? 'Activa la ubicación del teléfono y pulsa REANUDAR.'
                    : 'No se pudo iniciar el GPS nativo. La grabación se pausará para evitar guardar una ruta sin posiciones.', 7000);
        }
        if (typeof recordingHandleNativeGpsInterruption === 'function') {
            recordingHandleNativeGpsInterruption(reason);
        }
        return false;
    }
    if (showToast) {
        toast('wakeLock' in navigator
            ? 'Grabando. Mantén la app abierta en primer plano.'
            : 'Grabando. Tu navegador no mantiene la pantalla encendida: no la bloquees o se perderá el track.', 5000);
    }
    return false;
}

function startTrackingSafely(showToast, useGps, operation) {
    beginTracking(showToast, useGps).then(started => {
        if (started || !useGps || !isRecording || isPaused || appExitInProgress) return;
        if (nativeGpsRecordingSessionAvailable()) {
            // No arrancar el watcher antiguo en paralelo si falla el servicio nativo.
            recordingHandleNativeGpsInterruption('service-start-failed');
            return;
        }
        if (!(typeof gpsBackgroundIsActive === 'function' && gpsBackgroundIsActive())) {
            scheduleBgWatcherRecovery();
            notifyBgTrackingInterrupted();
        }
    }).catch(error => {
        console.error(`No se pudo ${operation} el seguimiento GPS:`, error);
        if (!useGps || !isRecording || isPaused || appExitInProgress
            || (typeof gpsBackgroundIsActive === 'function' && gpsBackgroundIsActive())) return;
        if (nativeGpsRecordingSessionAvailable()) {
            const detail = String(error && error.message || '');
            const reason = /permiso.*ubicaci[oó]n/i.test(detail)
                ? 'permission-revoked'
                : /ubicaci[oó]n.*desactivad/i.test(detail)
                    ? 'location-disabled' : 'service-start-failed';
            toast(reason === 'permission-revoked'
                ? 'Android no permite el GPS: restablece el permiso de ubicación y pulsa REANUDAR.'
                : reason === 'location-disabled'
                    ? 'Activa la ubicación del teléfono y pulsa REANUDAR.'
                    : `No se pudo iniciar el GPS nativo: ${detail || 'error del servicio'}.`, 7000);
            recordingHandleNativeGpsInterruption(reason);
            return;
        }
        toast(`No se pudo ${operation} el seguimiento GPS. Mantén la app abierta y comprueba el GPS.`, 7000);
        scheduleBgWatcherRecovery();
        notifyBgTrackingInterrupted();
    });
}

function createRecordingTimeTracker(saved, now = Date.now()) {
    const validMs = value => Number.isFinite(value) && value >= 0 ? value : 0;
    const totals = {
        movingMs: validMs(saved && saved.movingMs),
        stoppedMs: validMs(saved && saved.stoppedMs),
        unknownMs: validMs(saved && saved.unknownMs),
        pausedMs: validMs(saved && saved.pausedMs)
    };
    const timeReconstructionReady = !saved || saved.timeReconstructionReady === true;
    if (saved && Number.isFinite(saved.at) && now > saved.at) totals.unknownMs += now - saved.at;
    let lastAt = now;
    let paused = false;
    const readings = { gps: null, wheel: null };

    function advance(at) {
        if (!Number.isFinite(at) || at <= lastAt) return;
        let cursor = lastAt;
        while (cursor < at) {
            const reading = !paused && (readings.wheel && readings.wheel.until > cursor
                ? readings.wheel : readings.gps && readings.gps.until > cursor ? readings.gps : null);
            const end = paused || !reading ? at : Math.min(at, reading.until);
            const key = paused ? 'stoppedMs' : !reading ? 'unknownMs' : reading.moving ? 'movingMs' : 'stoppedMs';
            totals[key] += end - cursor;
            if (paused) totals.pausedMs += end - cursor;
            cursor = end;
        }
        lastAt = at;
    }

    return {
        observe(source, speedKmh, at = Date.now()) {
            if (!Object.prototype.hasOwnProperty.call(readings, source) || !Number.isFinite(at) || at < lastAt) return;
            advance(at);
            readings[source] = Number.isFinite(speedKmh) && speedKmh >= 0
                ? { moving: speedKmh >= 1.8, until: at + 5000 } : null;
        },
        pause(value, at = Date.now()) {
            advance(at);
            paused = Boolean(value);
            if (!paused) { readings.gps = null; readings.wheel = null; }
        },
        snapshot(at = Date.now()) {
            advance(at);
            return { ...totals, timeReconstructionReady, at: lastAt };
        }
    };
}

function reconstructOutdoorRecordingTimeStats(points, startedAt, finishedAt, trackerStats, gapSummary = {}) {
    if (!Array.isArray(points) || !trackerStats || trackerStats.timeReconstructionReady !== true) return null;
    const startMs = Number.isFinite(startedAt) ? startedAt : Date.parse(startedAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(finishedAt) || finishedAt < startMs) return null;
    const elapsedMs = finishedAt - startMs;
    const maxGapMs = GPS_TIME_RECONSTRUCTION_MAX_GAP_MS;
    let movingMs = 0;
    let stoppedFromFixesMs = 0;
    let derivedGapCount = 0;
    let derivedGapDurationMs = 0;
    let previous = null;
    let separated = true;
    let validPointCount = 0;

    const recordGap = durationMs => {
        if (durationMs <= maxGapMs) return;
        derivedGapCount++;
        derivedGapDurationMs += durationMs;
    };

    for (const point of points) {
        if (point === null) {
            separated = true;
            continue;
        }
        if (!Array.isArray(point)) {
            previous = null;
            separated = true;
            continue;
        }
        const at = Number(point[3]);
        const speedKmh = typeof point[6] === 'number' ? point[6] : NaN;
        if (!Number.isFinite(at) || at < startMs || at > finishedAt) {
            separated = true;
            continue;
        }
        validPointCount++;
        if (previous && at <= previous.at) {
            separated = true;
            continue;
        }
        const breaksBefore = separated || point[5] === 1;
        if (previous) {
            const intervalMs = at - previous.at;
            if (intervalMs > 0) {
                if (intervalMs > maxGapMs) {
                    recordGap(intervalMs);
                } else if (!breaksBefore && Number.isFinite(speedKmh) && speedKmh >= 0) {
                    if (speedKmh >= 1.8) movingMs += intervalMs;
                    else stoppedFromFixesMs += intervalMs;
                }
            }
        } else {
            recordGap(at - startMs);
        }
        previous = { at };
        separated = false;
    }
    if (previous) recordGap(finishedAt - previous.at);
    else if (validPointCount === 0) recordGap(elapsedMs);

    const pausedMs = Math.min(elapsedMs, validRecordingTimeMs(trackerStats.pausedMs));
    const trackerStoppedMs = Math.min(elapsedMs, validRecordingTimeMs(trackerStats.stoppedMs));
    const trackerStoppedAfterMovementMs = pausedMs
        + Math.max(0, trackerStoppedMs - pausedMs - movingMs);
    const stoppedMs = Math.min(elapsedMs - Math.min(elapsedMs, movingMs),
        Math.max(pausedMs + stoppedFromFixesMs, trackerStoppedAfterMovementMs));
    movingMs = Math.min(movingMs, elapsedMs - stoppedMs);
    const unknownMs = Math.max(0, elapsedMs - movingMs - stoppedMs);

    const byReason = {};
    const savedReasons = gapSummary && gapSummary.byReason && typeof gapSummary.byReason === 'object'
        ? gapSummary.byReason : {};
    let savedReasonCount = 0;
    for (const [reason, count] of Object.entries(savedReasons)) {
        if (Number.isSafeInteger(count) && count > 0) {
            byReason[reason] = count;
            savedReasonCount += count;
        }
    }
    const gpsGapCount = Math.max(derivedGapCount,
        Number.isSafeInteger(gapSummary.count) && gapSummary.count > 0 ? gapSummary.count : 0);
    const unclassifiedGaps = Math.max(0, gpsGapCount - savedReasonCount);
    if (unclassifiedGaps) byReason['gps-signal'] = (byReason['gps-signal'] || 0) + unclassifiedGaps;

    return {
        movingMs,
        stoppedMs,
        unknownMs,
        at: finishedAt,
        gpsGapCount,
        gpsGapDurationMs: Math.max(derivedGapDurationMs,
            validRecordingTimeMs(gapSummary.durationMs)),
        gpsGapReasons: byReason
    };
}

function validRecordingTimeMs(value) {
    return Number.isFinite(value) && value >= 0 ? value : 0;
}

function recordingHasGpsInterruption() {
    return Boolean(recordingGpsInterruption);
}

function renderRecordingGpsInterruption() {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('recording-gps-interruption');
    const message = document.getElementById('recording-gps-interruption-message');
    if (!banner || !message) return;
    banner.hidden = !isRecording || !recordingGpsInterruption;
    if (!recordingGpsInterruption) return;
    const messages = {
        'user-stopped': 'El GPS se detuvo desde la notificación.',
        'heartbeat-timeout': 'El GPS se pausó porque SENDA dejó de confirmar la sesión.',
        'permission-revoked': 'Android revocó el permiso de ubicación precisa.',
        'location-disabled': 'Los servicios de ubicación del teléfono están desactivados.',
        'service-error': 'El servicio GPS se detuvo por un error.',
        'service-stopped': 'El servicio GPS dejó de estar activo.',
        'service-unavailable': 'Android no permite reanudar el GPS en este momento.',
        'service-start-failed': 'No se pudo iniciar el servicio GPS.'
    };
    message.textContent = `${messages[recordingGpsInterruption.reason] || 'La captura GPS se ha interrumpido.'} La ruta está guardada hasta el último punto.`;
}

function recordingHandleNativeGpsInterruption(reason) {
    if (!isRecording) return;
    const normalizedReason = typeof reason === 'string' ? reason : 'service-stopped';
    const nativeGps = typeof window !== 'undefined' && window.MtbNativeGps;
    if (nativeGps && typeof nativeGps.isInterrupted === 'function'
        && !nativeGps.isInterrupted() && typeof nativeGps.requireManualResume === 'function') {
        nativeGps.requireManualResume();
    }
    if (!recordingGpsInterruption) {
        recordingGpsInterruption = {
            reason: normalizedReason,
            detectedAt: Date.now(),
            replayPendingFixes: !isPaused && !autoPaused
        };
    }
    if (!recordingPendingGpsGap) {
        recordingPendingGpsGap = {
            reason: recordingGpsInterruption.reason,
            notBeforeMs: recordingGpsInterruption.detectedAt
        };
    }
    if (!isPaused) pauseRecording();
    renderRecordingGpsInterruption();
    draftStateVersion++;
    scheduleDraftSave(0);
}

function recordingResolveGpsGap(previousAt, currentAt) {
    if (!recordingPendingGpsGap || !Number.isFinite(currentAt)
        || currentAt < recordingPendingGpsGap.notBeforeMs) return;
    const startAt = Number.isFinite(previousAt) ? previousAt : Date.parse(startedAt);
    const durationMs = currentAt - startAt;
    if (!Number.isFinite(startAt) || durationMs <= 0) return;
    if (Number.isFinite(startAt) && durationMs > GPS_TIME_RECONSTRUCTION_MAX_GAP_MS) {
        const reason = recordingPendingGpsGap.reason || 'gps-signal';
        recordingGpsGapSummary.count++;
        recordingGpsGapSummary.durationMs += durationMs;
        recordingGpsGapSummary.byReason[reason] = (recordingGpsGapSummary.byReason[reason] || 0) + 1;
    }
    recordingPendingGpsGap = null;
    recordingGpsInterruption = null;
    renderRecordingGpsInterruption();
    if (isRecording) scheduleDraftSave(0);
}

function recordingFinalizePendingGpsGap(finishedAt) {
    if (!recordingPendingGpsGap) return;
    const lastPoint = lastAccepted && Number.isFinite(lastAccepted.t)
        ? lastAccepted.t : Date.parse(startedAt);
    const durationMs = Number.isFinite(lastPoint) ? finishedAt - lastPoint : 0;
    if (durationMs > GPS_TIME_RECONSTRUCTION_MAX_GAP_MS) {
        const reason = recordingPendingGpsGap.reason || 'gps-signal';
        recordingGpsGapSummary.count++;
        recordingGpsGapSummary.durationMs += durationMs;
        recordingGpsGapSummary.byReason[reason] = (recordingGpsGapSummary.byReason[reason] || 0) + 1;
    }
    recordingPendingGpsGap = null;
    recordingGpsInterruption = null;
    renderRecordingGpsInterruption();
}

let recordingTimeTracker = null;

function elapsedSec() {
    return Math.floor((movingMs + (segStart ? Date.now() - segStart : 0)) / 1000);
}

function recordedMovingSec() {
    return typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker
        ? Math.floor(recordingTimeTracker.snapshot().movingMs / 1000)
        : elapsedSec();
}

function recordingObserveSpeed(source, speed, at = Date.now()) {
    if (isRecording && !isPaused && recordingTimeTracker) recordingTimeTracker.observe(source, speed, at);
}

function recordingCaptureSensorSample(at = Date.now()) {
    if (!isRecording || isPaused
        || !Number.isFinite(at) || typeof sensorStates === 'undefined') return;
    const freshValue = (value, receivedAt, min, max) =>
        Number.isFinite(value) && Number.isFinite(receivedAt)
            && at >= receivedAt && at - receivedAt <= 5000
            && value >= min && value <= max
            ? value
            : null;
    const sample = {
        elapsedSec: Math.floor(elapsedSec() / 5) * 5,
        timestampMs: at,
        heartRateBpm: freshValue(currentHr, sensorStates.hr.lastReadingAt, 1, 250),
        cadenceRpm: freshValue(currentCadence, sensorStates.cadence.lastCadenceAt, 1, 250),
        speedKmh: freshValue(currentBleSpeed, currentBleSpeedAt, 0, 100),
        powerWatts: freshValue(currentPower, sensorStates.power.lastReadingAt, 0, 2500)
    };
    if (!Object.keys(sample).some(key => key !== 'elapsedSec' && key !== 'timestampMs'
        && sample[key] !== null)) return;

    const last = recordingSensorSamples[recordingSensorSamples.length - 1];
    if (last && last.elapsedSec === sample.elapsedSec) {
        Object.keys(sample).forEach(key => {
            if (key !== 'elapsedSec' && sample[key] !== null) last[key] = sample[key];
        });
    } else if (recordingSensorSamples.length < 20000) {
        recordingSensorSamples.push(sample);
    } else {
        return;
    }
    recordingSensorSamplesRevision++;
    draftStateVersion++;
}

function totalSec() {
    const start = Date.parse(startedAt);
    return Number.isFinite(start) ? Math.max(0, Math.floor((Date.now() - start) / 1000)) : 0;
}
function updateTimerDisplay() {
    const movingSec = typeof recordedMovingSec === 'function' ? recordedMovingSec() : elapsedSec();
    $('m-moving').textContent = fmtClock(movingSec);
    $('m-time').textContent = fmtClock(totalSec());
    const times = typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker
        ? recordingTimeTracker.snapshot() : null;
    const stopped = $('m-stopped');
    const unknown = $('m-unknown');
    if (stopped) stopped.textContent = fmtClock(times ? Math.floor(times.stoppedMs / 1000) : 0);
    if (unknown) unknown.textContent = fmtClock(times ? Math.floor(times.unknownMs / 1000) : 0);
    const movingHours = movingSec / 3600;
    $('m-avg-speed').textContent = movingHours > 0 ? (totalDistance / movingHours).toFixed(1) : '0.0';
    if (typeof appStateUpdate === 'function') appStateUpdate({ recordingMetricsUpdatedAt: Date.now() });
}

function startTimerDisplay() {
    clearInterval(timerInterval);
    timerInterval = null;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    updateTimerDisplay();
    timerInterval = setInterval(updateTimerDisplay, 1000);
}

function startTimers() {
    clearInterval(draftInterval);
    startTimerDisplay();
    draftInterval = setInterval(saveDraft, 30000);
}
// En pausa el tiempo total sigue corriendo; solo se detiene el borrador.
function pauseTimers() {
    clearInterval(draftInterval);
    draftInterval = null;
    updateTimerDisplay();
}
function stopTimers() {
    clearInterval(timerInterval);
    clearInterval(draftInterval);
    timerInterval = draftInterval = null;
}

function setBtnState(s) {
    btnStart.classList.toggle('recording', s !== 'idle');
    lblStart.textContent = { idle: 'Iniciar actividad', recording: 'Pausar actividad', paused: 'Reanudar actividad', 'auto-paused': 'Pausa automática' }[s];
    if (typeof appStateUpdate === 'function') appStateUpdate({ recordingState: s });
    if (typeof updateGroupLiveSharingIndicator === 'function') updateGroupLiveSharingIndicator();
    icoStart.textContent = s === 'recording' ? 'Ⅱ' : '▶';
    $('map-live-title').textContent = ({ idle: 'Lista para grabar', recording: 'Grabación en directo', paused: 'Actividad en pausa', 'auto-paused': 'Pausa automática' })[s];
    $('page-map').dataset.recordingState = s;
    if (typeof mapPanelSyncActions === 'function') mapPanelSyncActions();
    if (s === 'idle') {
        mapPanelSetExpanded(true);
        if (typeof mapSideControlsSetVisible === 'function') mapSideControlsSetVisible(true);
    } else if (s === 'recording') {
        if (typeof mapPanelSetExpanded === 'function') mapPanelSetExpanded(false);
        if (typeof mapSideControlsScheduleAutoCollapse === 'function') mapSideControlsScheduleAutoCollapse();
    } else if (s === 'paused' || s === 'auto-paused') {
        if (typeof mapPanelSetExpanded === 'function') mapPanelSetExpanded(true);
    }
    $('btn-route-photo').hidden = s === 'idle';
}

function autoPauseMovementThreshold(accuracy) {
    return Math.max(12, Math.min(30, accuracy * 1.5));
}

function autoResumeMovementThreshold(accuracy) {
    return Math.max(20, Math.min(35, accuracy * 1.5));
}

function updateAutoPauseMovement(position, accuracy, timestamp, nativeSpeedMs, nativeSpeedIsValid) {
    const now = Date.now();
    if (!Number.isFinite(timestamp) || timestamp > now
        || now - timestamp > AUTO_PAUSE_SIGNAL_STALE_MS
        || (autoPauseLastSignalAt !== null && timestamp <= autoPauseLastSignalAt)) return;
    if (!autoPauseAnchor || autoPauseLastSignalAt === null
        || timestamp - autoPauseLastSignalAt > AUTO_PAUSE_SIGNAL_STALE_MS) {
        autoPauseAnchor = position;
        autoPauseLastMovementAt = timestamp;
    } else {
        const moved = dist(autoPauseAnchor, position) >= autoPauseMovementThreshold(accuracy);
        const speedIndicatesMovement = nativeSpeedIsValid === true
            && Number.isFinite(nativeSpeedMs)
            && nativeSpeedMs * 3.6 >= AUTO_PAUSE_MOVEMENT_SPEED_KMH;
        if (!moved && !speedIndicatesMovement) {
            autoPauseLastPosition = position;
            autoPauseLastSignalAt = timestamp;
            return;
        }
        if (moved) autoPauseAnchor = position;
        autoPauseLastMovementAt = timestamp;
    }
    autoPauseLastPosition = position;
    autoPauseLastSignalAt = timestamp;
}

function updateAutoPauseResume(position, accuracy, timestamp) {
    const now = Date.now();
    if (!Number.isFinite(timestamp) || timestamp > now
        || now - timestamp > AUTO_PAUSE_SIGNAL_STALE_MS
        || (autoPauseLastSignalAt !== null && timestamp <= autoPauseLastSignalAt)) return;
    if (autoPauseLastSignalAt !== null
        && timestamp - autoPauseLastSignalAt > AUTO_PAUSE_SIGNAL_STALE_MS) {
        autoPauseResumeCandidate = null;
    }
    const fromPauseAnchor = autoPauseAnchor ? dist(autoPauseAnchor, position) : 0;
    if (!autoPauseResumeCandidate) {
        if (fromPauseAnchor >= autoResumeMovementThreshold(accuracy)) {
            autoPauseResumeCandidate = { distance: fromPauseAnchor, startedAt: timestamp };
        }
        autoPauseLastSignalAt = timestamp;
        return;
    }

    const confirmedTravel = Math.max(6, Math.min(10, accuracy * 0.4));
    const confirmed = timestamp - autoPauseResumeCandidate.startedAt >= AUTO_RESUME_CONFIRM_MS &&
        fromPauseAnchor >= autoResumeMovementThreshold(accuracy) &&
        fromPauseAnchor >= autoPauseResumeCandidate.distance + confirmedTravel;
    autoPauseLastSignalAt = timestamp;
    if (confirmed) {
        resumeRecording(true, position, timestamp);
    } else if (timestamp - autoPauseResumeCandidate.startedAt >= AUTO_RESUME_CONFIRM_MS * 6) {
        autoPauseResumeCandidate = null;
    }
}

function startAutoPauseMonitor() {
    clearInterval(autoPauseInterval);
    autoPauseInterval = setInterval(() => {
        const now = Date.now();
        const hasFreshSignal = autoPauseLastSignalAt !== null
                && now >= autoPauseLastSignalAt
                && now - autoPauseLastSignalAt <= AUTO_PAUSE_SIGNAL_STALE_MS;
        if (hasFreshSignal && isRecording && !isPaused && autoPauseLastMovementAt !== null
            && now - autoPauseLastMovementAt >= AUTO_PAUSE_AFTER_MS) {
            pauseRecording(true);
        }
    }, 1000);
}

function stopAutoPauseMonitor() {
    clearInterval(autoPauseInterval);
    autoPauseInterval = null;
}

function resetAutoPauseState() {
    stopAutoPauseMonitor();
    autoPaused = false;
    autoPauseAnchor = null;
    autoPauseLastPosition = null;
    autoPauseLastMovementAt = null;
    autoPauseLastSignalAt = null;
    autoPauseResumeCandidate = null;
}

function resetRecordingState() {
    recordingNativeGpsSessionId = null;
    recordingNativeGpsLastSequence = 0;
    recordingNativeGpsPendingSequence = null;
    clearBgWatcherRecovery();
    resetAutoPauseState();
    if (typeof resetGpsRecordingTrackState === 'function') resetGpsRecordingTrackState();
    if (typeof resetSensorRecordingBaselines === 'function') resetSensorRecordingBaselines();
    clearTimeout(draftSaveTimer);
    clearTimeout(draftSaveMaxWaitTimer);
    draftSaveTimer = null;
    draftSaveMaxWaitTimer = null;
    draftSessionId++;
    pendingDraft = null;
    draftStateVersion = 0;
    draftRevision = 0;
    draftSavedRevision = 0;
    recordingLiveLocationEnabled = false;
    recordingLiveLocationScope = '';
    recordingSensorSamples = [];
    recordingSensorSamplesRevision = 0;
    draftSavedSensorSamplesRevision = 0;
    recordingGpsInterruption = null;
    recordingPendingGpsGap = null;
    recordingGpsGapSummary = { count: 0, durationMs: 0, byReason: {} };
    if (typeof renderRecordingGpsInterruption === 'function') renderRecordingGpsInterruption();
    points = [];
    draftSavedPointCount = 0;
    draftSavedPointChunkCount = 0;
    draftSavedPoiCount = 0;
    draftSavedSensorSampleCount = 0;
    totalDistance = 0;
    elev = makeElevTracker();
    lastAccepted = null;
    resumeBreak = false;
    movingMs = 0;
    segStart = null;
    startedAt = null;
    recordingTimeTracker = null;
    recordingPois = [];
    showRoutePoisOnMap(followedRoute ? followedRoute.pois : []);
}

function resetCadenceDisplay() {
    if (typeof sensorStates !== 'undefined' && sensorStates.cadence.connected
        && typeof updateCadence === 'function') updateCadence(0);
}

function addRoutePhoto() {
    if (!isRecording) { toast('Empieza una ruta antes de añadir una foto.'); return; }
    if (recordingPois.length >= ROUTE_POI_MAX_PHOTOS) {
        toast(`Cada ruta puede tener hasta ${ROUTE_POI_MAX_PHOTOS} fotos.`);
        return;
    }
    if (lastLat === null || lastLon === null || !Number.isFinite(lastAccuracy) || lastAccuracy > MAX_ACC_M) {
        toast('Espera a tener una posición GPS precisa antes de añadir la foto.');
        return;
    }
    routePhotoCapturePosition = { lat: lastLat, lng: lastLon };
    const input = $('route-photo-input');
    input.value = '';
    input.click();
}

if (typeof $ === 'function') {
    $('btn-route-photo')?.addEventListener('click', addRoutePhoto);
    $('route-photo-input')?.addEventListener('change', async event => {
    const file = event.target.files && event.target.files[0];
    const position = routePhotoCapturePosition;
    routePhotoCapturePosition = null;
    if (!file || !position) return;
    if (!isRecording) { toast('La ruta ya no está grabándose; no se añadió la foto.'); return; }
    const processing = prepareRoutePoiPhoto(file);
    routePhotoProcessing = processing;
    try {
        const photo = await processing;
        if (!isRecording) { toast('La ruta ya no está grabándose; no se añadió la foto.'); return; }
        if (recordingPois.length >= ROUTE_POI_MAX_PHOTOS) {
            toast(`Cada ruta puede tener hasta ${ROUTE_POI_MAX_PHOTOS} fotos.`);
            return;
        }
        const capturedAt = new Date();
        let savedCopyPath = '';
        let copyFailed = false;
        try {
            savedCopyPath = await saveRoutePhotoToPhone(file, startedAt, capturedAt) || '';
        } catch (error) {
            console.warn('No se pudo guardar una copia de la foto en Documentos:', error);
            copyFailed = true;
        }
        recordingPois.push({
            lat: position.lat,
            lng: position.lng,
            caption: 'Foto de ruta',
            photo,
            createdAt: capturedAt.toISOString(),
            savedCopyPath
        });
        showRoutePoisOnMap([...(followedRoute ? followedRoute.pois : []), ...recordingPois]);
        scheduleDraftSave(0);
        toast(savedCopyPath
            ? 'Foto añadida y guardada en Documentos/MTB Camboya PRO/Rutas.'
            : copyFailed
                ? 'Foto añadida a la ruta, pero no se pudo copiar a Documentos.'
                : 'Foto añadida como punto de interés de la ruta.');
    } catch (error) {
        console.warn('No se pudo añadir la foto a la ruta:', error);
        toast(`No se pudo añadir la foto: ${error.message || 'error al procesarla'}`);
    } finally {
        if (routePhotoProcessing === processing) routePhotoProcessing = null;
        event.target.value = '';
    }
    });
}

let recordingGarageBikeId = 'default';
let recordingGarageOwnerIdentity = '';
let recordingAccountOwnerIdentity = '';
let recordingLocalDataScope = '';

function confirmDiscardLegacyIndoorDraftBeforeRecording(activityType, shareLiveLocation) {
    void (async () => {
        const discard = await modal({
            title: 'Borrador antiguo conservado',
            message: 'Solo se puede guardar un borrador de grabación a la vez. Para iniciar una grabación nueva hay que eliminar este borrador sin trazado GPS. ¿Eliminarlo y empezar?',
            ok: 'Eliminar y empezar',
            cancel: 'Conservar'
        });
        if (!discard) return;
        if (await clearDraft({ throwOnError: true }) === false) return;
        recordingLegacyIndoorDraftPreserved = false;
        startRecording(activityType, shareLiveLocation);
    })().catch(error => {
        console.warn('No se pudo eliminar el borrador indoor conservado:', error);
        toast('No se pudo eliminar el borrador indoor. La nueva grabación no ha comenzado.');
    });
}

function startRecording(activityType, shareLiveLocation = false) {
    if ((typeof draftRestoreOperation !== 'undefined' && draftRestoreOperation)
        || (typeof recordingProtectedDraftPreserved !== 'undefined'
            && recordingProtectedDraftPreserved)) {
        toast('Hay un borrador local conservado que no pertenece de forma verificable a esta cuenta. Cierra sesión para recuperarlo o inicia sesión con su cuenta propietaria.');
        return false;
    }
    if (typeof recordingLegacyIndoorDraftPreserved !== 'undefined'
        && recordingLegacyIndoorDraftPreserved) {
        confirmDiscardLegacyIndoorDraftBeforeRecording(activityType, shareLiveLocation);
        return false;
    }
    if (appExitInProgress) return false;
    unlockOffRouteSound();
    if (navigator.vibrate && localStorage.getItem('mtb_pro_recording_haptics') !== '0') navigator.vibrate([45, 35, 65]);
    resetRecordingState();
    batteryWarnings.clear();
    batteryPollAt = 0;
    $('ride-battery').textContent = '🔋 --';
    recordingActivityType = Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, activityType) ? activityType : 'mtb';
    recordingGarageBikeId = typeof garageFleet !== 'undefined' && garageFleet ? garageFleet.activeBikeId : 'default';
    recordingGarageOwnerIdentity = localStorage.getItem('mtb_pro_garage_account_owner') || '';
    recordingAccountOwnerIdentity = '';
    if (typeof Cloud !== 'undefined') {
        if (Cloud.loggedIn()) recordingAccountOwnerIdentity = Cloud.localAccountIdentity;
    }
    recordingLocalDataScope = recordingAccountOwnerIdentity ? 'account' : 'device';
    const liveLocationScope = typeof safetyCurrentGroupTrackingScope === 'function'
        ? safetyCurrentGroupTrackingScope()
        : '';
    recordingLiveLocationEnabled = shareLiveLocation === true && Boolean(liveLocationScope);
    recordingLiveLocationScope = recordingLiveLocationEnabled ? liveLocationScope : '';
    if (shareLiveLocation && !recordingLiveLocationEnabled) {
        toast('No se pudo activar la ubicación en directo: comprueba que sigues en el grupo activo.');
    }
    recordingNativeGpsSessionId = typeof window !== 'undefined'
        && window.MtbNativeGps && window.MtbNativeGps.isAvailable()
        ? createNativeGpsRecordingSessionId() : null;
    recordingNativeGpsLastSequence = 0;
    recordingNativeGpsPendingSequence = null;
    if (typeof recordingGpsInterruption !== 'undefined') recordingGpsInterruption = null;
    if (typeof recordingPendingGpsGap !== 'undefined') recordingPendingGpsGap = null;
    if (typeof recordingGpsGapSummary !== 'undefined') {
        recordingGpsGapSummary = { count: 0, durationMs: 0, byReason: {} };
    }
    if (typeof renderRecordingGpsInterruption === 'function') renderRecordingGpsInterruption();
    rememberLastRecordingActivityType(recordingActivityType);
    isRecording = true;
    isPaused = false;
    startedAt = new Date().toISOString();
    segStart = Date.now();
    if (typeof createRecordingTimeTracker === 'function') recordingTimeTracker = createRecordingTimeTracker(null, Date.parse(startedAt));
    // The durable draft and session ID exist before the native service is started.
    refreshGpsMode();
    $('m-dist').textContent = '0.00';
    $('m-elevation').textContent = '0';
    clearRoutePolylines();
    clearLastRideMapPreview();
    setBtnState('recording');
    startTimers();
    startAutoPauseMonitor();
    startRideAdvisories();
    following = true;
    updateCenterBtn();
    if (followedRoute) followedRoute.hasReachedRoute = false;
    if (typeof safetyOnRecordingStarted === 'function') {
        safetyOnRecordingStarted().catch(error => console.error('No se pudo activar la protección de ruta:', error));
    }
    if (typeof safetyRender === 'function') safetyRender();
    if (typeof sensorsReconnectNow === 'function') sensorsReconnectNow();
    publishMyLocation(true);
    startTrackingSafely(true, true, 'iniciar');
}

function pauseRecording(automatic = false) {
    if (!isRecording || isPaused) return;
    const accountDeletion = typeof Cloud !== 'undefined' && Cloud.accountDeletionInProgress === true;
    const interruptedGps = typeof recordingGpsInterruption !== 'undefined'
        && Boolean(recordingGpsInterruption);
    if (!automatic && !interruptedGps && nativeGpsRecordingSessionAvailable()
        && window.MtbNativeGps.beginPauseTransition) {
        window.MtbNativeGps.beginPauseTransition();
    }
    const pauseAt = automatic && autoPauseLastMovementAt !== null
        ? autoPauseLastMovementAt
        : Date.now();
    if (automatic && typeof recordingPendingGpsGap !== 'undefined' && !recordingPendingGpsGap) {
        recordingPendingGpsGap = { reason: 'auto-pause', notBeforeMs: pauseAt };
    } else if (!automatic && !interruptedGps
        && typeof recordingPendingGpsGap !== 'undefined' && !recordingPendingGpsGap) {
        recordingPendingGpsGap = { reason: 'manual-pause', notBeforeMs: pauseAt };
    }
    if (segStart !== null) {
        movingMs += Math.max(0, pauseAt - segStart);
        segStart = null;
    }
    if (typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker) recordingTimeTracker.pause(true);
    isPaused = true;
    autoPaused = automatic;
    resetCadenceDisplay();
    if (typeof resetSensorRecordingBaselines === 'function') resetSensorRecordingBaselines();
    refreshGpsMode();
    if (!automatic && followedRoute && window.MtbNativeGps
        && window.MtbNativeGps.endPauseTransition) {
        Promise.resolve(nativeGpsLifecyclePromise)
            .catch(() => {})
            .finally(() => window.MtbNativeGps.endPauseTransition());
    }
    stopAutoPauseMonitor();
    pauseTimers();
    stopRideAdvisories();
    releaseWake();
    if (!automatic && !followedRoute && !interruptedGps) {
        const stoppingGps = stopBgWatcher({
            resumeForegroundGps: !accountDeletion,
            stopService: accountDeletion
        });
        if (stoppingGps && typeof stoppingGps.catch === 'function') {
            stoppingGps.catch(error => {
                console.warn('No se pudo pausar el GPS al detener la grabación:', error);
                if (!(typeof recordingFinalizationPending !== 'undefined' && recordingFinalizationPending)) {
                    toast('No se pudo detener correctamente el GPS; la grabación permanece en pausa.', 7000);
                }
            }).finally(() => {
                if (window.MtbNativeGps && window.MtbNativeGps.endPauseTransition) {
                    window.MtbNativeGps.endPauseTransition();
                }
            });
        }
    } else if (autoPauseLastPosition) {
        autoPauseAnchor = autoPauseLastPosition;
        autoPauseResumeCandidate = null;
    }
    removeMyLiveLocation();
    setBtnState(automatic ? 'auto-paused' : 'paused');
    if (!automatic && navigator.vibrate && localStorage.getItem('mtb_pro_recording_haptics') !== '0') navigator.vibrate(45);
    $('m-speed').textContent = '0.0';
    scheduleDraftSave(0);
    if (typeof safetyRender === 'function') safetyRender();
    if (automatic) toast(`Pausa automática: sin movimiento durante ${AUTO_PAUSE_AFTER_MS / 1000} segundos.`);
}

function resumeRecording(automatic = false, position = null, signalTimestamp = null) {
    if (appExitInProgress) return false;
    if (!automatic) {
        const nativeGps = typeof window !== 'undefined' && window.MtbNativeGps;
        if (nativeGps && typeof nativeGps.allowManualResume === 'function') {
            nativeGps.allowManualResume();
        }
        if (typeof recordingGpsInterruption !== 'undefined') recordingGpsInterruption = null;
        if (typeof renderRecordingGpsInterruption === 'function') renderRecordingGpsInterruption();
    }
    unlockOffRouteSound();
    isPaused = false;
    autoPaused = false;
    if (typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker) recordingTimeTracker.pause(false);
    refreshGpsMode();
    segStart = Date.now();
    resumeBreak = !automatic; // la pausa automática mantiene el track unido; la manual inicia otro tramo
    autoPauseAnchor = position;
    autoPauseLastPosition = position;
    const activityTimestamp = position
        ? (Number.isFinite(signalTimestamp) ? signalTimestamp : Date.now())
        : null;
    autoPauseLastMovementAt = activityTimestamp;
    autoPauseLastSignalAt = activityTimestamp;
    autoPauseResumeCandidate = null;
    setBtnState('recording');
    if (!automatic && navigator.vibrate && localStorage.getItem('mtb_pro_recording_haptics') !== '0') navigator.vibrate([40, 30, 55]);
    startTimers();
    startAutoPauseMonitor();
    startRideAdvisories();
    publishMyLocation(true);
    startTrackingSafely(false, true, 'reanudar');
    if (typeof safetyRender === 'function') safetyRender();
    if (typeof sensorsReconnectNow === 'function') sensorsReconnectNow();
    if (automatic) toast('Grabación reanudada automáticamente.');
}

const MAP_RECORDING_HOLD_MS = 1000;
const MAP_RECORDING_HOLD_MOVE_THRESHOLD_PX = 28;

function bindMapRecordingHold(button) {
    let holdTimer = null;
    let activePointerId = null;
    let pointerStart = null;
    let activeKeyboardKey = null;
    let suppressKeyboardClick = false;

    const clearHold = () => {
        if (holdTimer !== null) {
            window.clearTimeout(holdTimer);
            holdTimer = null;
        }
        button.classList.remove('is-holding');
    };
    const startHold = () => {
        if (holdTimer !== null) return;
        button.classList.add('is-holding');
        holdTimer = window.setTimeout(() => {
            holdTimer = null;
            button.classList.remove('is-holding');
            button.click();
        }, MAP_RECORDING_HOLD_MS);
    };
    const finishPointer = event => {
        if (activePointerId !== event.pointerId) return;
        activePointerId = null;
        pointerStart = null;
        clearHold();
    };

    button.addEventListener('pointerdown', event => {
        if (event.isPrimary === false || event.button !== 0 || button.disabled || holdTimer !== null) return;
        activePointerId = event.pointerId;
        pointerStart = [event.clientX, event.clientY];
        button.setPointerCapture(event.pointerId);
        startHold();
    });
    button.addEventListener('pointermove', event => {
        if (activePointerId !== event.pointerId || !pointerStart) return;
        const dx = event.clientX - pointerStart[0];
        const dy = event.clientY - pointerStart[1];
        if (dx * dx + dy * dy > MAP_RECORDING_HOLD_MOVE_THRESHOLD_PX ** 2) finishPointer(event);
    });
    button.addEventListener('pointerup', finishPointer);
    button.addEventListener('pointercancel', finishPointer);
    button.addEventListener('lostpointercapture', finishPointer);
    button.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (event.repeat || activeKeyboardKey || holdTimer !== null || button.disabled) return;
        activeKeyboardKey = event.key;
        suppressKeyboardClick = true;
        startHold();
    });
    button.addEventListener('keyup', event => {
        if (activeKeyboardKey !== event.key) return;
        event.preventDefault();
        activeKeyboardKey = null;
        clearHold();
        window.setTimeout(() => { suppressKeyboardClick = false; }, 0);
    });
    button.addEventListener('blur', () => {
        activeKeyboardKey = null;
        activePointerId = null;
        pointerStart = null;
        clearHold();
    });
    button.addEventListener('contextmenu', event => event.preventDefault());
    button.addEventListener('click', event => {
        if (!event.isTrusted || (event.detail === 0 && !suppressKeyboardClick)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);
}

const LAST_RECORDING_ACTIVITY_TYPE_KEY = 'mtb_pro_last_activity_type';

function readLastRecordingActivityType() {
    try {
        const activityType = localStorage.getItem(LAST_RECORDING_ACTIVITY_TYPE_KEY);
        return Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, activityType) ? activityType : 'mtb';
    } catch (error) {
        console.warn('No se pudo recuperar la última actividad:', error);
        return 'mtb';
    }
}

function rememberLastRecordingActivityType(activityType) {
    if (!Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, activityType)) return;
    try {
        localStorage.setItem(LAST_RECORDING_ACTIVITY_TYPE_KEY, activityType);
    } catch (error) {
        console.warn('No se pudo guardar la última actividad:', error);
    }
}

let selectedRecordingActivityType = 'mtb';
let selectedRecordingLiveLocation = false;
let selectedRecordingLiveLocationGroupId = '';

const RECORDING_ACTIVITY_ILLUSTRATIONS = {
    mtb: 'app/activity-icons/mtb.png',
    hiking: 'app/activity-icons/hiking.png',
    road: 'app/activity-icons/road.png',
    horse: 'app/activity-icons/horse.png',
    running: 'app/activity-icons/running.png',
};

function setRecordingActivityIllustration(element, type) {
    const source = RECORDING_ACTIVITY_ILLUSTRATIONS[type];
    if (!source) {
        console.error(`No hay ilustración para la actividad "${type}".`);
        return false;
    }
    const image = document.createElement('img');
    image.className = 'activity-type-illustration';
    image.src = source;
    image.alt = '';
    image.setAttribute('aria-hidden', 'true');
    element.replaceChildren(image);
    return true;
}

function renderActivityTypeOptions() {
    const options = $('activity-type-options');
    if (!options) return false;
    const activityOptions = Object.entries(ACTIVITY_TYPES).map(([type, activity]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'activity-type-option';
        button.dataset.activityType = type;
        button.setAttribute('aria-pressed', String(type === selectedRecordingActivityType));

        const icon = document.createElement('span');
        icon.className = 'activity-type-option-icon';
        setRecordingActivityIllustration(icon, type);
        const label = document.createElement('span');
        label.className = 'activity-type-option-label';
        label.textContent = activity.label;
        button.append(icon, label);
        return button;
    });
    options.replaceChildren(...activityOptions);
    return true;
}

function openActivityTypeDialog() {
    const dialog = $('activity-type-dialog');
    if (!dialog || typeof dialog.showModal !== 'function') {
        console.error('No se puede seleccionar la actividad: falta el diálogo de actividades.');
        return;
    }
    selectedRecordingActivityType = readLastRecordingActivityType();
    selectedRecordingLiveLocation = false;
    selectedRecordingLiveLocationGroupId = '';
    if (!renderActivityTypeOptions()) {
        console.error('No se puede seleccionar la actividad: falta la lista de actividades.');
        return;
    }
    updateActivityLiveSharingButton();
    dialog.showModal();
}

let recordingActionPending = false;
let recordingFinalizationPending = false;
const activityTypeOptions = typeof $ === 'function' ? $('activity-type-options') : null;
const activityLiveSharingButton = typeof $ === 'function' ? $('activity-live-sharing') : null;

function updateActivityLiveSharingButton() {
    if (!activityLiveSharingButton) return;
    const groups = typeof liveSharingGroupChoices === 'function' ? liveSharingGroupChoices() : [];
    if (!groups.some(group => group.id === selectedRecordingLiveLocationGroupId)) {
        selectedRecordingLiveLocationGroupId = (groups.find(group => group.active) || groups[0] || {}).id || '';
    }
    const available = groups.length > 0;
    const enabled = available && selectedRecordingLiveLocation;
    activityLiveSharingButton.disabled = !available;
    activityLiveSharingButton.setAttribute('aria-pressed', String(enabled));
    const groupSelect = $('activity-live-sharing-group');
    const groupWrap = $('activity-live-sharing-group-wrap');
    if (groupSelect) {
        groupSelect.replaceChildren(...groups.map(group => {
            const option = document.createElement('option');
            option.value = group.id;
            option.textContent = group.name;
            return option;
        }));
        groupSelect.value = selectedRecordingLiveLocationGroupId;
    }
    if (groupWrap) groupWrap.hidden = !enabled;
    const state = $('activity-live-sharing-state');
    if (state) state.textContent = enabled ? 'ACTIVADO' : 'DESACTIVADO';
    const hint = $('activity-live-sharing-hint');
    if (hint) {
        hint.textContent = available
                ? 'Selecciona un único grupo. Tu posición se compartirá con sus miembros mientras grabas.'
                : 'Necesitas iniciar sesión y pertenecer al menos a un grupo para compartir.';
    }
    const scope = $('activity-live-sharing-scope');
    if (scope) scope.textContent = enabled
        ? 'Solo para esta actividad · al elegir otro grupo también cambiará el grupo activo de la app.'
        : 'Solo para esta actividad · empieza desactivado cada vez.';
}

if (activityTypeOptions) {
    activityTypeOptions.addEventListener('click', event => {
        const option = event.target.closest('button[data-activity-type]');
        if (!option || !activityTypeOptions.contains(option)
            || !Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, option.dataset.activityType)) return;
        selectedRecordingActivityType = option.dataset.activityType;
        activityTypeOptions.querySelectorAll('button[data-activity-type]').forEach(button => {
            button.setAttribute('aria-pressed', String(button === option));
        });
        updateActivityLiveSharingButton();
    });
}

if (activityLiveSharingButton) {
    activityLiveSharingButton.addEventListener('click', () => {
        if (activityLiveSharingButton.disabled) return;
        selectedRecordingLiveLocation = !selectedRecordingLiveLocation;
        updateActivityLiveSharingButton();
    });
}
const activityLiveSharingGroup = typeof $ === 'function' ? $('activity-live-sharing-group') : null;
if (activityLiveSharingGroup) {
    activityLiveSharingGroup.addEventListener('change', () => {
        selectedRecordingLiveLocationGroupId = activityLiveSharingGroup.value;
    });
}

const activityTypeDialog = typeof $ === 'function' ? $('activity-type-dialog') : null;
const activityTypeClose = typeof $ === 'function' ? $('activity-type-close') : null;
const activityTypeCancel = typeof $ === 'function' ? $('activity-type-cancel') : null;
if (activityTypeDialog) {
    [activityTypeClose, activityTypeCancel].forEach(button => {
        if (button) button.addEventListener('click', () => activityTypeDialog.close());
    });
}

const activityTypeStart = typeof $ === 'function' ? $('activity-type-start') : null;
if (activityTypeStart && activityTypeDialog) {
    activityTypeStart.addEventListener('click', async () => {
        if (recordingActionPending) return;
        recordingActionPending = true;
        try {
            const activityType = selectedRecordingActivityType;
            const shareLiveLocation = selectedRecordingLiveLocation;
            const liveSharingGroupId = selectedRecordingLiveLocationGroupId;
            activityTypeDialog.close();
            if (typeof gpsPrepareForRecording === 'function' && !(await gpsPrepareForRecording())) return;
            if (shareLiveLocation && (typeof selectLiveSharingGroup !== 'function'
                || !await selectLiveSharingGroup(liveSharingGroupId))) {
                toast('No se pudo activar la ubicación en directo para el grupo elegido. La actividad no se ha iniciado.');
                return;
            }
            startRecording(activityType, shareLiveLocation);
        } finally {
            recordingActionPending = false;
        }
    });
}

const recordingGpsResumeButton = typeof document !== 'undefined'
    && typeof document.getElementById === 'function'
    ? document.getElementById('recording-gps-resume') : null;
recordingGpsResumeButton?.addEventListener('click', () => {
    if (!isRecording || !recordingGpsInterruption) return;
    resumeRecording();
});

if (typeof btnStart !== 'undefined' && btnStart) {
    bindMapRecordingHold(btnStart);
    btnStart.addEventListener('click', async () => {
        if (recordingActionPending) return;
        recordingActionPending = true;
        try {
            if (!isRecording) {
                openActivityTypeDialog();
            }
            else if (!isPaused) pauseRecording();
            else resumeRecording();
        } finally {
            recordingActionPending = false;
        }
    });
}

if (typeof btnStop !== 'undefined' && btnStop) {
    bindMapRecordingHold(btnStop);
    btnStop.addEventListener('click', async () => {
        if (recordingActionPending) return;
        recordingActionPending = true;
        recordingFinalizationPending = true;
        try {
            await finishRecording();
        } catch (error) {
            console.warn('No se pudo completar la finalización de la actividad:', error);
            toast('No se pudo completar la finalización. Comprueba el estado de la actividad y vuelve a intentarlo.', 7000);
        } finally {
            recordingFinalizationPending = false;
            recordingActionPending = false;
        }
    });
}

async function finishRecording() {
    const wasPaused = isPaused;
    if (!wasPaused) pauseRecording();
    if (nativeGpsRecordingSessionAvailable()) {
        toast('Guardando y confirmando los últimos puntos GPS...', 5000);
        await nativeGpsLifecyclePromise;
        await window.MtbNativeGps.flush({
            sessionId: recordingNativeGpsSessionId,
            recordWhilePaused: Boolean(recordingGpsInterruption
                && recordingGpsInterruption.replayPendingFixes)
        });
        if (!await saveDraft()) throw new Error('No se pudo guardar la última posición GPS antes de finalizar.');
    }
    const resumeAfterCancelledFinish = () => {
        if (!wasPaused && isRecording && isPaused) resumeRecording();
    };
    const minDistance = ({ mtb: 0.5, road: 0.5, hiking: 0.1, running: 0.1, horse: 0.2 })[recordingActivityType] ?? 0.5;
    const currentTimeStats = typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker
        ? recordingTimeTracker.snapshot() : null;
    const currentReconstructedStats = currentTimeStats
        && typeof reconstructOutdoorRecordingTimeStats === 'function'
        ? reconstructOutdoorRecordingTimeStats(
            points, startedAt, currentTimeStats.at, currentTimeStats,
            typeof recordingGpsGapSummary !== 'undefined' ? recordingGpsGapSummary : {}
        ) : null;
    const currentMovingMs = currentReconstructedStats
        ? currentReconstructedStats.movingMs
        : currentTimeStats ? currentTimeStats.movingMs : movingMs + (segStart ? Math.max(0, Date.now() - segStart) : 0);
    const isShort = currentMovingMs < 120000 || totalDistance < minDistance;
    let choice;
    let routeName = null;
    try {
        choice = isShort
            ? await modal({
                title: 'Actividad corta',
                message: `La actividad no alcanza los 2 minutos de movimiento o ${(minDistance * 1000).toFixed(0)} m.`,
                ok: 'Guardar igualmente',
                cancel: 'Seguir grabando',
                extra: 'Descartar',
                variant: 'short-recording'
            })
            : await modal({ message: '¿Finalizar y guardar esta ruta?', ok: 'Guardar', cancel: 'Seguir grabando' });
        if (choice === false || choice === null) {
            resumeAfterCancelledFinish();
            return;
        }

        if (choice === 'extra') {
            const latestTimeStats = typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker
                ? recordingTimeTracker.snapshot() : null;
            const latestReconstructedStats = latestTimeStats
                && typeof reconstructOutdoorRecordingTimeStats === 'function'
                ? reconstructOutdoorRecordingTimeStats(
                    points, startedAt, latestTimeStats.at, latestTimeStats,
                    typeof recordingGpsGapSummary !== 'undefined' ? recordingGpsGapSummary : {}
                ) : null;
            const latestMovingMs = latestReconstructedStats
                ? latestReconstructedStats.movingMs
                : latestTimeStats ? latestTimeStats.movingMs : movingMs;
            if (latestMovingMs >= 120000 && totalDistance >= minDistance) {
                const confirmed = await modal({
                    message: 'La actividad ya no es corta. ¿Quieres descartarla sin guardarla?',
                    ok: 'Descartar', cancel: 'Seguir grabando'
                });
                if (!confirmed) {
                    resumeAfterCancelledFinish();
                    return;
                }
            }
        } else {
            const startTime = new Date(startedAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
            const baseName = `${fmtDate(startedAt)} · ${startTime}`;
            const prefix = routeActivityPrefix(recordingActivityType);
            const existingNames = new Set(savedRoutes.map(route => route.name));
            let suggestedName = baseName;
            let number = 2;
            while (existingNames.has(`${prefix}${suggestedName}`)) suggestedName = `${baseName} (${number++})`;
            routeName = await promptRequiredRouteName(suggestedName);
            if (routeName === null) {
                toast('La ruta no se ha guardado; puedes finalizarla cuando quieras.');
                resumeAfterCancelledFinish();
                return;
            }
            if (routePhotoProcessing) await routePhotoProcessing;
        }
    } catch (error) {
        resumeAfterCancelledFinish();
        throw error;
    }
    const hasRoute = choice !== 'extra';
    const finishedAt = Date.now();
    if (typeof recordingFinalizePendingGpsGap === 'function') recordingFinalizePendingGpsGap(finishedAt);
    const trackerTimeStats = typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker
        ? recordingTimeTracker.snapshot(finishedAt) : null;
    const reconstructedTimeStats = trackerTimeStats
        && typeof reconstructOutdoorRecordingTimeStats === 'function'
        ? reconstructOutdoorRecordingTimeStats(
            points, startedAt, finishedAt, trackerTimeStats,
            typeof recordingGpsGapSummary !== 'undefined' ? recordingGpsGapSummary : {}
        ) : null;
    const gapSummary = typeof recordingGpsGapSummary !== 'undefined' && recordingGpsGapSummary
        ? recordingGpsGapSummary : { count: 0, durationMs: 0, byReason: {} };
    const timeStats = trackerTimeStats
        ? reconstructedTimeStats || {
            movingMs: trackerTimeStats.movingMs,
            stoppedMs: trackerTimeStats.stoppedMs,
            unknownMs: trackerTimeStats.unknownMs,
            at: trackerTimeStats.at,
            ...(gapSummary.count > 0 ? {
                gpsGapCount: gapSummary.count,
                gpsGapDurationMs: gapSummary.durationMs,
                gpsGapReasons: { ...gapSummary.byReason }
            } : {})
        }
        : null;
    if (typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker) {
        recordingTimeTracker.pause(true, finishedAt);
    }
    const sec = Math.round((timeStats ? timeStats.movingMs : movingMs) / 1000);
    let routeSaved = !hasRoute;
    try {
        if (hasRoute) {
            resetAutoPauseState();
            stopTimers();
            stopRideAdvisories();
            releaseWake();
            await stopBgWatcher();
            removeMyLiveLocation();
            setBtnState('paused');
            $('m-speed').textContent = '0.0';
            const hrs = points.filter(Array.isArray)
                .map(p => p[4]).filter(h => Number.isFinite(h) && h > 0);
            const sensorHrs = recordingSensorSamples
                .map(sample => sample.heartRateBpm)
                .filter(value => Number.isFinite(value) && value > 0);
            const routePoints = points.slice();
            while (routePoints.length && !Array.isArray(routePoints[routePoints.length - 1])) {
                routePoints.pop();
            }
            const route = {
                id: Date.now(),
                kind: 'recorded',
                garageBikeId: recordingGarageBikeId,
                garageOwnerIdentity: recordingGarageOwnerIdentity,
                accountOwnerIdentity: recordingAccountOwnerIdentity,
                localDataScope: recordingLocalDataScope,
                activityType: recordingActivityType,
                name: `${routeActivityPrefix(recordingActivityType)}${routeName}`,
                createdBy: (typeof getRouteNickname === 'function' && getRouteNickname()) || 'Usuario local',
                startedAt,
                ...(timeStats ? { endedAt: new Date(finishedAt).toISOString(), timeStats } : {}),
                movingTimeSec: sec,
                distanceKm: +totalDistance.toFixed(3),
                elevationGain: Math.round(elev.gain),
                hrAvg: hrs.length
                    ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length)
                    : sensorHrs.length
                        ? Math.round(sensorHrs.reduce((a, b) => a + b, 0) / sensorHrs.length)
                        : null,
                followedImportedRoute: followedRoute && followedRoute.kind === 'imported'
                    ? followedRoute.name : null,
                pois: recordingPois.slice(),
                sensorSamples: recordingSensorSamples.map(sample => ({ ...sample })),
                points: routePoints
            };
            if (!await saveRoute(route)) {
                saveDraft();
                toast('La ruta sigue en pausa. Libera espacio y vuelve a intentar guardarla; también puedes exportarla como GPX.');
                return;
            }
            routeSaved = true;
            scheduleRouteElevationCorrection(route);
            const gapNotice = timeStats && timeStats.gpsGapCount > 0
                ? ` · GPS: ${timeStats.gpsGapCount} huecos (${fmtDur(Math.round(timeStats.gpsGapDurationMs / 1000))})`
                : '';
            toast(`✅ Ruta guardada: ${route.distanceKm.toFixed(2)} km · ${fmtDur(sec)} · +${route.elevationGain} m${gapNotice}`, 7000);
        } else {
            toast('Actividad descartada.');
        }
    } finally {
        if (routeSaved) {
            const cleanupFailures = [];
            const runCleanup = async (label, action) => {
                try {
                    await action();
                } catch (error) {
                    cleanupFailures.push(label);
                    console.warn(`No se pudo completar ${label} al finalizar la ruta:`, error);
                }
            };
            isRecording = false;
            isPaused = false;
            if (typeof recordingGpsInterruption !== 'undefined') recordingGpsInterruption = null;
            if (typeof recordingPendingGpsGap !== 'undefined') recordingPendingGpsGap = null;
            if (typeof recordingGpsGapSummary !== 'undefined') {
                recordingGpsGapSummary = { count: 0, durationMs: 0, byReason: {} };
            }
            if (typeof renderRecordingGpsInterruption === 'function') renderRecordingGpsInterruption();
            recordingLiveLocationEnabled = false;
            recordingLiveLocationScope = '';
            await runCleanup('borrar el borrador', () => clearDraft({ throwOnError: true }));
            await runCleanup('desconectar los sensores Bluetooth', async () => {
                if (typeof sensorsDisconnectForIdle === 'function') await sensorsDisconnectForIdle();
            });
            await runCleanup('detener la protección de grabación', async () => {
                if (typeof safetyOnRecordingStopped === 'function') await safetyOnRecordingStopped();
            });
            await runCleanup('actualizar la protección de grabación', async () => {
                if (typeof safetyRender === 'function') safetyRender();
            });
            await runCleanup('emitir la vibración de finalización', async () => {
                if (navigator.vibrate && localStorage.getItem('mtb_pro_recording_haptics') !== '0') {
                    navigator.vibrate([70, 45, 130]);
                }
            });
            await runCleanup('actualizar el modo GPS', refreshGpsMode);
            await runCleanup('restablecer la pausa automática', resetAutoPauseState);
            await runCleanup('detener los temporizadores', stopTimers);
            await runCleanup('detener los avisos de ruta', stopRideAdvisories);
            await runCleanup('liberar el bloqueo de pantalla', releaseWake);
            if (!followedRoute) {
                await runCleanup('detener el GPS en segundo plano', stopBgWatcher);
            }
            await runCleanup('eliminar la ubicación en directo', removeMyLiveLocation);
            await runCleanup('restablecer el botón de grabación', async () => {
                setBtnState('idle');
                $('m-speed').textContent = '0.0';
            });
            if (cleanupFailures.length) {
                try {
                    toast(`La actividad se ${hasRoute ? 'guardó' : 'descartó'}, pero hubo errores al finalizar: ${cleanupFailures.join(', ')}.`, 6000);
                } catch (error) {
                    console.warn('No se pudo mostrar el aviso de errores al finalizar la ruta:', error);
                }
            }
        }
    }
}

async function saveRoute(r) {
    if (!routeNameWithoutActivity(r).trim()) {
        toast('Escribe un nombre antes de guardar la ruta.');
        return false;
    }
    try {
        await DB.put(r);
    } catch (e) {
        console.warn('Error guardando:', e);
        toast('⚠️ No se pudo guardar la ruta en el dispositivo (¿almacenamiento lleno?). Se intentará exportar como GPX.', 7000);
        try {
            const safe = String(r.name || 'ruta').replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]+/g, '_').trim() || 'ruta';
            await download(`${safe}.gpx`, routeToGpx(r), 'application/gpx+xml');
        } catch (exportError) {
            console.warn('No se pudo exportar la ruta como GPX:', exportError);
            toast('No se pudo exportar la ruta. Sigue en pausa mientras la app permanezca abierta.', 7000);
        }
        return false;
    }
    const reportSideEffectError = (description, error) => {
        console.warn(`La ruta se guardó, pero no se pudo ${description}:`, error);
        try {
            toast(`La ruta se guardó, pero no se pudo ${description}.`, 6000);
        } catch (toastError) {
            console.warn('No se pudo mostrar el aviso de error posterior al guardado:', toastError);
        }
    };
    const runSideEffect = (description, action) => {
        try {
            const result = action();
            if (result && typeof result.then === 'function') {
                Promise.resolve(result).catch(error => reportSideEffectError(description, error));
            }
        } catch (error) {
            reportSideEffectError(description, error);
        }
    };
    runSideEffect('actualizar la lista de rutas', () => {
        const identity = typeof Cloud !== 'undefined' && Cloud.loggedIn()
            ? Cloud.localAccountIdentity : '';
        if (routeBelongsToLocalAccount(r, identity)) savedRoutes.unshift(r);
    });
    runSideEffect('programar el análisis de segmentos', () => {
        if (typeof communityScheduleAutomaticSegmentEffortScan === 'function') {
            return communityScheduleAutomaticSegmentEffortScan();
        }
    });
    runSideEffect('actualizar el mantenimiento preventivo', () => {
        if (typeof garageRouteSaved === 'function' && !garageRouteSaved(r)) {
            throw new Error('No se pudo actualizar el mantenimiento preventivo.');
        }
    });
    runSideEffect('mostrar las rutas guardadas', renderSavedRoutes);
    runSideEffect('actualizar las estadísticas', refreshStats);
    runSideEffect('sincronizar con la nube', syncRoutes);
    return true;
}

function scheduleRouteElevationCorrection(route) {
    if (!route || route.kind !== 'recorded'
        || !Array.isArray(route.points) || typeof MTBElevationCorrection === 'undefined'
        || typeof DB.updateRouteElevationCorrection !== 'function') return;

    Promise.resolve().then(async () => {
        let correction;
        try {
            correction = await MTBElevationCorrection.calculatePreferredCorrection(route.points);
        } catch (error) {
            console.warn(`No se pudo calcular la corrección de elevación de «${route.name || 'ruta'}»:`, error);
            return;
        }
        const normalized = MTBElevationCorrection.normalizeCorrection(correction);
        if (!normalized) return;

        try {
            if (!await DB.updateRouteElevationCorrection(route.id, normalized)) return;
            route.elevationCorrection = normalized;
            if (route.remoteId) route.dirty = true;
        } catch (error) {
            console.warn(`No se pudo guardar la corrección MDT05 de «${route.name || 'ruta'}»:`, error);
            return;
        }

        try {
            if (typeof statsInvalidateRouteAnalysis === 'function') statsInvalidateRouteAnalysis(route);
            if (typeof renderSavedRoutes === 'function') renderSavedRoutes();
            if (typeof refreshStats === 'function') refreshStats();
            if (typeof syncRoutes === 'function') syncRoutes();
        } catch (error) {
            console.warn(`La corrección MDT05 de «${route.name || 'ruta'}» se guardó, pero no se pudo actualizar la vista o sincronización:`, error);
        }
    });
}

// --- Borrador: recuperar una ruta si la app se cierra durante la grabación ---
function draftMovingMs() {
    return Math.floor((movingMs + (segStart ? Date.now() - segStart : 0)) / 1000) * 1000;
}

function scheduleDraftSave(delay = DRAFT_SAVE_DEBOUNCE_MS) {
    if (!isRecording) return;
    draftStateVersion++;
    clearTimeout(draftSaveTimer);
    if (delay <= 0) {
        clearTimeout(draftSaveMaxWaitTimer);
        draftSaveMaxWaitTimer = null;
        saveDraft();
        return;
    }
    draftSaveTimer = setTimeout(() => {
        draftSaveTimer = null;
        saveDraft();
    }, delay);
    if (!draftSaveMaxWaitTimer) {
        draftSaveMaxWaitTimer = setTimeout(() => {
            draftSaveMaxWaitTimer = null;
            saveDraft();
        }, DRAFT_SAVE_MAX_WAIT_MS);
    }
}

async function recordingCommitNativeGpsCheckpoint(sessionId, sequence) {
    if (!Number.isSafeInteger(sequence) || sequence < 0) return false;
    if (!isRecording && sessionId === navigationNativeGpsSessionId) {
        if (sequence < navigationNativeGpsLastSequence) return false;
        try {
            localStorage.setItem(NAVIGATION_NATIVE_GPS_CHECKPOINT_KEY, JSON.stringify({
                sessionId,
                sequence
            }));
        } catch (error) {
            console.warn('No se pudo guardar el checkpoint de navegación GPS:', error);
            return false;
        }
        navigationNativeGpsLastSequence = sequence;
        return true;
    }
    if (!isRecording || sessionId !== recordingNativeGpsSessionId
        || sequence < recordingNativeGpsLastSequence) return false;

    recordingNativeGpsPendingSequence = Math.max(
        recordingNativeGpsPendingSequence === null
            ? recordingNativeGpsLastSequence : recordingNativeGpsPendingSequence,
        sequence
    );
    draftStateVersion++;
    try {
        const saved = await saveDraft();
        if (!saved) return false;
        recordingNativeGpsLastSequence = Math.max(recordingNativeGpsLastSequence, sequence);
        return true;
    } finally {
        recordingNativeGpsPendingSequence = null;
    }
}

function saveDraft() {
    if (!isRecording) return Promise.resolve(true);
    const movingMsSnapshot = draftMovingMs();
    const timeStats = typeof recordingTimeTracker !== 'undefined' && recordingTimeTracker
        ? recordingTimeTracker.snapshot() : null;
    if (!pendingDraft
        || pendingDraft.stateVersion !== draftStateVersion
        || pendingDraft.value.movingMs !== movingMsSnapshot
        || (timeStats && Math.floor((pendingDraft.value.timeStats?.at || 0) / 1000) !== Math.floor(timeStats.at / 1000))) {
        pendingDraft = {
            sessionId: draftSessionId,
            revision: ++draftRevision,
            stateVersion: draftStateVersion,
            value: {
                format: 4,
                pointCount: points.length,
                pointChunkCount: draftSavedPointChunkCount,
                poiCount: recordingPois.length,
                sensorSampleCount: recordingSensorSamples.length,
                sensorSampleChunkCount: Math.ceil(recordingSensorSamples.length / DRAFT_SENSOR_SAMPLES_CHUNK_SIZE),
                sensorSamplesRevision: recordingSensorSamplesRevision,
                startedAt,
                activityType: recordingActivityType,
                garageBikeId: recordingGarageBikeId,
                garageOwnerIdentity: recordingGarageOwnerIdentity,
                accountOwnerIdentity: recordingAccountOwnerIdentity,
                localDataScope: recordingLocalDataScope,
                autoPaused,
                movingMs: movingMsSnapshot,
                timeStats,
                gpsInterruption: typeof recordingGpsInterruption !== 'undefined'
                    ? recordingGpsInterruption : null,
                pendingGpsGap: typeof recordingPendingGpsGap !== 'undefined'
                    ? recordingPendingGpsGap : null,
                gpsGapSummary: {
                    count: typeof recordingGpsGapSummary !== 'undefined' ? recordingGpsGapSummary.count : 0,
                    durationMs: typeof recordingGpsGapSummary !== 'undefined'
                        ? recordingGpsGapSummary.durationMs : 0,
                    byReason: typeof recordingGpsGapSummary !== 'undefined'
                        ? { ...recordingGpsGapSummary.byReason } : {}
                },
                totalDistance,
                savedAt: Date.now(),
                nativeGpsSessionId: recordingNativeGpsSessionId,
                nativeGpsLastSequence: recordingNativeGpsPendingSequence === null
                    ? recordingNativeGpsLastSequence : recordingNativeGpsPendingSequence
            }
        };
    }
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
    clearTimeout(draftSaveMaxWaitTimer);
    draftSaveMaxWaitTimer = null;
    return persistPendingDraft();
}

function persistPendingDraft() {
    if (draftSavePromise) return draftSavePromise;
    const write = async () => {
        while (pendingDraft && pendingDraft.sessionId === draftSessionId
            && pendingDraft.revision > draftSavedRevision) {
            const snapshot = pendingDraft;
            try {
                const pointChunks = [];
                if (snapshot.value.pointCount > draftSavedPointCount) {
                    let offset = draftSavedPointCount;
                    let chunkIndex = draftSavedPointChunkCount;
                    while (offset < snapshot.value.pointCount) {
                        const end = Math.min(offset + DRAFT_POINTS_CHUNK_SIZE, snapshot.value.pointCount);
                        pointChunks.push({ index: chunkIndex++, points: points.slice(offset, end) });
                        offset = end;
                    }
                }
                snapshot.value.pointChunkCount = draftSavedPointChunkCount + pointChunks.length;
                const poiChunks = [];
                for (let index = draftSavedPoiCount; index < snapshot.value.poiCount; index++) {
                    poiChunks.push({ index, poi: { ...recordingPois[index] } });
                }
                const sensorSampleChunks = [];
                if (snapshot.value.sensorSamplesRevision > draftSavedSensorSamplesRevision
                    && snapshot.value.sensorSampleCount > 0) {
                    const firstChunk = Math.max(0,
                        Math.floor(Math.max(0, draftSavedSensorSampleCount - 1) / DRAFT_SENSOR_SAMPLES_CHUNK_SIZE));
                    for (let index = firstChunk; index < snapshot.value.sensorSampleChunkCount; index++) {
                        const start = index * DRAFT_SENSOR_SAMPLES_CHUNK_SIZE;
                        const end = Math.min(start + DRAFT_SENSOR_SAMPLES_CHUNK_SIZE, snapshot.value.sensorSampleCount);
                        sensorSampleChunks.push({
                            index,
                            samples: recordingSensorSamples.slice(start, end).map(sample => ({ ...sample }))
                        });
                    }
                }
                await DB.kvSaveDraft(snapshot.value, pointChunks, poiChunks, sensorSampleChunks);
            } catch (error) {
                if (snapshot.sessionId !== draftSessionId) continue;
                console.warn('No se pudo guardar el borrador de la ruta:', error);
                return false;
            }
            if (snapshot.sessionId !== draftSessionId) continue;
            draftSavedPointCount = snapshot.value.pointCount;
            draftSavedPointChunkCount = snapshot.value.pointChunkCount;
            draftSavedPoiCount = snapshot.value.poiCount;
            draftSavedSensorSampleCount = snapshot.value.sensorSampleCount;
            draftSavedSensorSamplesRevision = snapshot.value.sensorSamplesRevision;
            draftSavedRevision = snapshot.revision;
        }
        return true;
    };
    draftSavePromise = write().finally(() => { draftSavePromise = null; });
    return draftSavePromise;
}

async function clearDraft({ throwOnError = false, discardPending = false } = {}) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
    clearTimeout(draftSaveMaxWaitTimer);
    draftSaveMaxWaitTimer = null;
    if (discardPending) {
        draftSessionId++;
        pendingDraft = null;
    }
    if (draftSavePromise) {
        if (discardPending) {
            await draftSavePromise.catch(error => {
                console.warn('No se pudo completar una escritura del borrador que se va a descartar:', error);
            });
        } else {
            const saved = await draftSavePromise;
            if (saved === false) {
                const error = new Error('No se pudo guardar la última posición GPS antes de borrar el borrador.');
                if (throwOnError) throw error;
                toast('No se ha borrado el borrador porque no se pudo guardar la última posición GPS.', 7000);
                return false;
            }
        }
    }

    if (recordingNativeGpsSessionId && typeof window !== 'undefined'
        && window.MtbNativeGps && window.MtbNativeGps.isAvailable()) {
        try {
            await nativeGpsLifecyclePromise.catch(() => {});
            await window.MtbNativeGps.discardSession(recordingNativeGpsSessionId);
        } catch (error) {
            console.warn('No se pudo cerrar la sesión GPS nativa antes de borrar el borrador:', error);
            if (throwOnError) throw error;
            toast('No se ha borrado el borrador porque el servicio GPS nativo no se pudo cerrar.', 7000);
            return false;
        }
    }

    pendingDraft = null;
    try {
        await DB.kvClearDraft();
        draftSavedPointCount = 0;
        draftSavedPointChunkCount = 0;
        draftSavedPoiCount = 0;
        draftSavedRevision = 0;
        draftRevision = 0;
        draftStateVersion = 0;
        draftSavedSensorSampleCount = 0;
        recordingNativeGpsSessionId = null;
        recordingNativeGpsLastSequence = 0;
        recordingNativeGpsPendingSequence = null;
        return true;
    } catch (error) {
        console.warn('No se pudo borrar el borrador de la ruta:', error);
        if (throwOnError) throw error;
        return false;
    }
}

async function recordingClearDeletedAccountData(server, uid) {
    if (!server || !uid) throw new Error('account-delete-identity-required');
    if (typeof DB === 'undefined' || !DB || typeof DB.kvGet !== 'function'
        || typeof DB.kvClearDraft !== 'function') {
        throw new Error('local-draft-cleanup-unavailable');
    }
    if (!DB.db) {
        if (typeof DB.open !== 'function') throw new Error('local-database-unavailable');
        await DB.open();
    }
    const identity = JSON.stringify([server, uid]);
    const draft = await DB.kvGet('draft');
    const draftOwner = draft && typeof draft.accountOwnerIdentity === 'string'
        ? draft.accountOwnerIdentity : '';
    const accountDraft = Boolean(draft && draftOwner === identity && draft.localDataScope !== 'device');
    const recordingOwner = typeof recordingAccountOwnerIdentity === 'string'
        ? recordingAccountOwnerIdentity : '';
    const recordingScope = typeof recordingLocalDataScope === 'string' ? recordingLocalDataScope : '';
    const currentRecordingBelongsToAccount = recordingOwner === identity && recordingScope !== 'device';
    if (draft && !accountDraft) {
        console.warn('Se conserva un borrador local cuya identidad no coincide con la cuenta eliminada.');
        return true;
    }
    if (isRecording && !currentRecordingBelongsToAccount) {
        console.warn('Se conserva una grabación GPS que no pertenece a la cuenta eliminada.');
        return true;
    }

    await nativeGpsLifecyclePromise.catch(error => {
        console.warn('La operación GPS anterior terminó con error; se comprobará la sesión antes de limpiar:', error);
    });
    const capacitor = typeof window !== 'undefined' ? window.Capacitor : null;
    const nativePlatform = Boolean(capacitor && typeof capacitor.isNativePlatform === 'function'
        && capacitor.isNativePlatform());
    const nativeGps = typeof window !== 'undefined' ? window.MtbNativeGps : null;
    if (nativePlatform && (!nativeGps || !nativeGps.isAvailable())) {
        throw new Error('No se pudo acceder al servicio GPS nativo para descartar la sesión y su cola.');
    }
    if (nativeGps && nativeGps.isAvailable()) {
        const status = await nativeGps.getStatus();
        const sessionIds = new Set([
            accountDraft && draft.nativeGpsSessionId,
            currentRecordingBelongsToAccount && typeof recordingNativeGpsSessionId !== 'undefined'
                ? recordingNativeGpsSessionId : null
        ].filter(sessionId => typeof sessionId === 'string' && sessionId.trim()));
        if (status && (status.active || Number(status.pendingCount) > 0)
            && (!status.sessionId || !sessionIds.has(status.sessionId))) {
            throw new Error('La sesión GPS activa no pertenece de forma verificable a la cuenta eliminada.');
        }
        for (const sessionId of sessionIds) {
            const currentStatus = await nativeGps.getStatus();
            if (currentStatus && currentStatus.active && currentStatus.sessionId !== sessionId) {
                throw new Error('La sesión GPS activa no pertenece de forma verificable a la cuenta eliminada.');
            }
            await nativeGps.discardSession(sessionId);
        }
        const remainingStatus = await nativeGps.getStatus();
        if (remainingStatus && (remainingStatus.active || Number(remainingStatus.pendingCount) > 0)) {
            throw new Error('El servicio GPS nativo mantiene una sesión o cola que no se ha podido descartar de forma segura.');
        }
    }

    if (accountDraft || currentRecordingBelongsToAccount) {
        recordingNativeGpsSessionId = null;
        if (typeof clearDraft !== 'function') throw new Error('local-draft-cleanup-unavailable');
        if (await clearDraft({ throwOnError: true, discardPending: true }) === false) {
            throw new Error('No se pudo eliminar el borrador local.');
        }
    }
    if (accountDraft || currentRecordingBelongsToAccount) {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(NAVIGATION_NATIVE_GPS_CHECKPOINT_KEY);
        clearNavigationNativeGpsSession();
        if (followedRoute && typeof unfollowRoute === 'function') unfollowRoute();
        isRecording = false;
        isPaused = false;
        stopTimers();
        stopRideAdvisories();
        releaseWake();
        resetRecordingState();
        recordingGarageBikeId = 'default';
        recordingGarageOwnerIdentity = '';
        recordingAccountOwnerIdentity = '';
        recordingLocalDataScope = '';
        if (typeof setBtnState === 'function') setBtnState('idle');
        if (typeof clearGpsWatch === 'function') clearGpsWatch();
    }
    return true;
}

function buildSegments(pts) {
    const segs = [];
    let segment = null;
    pts.forEach(point => {
        if (point === null) {
            segment = null;
            return;
        }
        if (!segment || point[5] === 1) {
            segment = [];
            segs.push(segment);
        }
        segment.push([point[0], point[1]]);
    });
    return segs;
}

function restoreDraft(d) {
    resetRecordingState();
    recordingProtectedDraftPreserved = false;
    recordingNativeGpsSessionId = typeof d.nativeGpsSessionId === 'string'
        && d.nativeGpsSessionId.trim() ? d.nativeGpsSessionId.trim() : null;
    recordingNativeGpsLastSequence = Number.isSafeInteger(d.nativeGpsLastSequence)
        && d.nativeGpsLastSequence >= 0 ? d.nativeGpsLastSequence : 0;
    recordingNativeGpsPendingSequence = null;
    points = d.points;
    draftSavedPointCount = d.format === 2 || d.format === 3 || d.format === 4 ? points.length : 0;
    draftSavedPointChunkCount = d.format === 2 || d.format === 3 || d.format === 4
        ? d.pointChunkCount : 0;
    recordingPois = Array.isArray(d.pois) ? d.pois.filter(routePoiCoordinatesValid) : [];
    draftSavedPoiCount = d.format === 3 || d.format === 4 ? recordingPois.length : 0;
    startedAt = d.startedAt || new Date().toISOString();
    const restoreAt = Date.now();
    const oldStartAt = Date.parse(startedAt);
    const previousTimes = d.timeStats || {
        unknownMs: Number.isFinite(oldStartAt) ? Math.max(0, restoreAt - oldStartAt) : 0,
        at: restoreAt
    };
    recordingTimeTracker = createRecordingTimeTracker(previousTimes, restoreAt);
    recordingTimeTracker.pause(true, restoreAt);
    recordingActivityType = Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, d.activityType)
        ? d.activityType
        : activityTypeFromName(d.name) || 'mtb';
    recordingGarageBikeId = typeof d.garageBikeId === 'string' && d.garageBikeId ? d.garageBikeId.slice(0, 80) : 'default';
    recordingGarageOwnerIdentity = typeof d.garageOwnerIdentity === 'string' ? d.garageOwnerIdentity.slice(0, 1000) : '';
    recordingAccountOwnerIdentity = typeof d.accountOwnerIdentity === 'string'
        ? d.accountOwnerIdentity.slice(0, 1000) : '';
    recordingLocalDataScope = d.localDataScope === 'device' || d.localDataScope === 'account'
        ? d.localDataScope : recordingAccountOwnerIdentity ? 'account' : 'device';
    recordingSensorSamples = Array.isArray(d.sensorSamples)
        ? d.sensorSamples.filter(isValidRecordingSensorSample).map(sample => ({ ...sample }))
        : [];
    recordingSensorSamplesRevision = 0;
    draftSavedSensorSamplesRevision = 0;
    recordingGpsInterruption = d.gpsInterruption
        && typeof d.gpsInterruption.reason === 'string'
        ? { reason: d.gpsInterruption.reason, detectedAt: Number.isFinite(d.gpsInterruption.detectedAt)
            ? d.gpsInterruption.detectedAt : Date.now(),
            replayPendingFixes: d.gpsInterruption.replayPendingFixes === true }
        : null;
    recordingPendingGpsGap = d.pendingGpsGap
        && typeof d.pendingGpsGap.reason === 'string'
        ? { reason: d.pendingGpsGap.reason, notBeforeMs: Number.isFinite(d.pendingGpsGap.notBeforeMs)
            ? d.pendingGpsGap.notBeforeMs : Date.now() }
        : null;
    const savedGpsGapSummary = d.gpsGapSummary;
    recordingGpsGapSummary = {
        count: Number.isSafeInteger(savedGpsGapSummary && savedGpsGapSummary.count)
            && savedGpsGapSummary.count >= 0 ? savedGpsGapSummary.count : 0,
        durationMs: Number.isFinite(savedGpsGapSummary && savedGpsGapSummary.durationMs)
            && savedGpsGapSummary.durationMs >= 0 ? savedGpsGapSummary.durationMs : 0,
        byReason: {}
    };
    if (savedGpsGapSummary && savedGpsGapSummary.byReason
        && typeof savedGpsGapSummary.byReason === 'object') {
        Object.entries(savedGpsGapSummary.byReason).forEach(([reason, count]) => {
            if (typeof reason === 'string' && Number.isSafeInteger(count) && count > 0) {
                recordingGpsGapSummary.byReason[reason] = count;
            }
        });
    }
    draftSavedSensorSampleCount = d.format === 3 || d.format === 4 ? recordingSensorSamples.length : 0;
    showRoutePoisOnMap([...(followedRoute ? followedRoute.pois : []), ...recordingPois]);
    movingMs = d.movingMs || 0;
    totalDistance = d.totalDistance || 0;
    points.forEach((p, index) => {
        if (!Array.isArray(p)) {
            elev.reset();
            return;
        }
        if (index > 0 && p[5] === 1) elev.reset();
        elev.add(p[2]);
    });
    isRecording = true;
    isPaused = true;
    autoPaused = d.autoPaused === true;
    resumeBreak = true;
    resetCadenceDisplay();
    setBtnState('paused');
    startTimers();
    pauseTimers();
    $('m-dist').textContent = totalDistance.toFixed(2);
    $('m-elevation').textContent = Math.round(elev.gain);
    $('m-moving').textContent = fmtClock(recordedMovingSec());
    $('m-time').textContent = fmtClock(totalSec());
    if (map) {
        renderRecordingSegments(buildSegments(points));
        const b = L.latLngBounds([]);
        routePolylines.forEach(polyline => b.extend(polyline.getBounds()));
        if (b.isValid()) map.fitBounds(b, { padding: [30, 30] });
        following = false;
        updateCenterBtn();
    }
    toast('Ruta recuperada y en pausa. Pulsa REANUDAR para continuar.', 6000);
}

function isLegacyIndoorDraft(d) {
    if (!d || d.indoor !== true) return false;
    const points = Array.isArray(d.points) ? d.points : [];
    return !points.some(point => Array.isArray(point)
        && Number.isFinite(point[0]) && Number.isFinite(point[1])
        && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180);
}

function isDraftRecoverable(d) {
    const hasValidDistance = d && (d.totalDistance === undefined || d.totalDistance === null
        || (Number.isFinite(d.totalDistance) && d.totalDistance >= 0));
    const isGpsPoint = point => Array.isArray(point)
        && Number.isFinite(point[0]) && Number.isFinite(point[1]);
    const hasValidSensorSamples = d && (d.sensorSamples === undefined
        || (Array.isArray(d.sensorSamples) && d.sensorSamples.every(isValidRecordingSensorSample)));
    const hasNativeGpsSession = d
        && typeof d.nativeGpsSessionId === 'string' && d.nativeGpsSessionId.trim().length > 0
        && (d.nativeGpsLastSequence === undefined
            || (Number.isSafeInteger(d.nativeGpsLastSequence) && d.nativeGpsLastSequence >= 0));
    return !!(hasValidDistance && Array.isArray(d.points)
        && hasValidSensorSamples
        && (d.points.some(isGpsPoint) || hasNativeGpsSession)
        && d.points.every(point => point === null || isGpsPoint(point)));
}

function isValidRecordingSensorSample(sample) {
    if (!sample || typeof sample !== 'object'
        || !Number.isFinite(sample.elapsedSec) || sample.elapsedSec < 0) return false;
    if (sample.timestampMs !== undefined
        && (!Number.isSafeInteger(sample.timestampMs) || sample.timestampMs < 0)) return false;
    return [
        ['heartRateBpm', 1, 250],
        ['cadenceRpm', 1, 250],
        ['speedKmh', 0, 100],
        ['powerWatts', 0, 2500]
    ].every(([key, min, max]) =>
        sample[key] === null || sample[key] === undefined
        || (Number.isFinite(sample[key]) && sample[key] >= min && sample[key] <= max)
    );
}

function recordingDraftRestoreKey(d) {
    return JSON.stringify([
        d && d.savedAt,
        d && d.nativeGpsSessionId,
        d && d.accountOwnerIdentity,
        d && d.localDataScope,
        d && d.format,
        d && d.pointCount,
        d && d.pointChunkCount,
        d && d.startedAt,
        d && d.totalDistance
    ]);
}

async function recordingDraftRestoreStillCurrent(identity, generation, draftKey) {
    const sessionStillCurrent = () => {
        if (typeof Cloud !== 'undefined' && Cloud.accountDeletionInProgress) return false;
        if (typeof Cloud !== 'undefined' && Number.isSafeInteger(Cloud.authGeneration)
            && Cloud.authGeneration !== generation) return false;
        const currentIdentity = typeof Cloud !== 'undefined' && Cloud.loggedIn()
            ? Cloud.localAccountIdentity : '';
        return currentIdentity === identity;
    };
    if (!sessionStillCurrent()) return false;
    try {
        const current = await DB.kvGet('draft');
        if (!sessionStillCurrent()) return false;
        if (!draftKey) return !current;
        return Boolean(current && recordingDraftRestoreKey(current) === draftKey);
    } catch (error) {
        console.warn('No se pudo comprobar el borrador antes de recuperarlo:', error);
        return false;
    }
}

async function hydrateDraft(d) {
    if (!d || (d.format !== 2 && d.format !== 3 && d.format !== 4)) return d;
    if (!Number.isSafeInteger(d.pointCount) || d.pointCount < 0
        || !Number.isSafeInteger(d.pointChunkCount) || d.pointChunkCount < 0) return null;
    if (d.format !== 4
        && d.pointChunkCount !== Math.ceil(d.pointCount / DRAFT_POINTS_CHUNK_SIZE)) return null;
    if (d.format === 4 && (d.pointChunkCount > d.pointCount
        || (d.pointCount === 0 && d.pointChunkCount !== 0))) return null;

    const pointChunks = await DB.kvGetDraftPointChunks();
    if (pointChunks.length !== d.pointChunkCount) return null;
    const points = [];
    let restoredPointCount = 0;
    for (let index = 0; index < pointChunks.length; index++) {
        const chunk = pointChunks[index];
        if (chunk.index !== index || !Array.isArray(chunk.points)) return null;
        const expectedLength = d.format === 4
            ? chunk.points.length
            : Math.min(DRAFT_POINTS_CHUNK_SIZE, d.pointCount - index * DRAFT_POINTS_CHUNK_SIZE);
        if (chunk.points.length !== expectedLength
            || (d.format === 4 && (expectedLength < 1 || expectedLength > DRAFT_POINTS_CHUNK_SIZE))) return null;
        restoredPointCount += chunk.points.length;
        chunk.points.forEach(point => points.push(point));
    }
    if (restoredPointCount !== d.pointCount) return null;
    if (d.format === 2) return { ...d, points };

    if (!Number.isSafeInteger(d.poiCount) || d.poiCount < 0
        || !Number.isSafeInteger(d.sensorSampleCount) || d.sensorSampleCount < 0
        || !Number.isSafeInteger(d.sensorSampleChunkCount)
        || d.sensorSampleChunkCount !== Math.ceil(d.sensorSampleCount / DRAFT_SENSOR_SAMPLES_CHUNK_SIZE)) return null;
    const [poiChunks, sensorSampleChunks] = await Promise.all([
        DB.kvGetDraftPoiChunks(),
        DB.kvGetDraftSensorSampleChunks()
    ]);
    if (poiChunks.length !== d.poiCount || sensorSampleChunks.length !== d.sensorSampleChunkCount) return null;

    const pois = [];
    for (let index = 0; index < poiChunks.length; index++) {
        const chunk = poiChunks[index];
        if (chunk.index !== index || !chunk.poi || typeof chunk.poi !== 'object') return null;
        pois.push(chunk.poi);
    }

    const sensorSamples = [];
    for (let index = 0; index < sensorSampleChunks.length; index++) {
        const chunk = sensorSampleChunks[index];
        const expectedLength = Math.min(
            DRAFT_SENSOR_SAMPLES_CHUNK_SIZE,
            d.sensorSampleCount - index * DRAFT_SENSOR_SAMPLES_CHUNK_SIZE
        );
        if (chunk.index !== index || !Array.isArray(chunk.samples)
            || chunk.samples.length !== expectedLength) return null;
        chunk.samples.forEach(sample => sensorSamples.push(sample));
    }
    return { ...d, points, pois, sensorSamples };
}

async function recoverOrphanedNativeGpsRecording() {
    const nativeGps = typeof window !== 'undefined' ? window.MtbNativeGps : null;
    if (!nativeGps || !nativeGps.isAvailable()) return false;

    let status = await nativeGps.getStatus();
    const sessionId = status && typeof status.sessionId === 'string'
        ? status.sessionId.trim() : '';
    const pendingCount = Number(status && status.pendingCount);
    // Las sesiones de seguimiento pertenecen a la navegación, no a una nueva grabación.
    if (!sessionId || !status || status.mode !== 'recording'
        || !Number.isSafeInteger(pendingCount) || pendingCount <= 0) return false;

    if (status.active && !status.paused) {
        await nativeGps.pauseSession(sessionId);
        status = await nativeGps.getStatus();
        if (!status || status.sessionId !== sessionId || status.mode !== 'recording'
            || (status.active && !status.paused)) {
            toast('No se pudo pausar la sesión GPS huérfana. Las posiciones se conservan en Android.', 7000);
            return true;
        }
    }

    const choice = await modal({
        title: 'Posiciones GPS recuperables',
        message: `Hay ${pendingCount} posiciones GPS guardadas en Android, pero falta el borrador de la actividad. Puedes recuperarlas como un nuevo borrador; no se podrán restaurar sus sensores ni datos anteriores.`,
        ok: 'Recuperar posiciones',
        cancel: 'Conservar para después',
        extra: 'Descartar posiciones'
    });

    if (choice === 'extra') {
        await nativeGps.discardSession(sessionId);
        toast('Las posiciones GPS pendientes se han descartado.', 5000);
        return true;
    }
    if (!choice) {
        toast('La cola GPS se conserva en Android y la sesión queda pausada. Puedes recuperarla más adelante.', 7000);
        return true;
    }

    const latestStatus = await nativeGps.getStatus();
    if (!latestStatus || latestStatus.sessionId !== sessionId
        || latestStatus.mode !== 'recording'
        || (latestStatus.active && !latestStatus.paused)) {
        toast('La sesión GPS ha cambiado y no se ha recuperado. Las posiciones se conservan en Android.', 7000);
        return true;
    }

    const recoveryDraft = {
        format: 4,
        pointCount: 0,
        pointChunkCount: 0,
        points: [],
        poiCount: 0,
        pois: [],
        sensorSampleCount: 0,
        sensorSampleChunkCount: 0,
        sensorSamples: [],
        startedAt: new Date().toISOString(),
        activityType: 'mtb',
        autoPaused: false,
        timeStats: {
            movingMs: 0,
            stoppedMs: 0,
            unknownMs: 0,
            pausedMs: 0,
            timeReconstructionReady: true,
            at: Date.now()
        },
        movingMs: 0,
        totalDistance: 0,
        savedAt: Date.now(),
        nativeGpsSessionId: sessionId,
        nativeGpsLastSequence: 0
    };
    restoreDraft(recoveryDraft);
    if (!await saveDraft()) {
        toast('No se pudo guardar el borrador de recuperación. Las posiciones siguen guardadas en Android.', 7000);
        return true;
    }

    try {
        await nativeGps.flush({
            sessionId,
            recordWhilePaused: true,
            async onFirstPosition(timestamp) {
                if (!Number.isFinite(timestamp)) return;
                startedAt = new Date(timestamp).toISOString();
                draftStateVersion++;
                if (!await saveDraft()) {
                    throw new Error('No se pudo guardar la fecha de inicio recuperada.');
                }
            }
        });
        toast('Posiciones GPS recuperadas en un borrador nuevo y en pausa.', 7000);
    } catch (error) {
        console.warn('La cola GPS se conserva para continuar la recuperación:', error);
        toast('Borrador de recuperación creado. Algunas posiciones siguen pendientes en Android.', 7000);
    }
    return true;
}

async function maybeRestoreDraftForCurrentAccount() {
    let d;
    let nativeGpsRecoveryMode = null;
    let restoreIdentity = '';
    let restoreGeneration = null;
    let restoreDraftKey = '';
    try {
        d = await DB.kvGet('draft');
        if (!d) {
            try {
                await recoverOrphanedNativeGpsRecording();
            } catch (error) {
                console.warn('No se pudo recuperar la cola GPS nativa sin borrador:', error);
                toast('No se pudo recuperar la cola GPS. Las posiciones siguen conservadas en Android.', 7000);
            }
            return;
        }
        const draftOwnerIdentity = typeof d.accountOwnerIdentity === 'string'
            ? d.accountOwnerIdentity : '';
        const currentIdentity = typeof Cloud !== 'undefined' && Cloud.loggedIn()
            ? Cloud.localAccountIdentity : '';
        restoreIdentity = currentIdentity;
        restoreGeneration = typeof Cloud !== 'undefined'
            && Number.isSafeInteger(Cloud.authGeneration) ? Cloud.authGeneration : 0;
        const scope = d.localDataScope === 'device' || d.localDataScope === 'account'
            ? d.localDataScope : '';
        if ((draftOwnerIdentity && draftOwnerIdentity !== currentIdentity)
            || (!draftOwnerIdentity && scope === 'account')
            || (!draftOwnerIdentity && !scope && currentIdentity)) {
            recordingProtectedDraftPreserved = true;
            return;
        }
        recordingProtectedDraftPreserved = false;
        recordingNativeGpsSessionId = typeof d.nativeGpsSessionId === 'string'
            && d.nativeGpsSessionId.trim() ? d.nativeGpsSessionId.trim() : null;
        recordingNativeGpsLastSequence = Number.isSafeInteger(d.nativeGpsLastSequence)
            && d.nativeGpsLastSequence >= 0 ? d.nativeGpsLastSequence : 0;
        recordingNativeGpsPendingSequence = null;
        if (recordingNativeGpsSessionId && typeof window !== 'undefined'
            && window.MtbNativeGps && window.MtbNativeGps.isAvailable()) {
            const nativeStatus = await window.MtbNativeGps.getStatus();
            if (nativeStatus && nativeStatus.sessionId === recordingNativeGpsSessionId) {
                nativeGpsRecoveryMode = nativeStatus.mode;
            }
            await window.MtbNativeGps.pauseSession(recordingNativeGpsSessionId);
        }
        restoreDraftKey = recordingDraftRestoreKey(d);
        d = await hydrateDraft(d);
    } catch (error) {
        console.warn('No se pudo leer el borrador de la ruta:', error);
        return;
    }
    if (!d) {
        if (await recordingDraftRestoreStillCurrent(restoreIdentity, restoreGeneration, restoreDraftKey)) {
            await clearDraft();
        }
        return;
    }
    if (isLegacyIndoorDraft(d)) {
        recordingLegacyIndoorDraftPreserved = true;
        const discard = await modal({
            title: 'Borrador antiguo',
            message: 'Este borrador contiene datos de sensores, pero no un trazado GPS y no se podrá reanudar desde la app. Si lo conservas, la app pedirá confirmación antes de iniciar otra grabación.',
            ok: 'Eliminar borrador',
            cancel: 'Conservar'
        });
        if (discard && await recordingDraftRestoreStillCurrent(
            restoreIdentity, restoreGeneration, restoreDraftKey
        ) && await clearDraft() !== false) {
            recordingLegacyIndoorDraftPreserved = false;
        }
        return;
    }
    if (!isDraftRecoverable(d)) {
        const hasUnsupportedActivity = typeof d.activityType === 'string'
            && !(typeof ACTIVITY_TYPES !== 'undefined'
                && Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, d.activityType));
        if (hasUnsupportedActivity) {
            const discard = await modal({
                title: 'Borrador no compatible',
                message: 'Este borrador pertenece a una actividad que ya no está disponible y no contiene un trazado GPS recuperable. ¿Eliminarlo?',
                ok: 'Eliminar borrador',
                cancel: 'Conservar'
            });
            if (discard && await recordingDraftRestoreStillCurrent(
                restoreIdentity, restoreGeneration, restoreDraftKey
            )) await clearDraft();
            return;
        }
        if (await recordingDraftRestoreStillCurrent(
            restoreIdentity, restoreGeneration, restoreDraftKey
        )) await clearDraft();
        return;
    }
    const saved = d.savedAt ? ` · guardada ${new Date(d.savedAt).toLocaleString('es-ES')}` : '';
    const ok = await modal({
        message: `Hay una grabación interrumpida (${(d.totalDistance || 0).toFixed(2)} km${saved}). ¿Quieres recuperarla?`,
        ok: 'Recuperar', cancel: 'Descartar'
    });
    if (ok) {
        if (!await recordingDraftRestoreStillCurrent(
            restoreIdentity, restoreGeneration, restoreDraftKey
        )) return;
        restoreDraft(d);
        if (nativeGpsRecordingSessionAvailable()) {
            try {
                await window.MtbNativeGps.flush({
                    sessionId: recordingNativeGpsSessionId,
                    recordWhilePaused: nativeGpsRecoveryMode !== 'following' && d.autoPaused !== true
                });
                if (!await saveDraft()) throw new Error('No se pudo guardar la cola GPS recuperada.');
            } catch (error) {
                console.warn('La ruta se recuperó, pero quedan posiciones GPS pendientes:', error);
                toast('Ruta recuperada en pausa. Hay posiciones GPS pendientes que se volverán a procesar al reanudar.', 7000);
            }
        }
        return;
    }
    if (await recordingDraftRestoreStillCurrent(
        restoreIdentity, restoreGeneration, restoreDraftKey
    )) await clearDraft();
}

let draftRestoreOperation = null;

function maybeRestoreDraft() {
    if (typeof isRecording !== 'undefined' && isRecording) return Promise.resolve(false);
    if (typeof Cloud !== 'undefined' && Cloud.accountDeletionInProgress) return Promise.resolve(false);
    if (draftRestoreOperation) return draftRestoreOperation;
    draftRestoreOperation = maybeRestoreDraftForCurrentAccount().finally(() => {
        draftRestoreOperation = null;
    });
    return draftRestoreOperation;
}

if (typeof document !== 'undefined') {
    document.addEventListener('senda:account-session-ready', () => {
        if (isRecording) return;
        void maybeRestoreDraft().catch(error => {
            console.error('No se pudo comprobar el borrador después de iniciar sesión:', error);
        });
    });
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState === 'hidden') {
            clearInterval(timerInterval);
            timerInterval = null;
            if (isRecording) await saveDraft();
        } else if (isRecording) {
            startTimerDisplay();
            if (!isPaused) acquireWake(); // el wake lock se pierde al ocultar la página
        }
    });
}

if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', async () => { if (isRecording) await saveDraft(); });
}

// ============================================================
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        buildSegments,
        autoPauseMovementThreshold,
        autoResumeMovementThreshold,
        isDraftRecoverable,
        createRecordingTimeTracker,
        reconstructOutdoorRecordingTimeStats,
    };
}
