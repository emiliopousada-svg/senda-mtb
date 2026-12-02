'use strict';

//  CONTROL DE GRABACIÓN
// ============================================================
let wakeLock = null;
let recordingPois = [];
let recordingSensorSamples = [];
let routePhotoCapturePosition = null;
let routePhotoProcessing = null;
const DRAFT_SAVE_DEBOUNCE_MS = 1500;
const DRAFT_SAVE_MAX_WAIT_MS = 5000;
const DRAFT_POINTS_CHUNK_SIZE = 500;
let draftSaveTimer = null;
let draftSaveMaxWaitTimer = null;
let draftSavePromise = null;
let pendingDraft = null;
let draftStateVersion = 0;
let draftRevision = 0;
let draftSavedRevision = 0;
let draftSavedPointCount = 0;
let draftSessionId = 0;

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
let bgWatcherId = null, bgToken = 0, bgDeniedShown = false, bgStarting = false;
let bgStartPromise = null;
const bgStartPromises = new Set(), bgWatcherRemovals = new Set(), bgWatcherCleanupIds = new Set();
let appExitInProgress = false;
let bgFailureNotificationToken = null;
let bgRecoveryTimer = null;
let bgRecoveryAttempts = 0;
const BG_RECOVERY_DELAYS_MS = [2000, 5000, 15000];

function bgPlugin() {
    const cap = window.Capacitor;
    if (!(cap && cap.isNativePlatform && cap.isNativePlatform())) return null;
    return (cap.Plugins && cap.Plugins.BackgroundGeolocation) || null;
}

function removeBgWatcher(bg, id) {
    const removal = Promise.resolve().then(() => bg.removeWatcher({ id }));
    bgWatcherRemovals.add(removal);
    removal.then(
        () => {
            bgWatcherRemovals.delete(removal);
            bgWatcherCleanupIds.delete(id);
        },
        () => {
            bgWatcherRemovals.delete(removal);
            bgWatcherCleanupIds.add(id);
        }
    );
    return removal;
}

async function ensureNotifPermission() { // Android 13+: para mostrar el aviso "Grabando tu ruta"
    try {
        const cap = window.Capacitor;
        const ln = cap && cap.Plugins && cap.Plugins.LocalNotifications;
        if (!ln) return;
        const st = await ln.checkPermissions();
        if (st.display !== 'granted') await ln.requestPermissions();
    } catch (e) { console.warn('Permiso de notificaciones:', e); }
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

async function onBgDenied(bg) {
    if (bgDeniedShown) return;
    bgDeniedShown = true;
    const ok = await modal({
        message: isRecording
            ? 'Para grabar con la pantalla bloqueada la app necesita el permiso de ubicación. ¿Abrir los ajustes?'
            : 'Para seguir una ruta con la pantalla bloqueada la app necesita el permiso de ubicación. ¿Abrir los ajustes?',
        ok: 'Abrir ajustes', cancel: 'Ahora no'
    });
    if (ok) bg.openSettings();
    bgDeniedShown = false;
}

function clearBgWatcherRecovery() {
    if (bgRecoveryTimer !== null) clearTimeout(bgRecoveryTimer);
    bgRecoveryTimer = null;
    bgRecoveryAttempts = 0;
}

function scheduleBgWatcherRecovery() {
    if (appExitInProgress || !isRecording || isPaused || recordingIndoor || !bgPlugin()
        || bgActive || bgStarting || bgRecoveryTimer !== null) return;
    if (bgRecoveryAttempts >= BG_RECOVERY_DELAYS_MS.length) {
        if (document.visibilityState === 'hidden') notifyBgTrackingInterrupted();
        else {
            startGps();
            toast('No se pudo recuperar el GPS en segundo plano. Mantén la app abierta para continuar grabando.', 7000);
        }
        return;
    }

    const delay = BG_RECOVERY_DELAYS_MS[bgRecoveryAttempts++];
    bgRecoveryTimer = setTimeout(async () => {
        bgRecoveryTimer = null;
        if (appExitInProgress || !isRecording || isPaused || recordingIndoor || bgActive) {
            clearBgWatcherRecovery();
            return;
        }
        try {
            if (await startBgWatcher()) return;
        } catch (error) {
            console.warn('No se pudo recuperar el GPS en segundo plano:', error);
        }
        scheduleBgWatcherRecovery();
    }, delay);
}

function handleBgWatcherError(my, bg, error) {
    if (my !== bgToken) return;
    console.warn('GPS en segundo plano:', error);
    const id = bgWatcherId;
    bgToken++;
    bgStarting = false;
    bgActive = false;
    bgWatcherId = null;
    if (id != null) {
        removeBgWatcher(bg, id).catch(removeError => {
            console.warn('No se pudo detener el watcher GPS en segundo plano:', removeError);
        });
    }
    const recordingNeedsGps = isRecording && !isPaused && !recordingIndoor;
    if (error && error.code === 'NOT_AUTHORIZED') {
        if (document.visibilityState === 'visible') onBgDenied(bg);
        else notifyBgTrackingInterrupted();
    } else if (recordingNeedsGps) {
        if (document.visibilityState === 'visible') {
            startGps();
            toast('Se interrumpió el GPS en segundo plano; intentando recuperarlo.', 5000);
        } else notifyBgTrackingInterrupted();
        scheduleBgWatcherRecovery();
    } else if (id != null) {
        toast('No se pudo mantener el GPS en segundo plano. Mantén la app abierta para seguir la ruta.', 7000);
    }
}

function notifyBgTrackingInterrupted() {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden' || !isRecording || isPaused
        || typeof window === 'undefined') return;
    const notificationToken = bgToken;
    if (bgFailureNotificationToken === notificationToken) return;
    bgFailureNotificationToken = notificationToken;
    const cap = window.Capacitor;
    const notifications = cap && cap.Plugins && cap.Plugins.LocalNotifications;
    if (!notifications) {
        bgFailureNotificationToken = null;
        return;
    }
    Promise.resolve()
        .then(() => notifications.checkPermissions())
        .then(permission => {
            if (notificationToken !== bgToken || !isRecording || isPaused
                || typeof document === 'undefined' || document.visibilityState !== 'hidden') {
                if (bgFailureNotificationToken === notificationToken) bgFailureNotificationToken = null;
                return null;
            }
            if (permission.display !== 'granted') {
                if (bgFailureNotificationToken === notificationToken) bgFailureNotificationToken = null;
                return null;
            }
            return notifications.schedule({
                notifications: [{
                    id: 2147483000,
                    title: 'senda-mtb · GPS interrumpido',
                    body: 'El GPS en segundo plano ha fallado. Abre la app y comprueba el seguimiento de la ruta.',
                    schedule: { at: new Date(Date.now() + 1000) }
                }]
            });
        })
        .catch(error => {
            if (bgFailureNotificationToken === notificationToken) bgFailureNotificationToken = null;
            console.warn('No se pudo avisar de la interrupción del GPS:', error);
        });
}

async function startBgWatcher() {
    if (appExitInProgress) return false;
    const bg = bgPlugin();
    if (!bg) return false;
    if (bgActive) return true;
    if (bgStarting) return bgStartPromise || true;
    if (bgWatcherId !== null && !bgWatcherCleanupIds.has(bgWatcherId)) {
        bgActive = true;
        bgStarting = false;
        clearGpsWatch();
        return true;
    }
    const my = ++bgToken;
    bgStarting = true;
    const starting = (async () => {
        try {
            if (bgWatcherRemovals.size) {
                const pendingRemovals = Array.from(bgWatcherRemovals);
                const removalResults = await Promise.all(pendingRemovals.map(removal =>
                    removal.then(() => null, error => error)
                ));
                const removalError = removalResults.find(Boolean);
                if (removalError) throw removalError;
            }
            if (my !== bgToken) return false;
            const staleIds = new Set(bgWatcherCleanupIds);
            if (bgWatcherId !== null) {
                staleIds.add(bgWatcherId);
                bgWatcherId = null;
            }
            for (const staleId of staleIds) {
                await removeBgWatcher(bg, staleId);
                if (my !== bgToken) return false;
            }
            await ensureNotifPermission();
            if (my !== bgToken) return false;
            const id = await bg.addWatcher({
                backgroundTitle: 'senda-mtb',
                backgroundMessage: isRecording ? 'Grabando tu ruta…' : 'Siguiendo tu ruta…',
                requestPermissions: true,
                stale: false,
                // While recording, receive fixes frequently enough to detect and mark GPS gaps.
                distanceFilter: isRecording ? 0 : 6
            }, (loc, err) => {
                if (my !== bgToken) return;
                if (err) {
                    handleBgWatcherError(my, bg, err);
                    return;
                }
                if (!loc) return;
                const position = {
                    coords: {
                        latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy,
                        altitude: loc.altitude, altitudeAccuracy: loc.altitudeAccuracy,
                        speed: loc.speed, heading: loc.heading ?? loc.bearing
                    },
                    timestamp: loc.time
                };
                onPos(position);
            });
            if (my !== bgToken) {
                await removeBgWatcher(bg, id);
                return false;
            }
            if (typeof id !== 'string' || !id) throw new Error('El plugin no devolvió el ID del watcher.');
            bgWatcherId = id;
            bgActive = true;
            bgStarting = false;
            bgFailureNotificationToken = null;
            clearBgWatcherRecovery();
            clearGpsWatch();
            return true;
        } catch (error) {
            console.warn('No se pudo iniciar el GPS en segundo plano:', error);
            if (my === bgToken) {
                bgToken++;
                bgStarting = false;
                bgActive = false;
                return false;
            }
            throw error;
        }
    })();
    bgStartPromise = starting;
    bgStartPromises.add(starting);
    const clearStarting = () => {
        bgStartPromises.delete(starting);
        if (bgStartPromise === starting) bgStartPromise = null;
    };
    starting.then(clearStarting, clearStarting);
    try { return await starting; }
    finally { clearStarting(); }
}

async function stopBgWatcher({ resumeForegroundGps = true, throwOnError = false } = {}) {
    clearBgWatcherRecovery();
    const bg = bgPlugin();
    const pendingStarts = Array.from(bgStartPromises);
    if (bgWatcherId !== null) bgWatcherCleanupIds.add(bgWatcherId);
    bgWatcherId = null;
    bgToken++;
    bgActive = false;
    bgStarting = false;
    const errors = [];
    for (const pendingStart of pendingStarts) {
        try { await pendingStart; }
        catch (error) { errors.push(error); }
    }
    while (bgWatcherRemovals.size) {
        const removals = Array.from(bgWatcherRemovals);
        const results = await Promise.all(removals.map(removal =>
            removal.then(() => null, error => error)
        ));
        results.forEach(error => { if (error) errors.push(error); });
    }
    for (const id of Array.from(bgWatcherCleanupIds)) {
        if (!bg) {
            errors.push(new Error('El GPS en segundo plano no está disponible para detenerse.'));
            continue;
        }
        try { await removeBgWatcher(bg, id); }
        catch (error) { errors.push(error); }
    }
    while (bgWatcherRemovals.size) {
        const removals = Array.from(bgWatcherRemovals);
        const results = await Promise.all(removals.map(removal =>
            removal.then(() => null, error => error)
        ));
        results.forEach(error => { if (error) errors.push(error); });
    }
    if (bgWatcherCleanupIds.size) {
        bgWatcherId = Array.from(bgWatcherCleanupIds)[0];
    }
    if (resumeForegroundGps && document.visibilityState === 'visible') startGps();
    errors.forEach(error => console.warn('No se pudo detener el watcher GPS en segundo plano:', error));
    if (throwOnError && errors.length) throw errors[0];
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
    try {
        if (typeof stopGpsForAppExit === 'function') stopGpsForAppExit();
        if (isRecording) {
            if (!isPaused) appendRecordingBreak();
            if (!isPaused && segStart !== null) {
                movingMs += Math.max(0, Date.now() - segStart);
                segStart = null;
            }
            isPaused = true;
            autoPaused = false;
            resetCadenceDisplay();
            resetAutoPauseState();
            stopTimers();
            stopRideAdvisories();
            setBtnState('paused');
            $('m-speed').textContent = '0.0';
            try { await releaseWake(); }
            catch (error) { console.warn('No se pudo liberar el bloqueo de pantalla al salir:', error); }
            let liveLocationRemovalFailed = false;
            if (typeof removeMyLiveLocation === 'function') {
                try {
                    liveLocationRemovalFailed = await removeMyLiveLocation({ waitForPendingPush: true }) === false;
                } catch (error) {
                    console.warn('No se pudo retirar la ubicación en directo antes de salir:', error);
                    liveLocationRemovalFailed = true;
                }
            }
            if (!await saveDraft()) throw new Error('No se pudo guardar el borrador de la ruta.');
            if (liveLocationRemovalFailed) {
                throw new Error('No se pudo retirar la ubicación en directo del grupo.');
            }
        }
        await stopBgWatcher({ resumeForegroundGps: false, throwOnError: true });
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
    try { ok = await startBgWatcher(); }
    catch (error) { console.warn('No se pudo completar el inicio del GPS en segundo plano:', error); }
    if (ok) {
        if (showToast) {
            toast(bgActive
                ? 'Grabando en segundo plano: puedes bloquear la pantalla.'
                : 'Activando GPS en segundo plano. Mantén la app abierta hasta recibir una posición precisa.', 5000);
        }
        return true;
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
        if (!started && useGps) {
            scheduleBgWatcherRecovery();
            notifyBgTrackingInterrupted();
        }
    }).catch(error => {
        console.error(`No se pudo ${operation} el seguimiento GPS:`, error);
        toast(`No se pudo ${operation} el seguimiento GPS. Mantén la app abierta y comprueba el GPS.`, 7000);
        if (useGps) scheduleBgWatcherRecovery();
        notifyBgTrackingInterrupted();
    });
}

function elapsedSec() {
    return Math.floor((movingMs + (segStart ? Date.now() - segStart : 0)) / 1000);
}

function recordingCaptureSensorSample(at = Date.now()) {
    if (!recordingIndoor || !isRecording || isPaused
        || !Number.isFinite(at) || typeof sensorStates === 'undefined') return;
    const freshValue = (value, receivedAt, min, max) =>
        Number.isFinite(value) && Number.isFinite(receivedAt)
            && at >= receivedAt && at - receivedAt <= 5000
            && value >= min && value <= max
            ? value
            : null;
    const sample = {
        elapsedSec: Math.floor(elapsedSec() / 5) * 5,
        heartRateBpm: freshValue(currentHr, sensorStates.hr.lastReadingAt, 1, 250),
        cadenceRpm: freshValue(currentCadence, sensorStates.cadence.lastCadenceAt, 1, 250),
        speedKmh: freshValue(currentBleSpeed, currentBleSpeedAt, 0, 100),
        powerWatts: freshValue(currentPower, sensorStates.power.lastReadingAt, 0, 2500)
    };
    if (!Object.keys(sample).some(key => key !== 'elapsedSec' && sample[key] !== null)) return;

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
    draftStateVersion++;
}

function totalSec() {
    const start = Date.parse(startedAt);
    return Number.isFinite(start) ? Math.max(0, Math.floor((Date.now() - start) / 1000)) : 0;
}
function updateTimerDisplay() {
    $('m-moving').textContent = fmtClock(elapsedSec());
    $('m-time').textContent = fmtClock(totalSec());
    const movingHours = elapsedSec() / 3600;
    $('m-avg-speed').textContent = movingHours > 0 ? (totalDistance / movingHours).toFixed(1) : '0.0';
}

function recordingAddWheelRevolutions(revolutions, circumferenceMm) {
    if (!recordingIndoor || !isRecording || isPaused
        || !Number.isFinite(revolutions) || revolutions <= 0
        || !Number.isFinite(circumferenceMm) || circumferenceMm < 500 || circumferenceMm > 3000) return;
    totalDistance += revolutions * circumferenceMm / 1000000;
    $('m-dist').textContent = totalDistance.toFixed(2);
    updateTimerDisplay();
    scheduleDraftSave();
}

function recordingRegisterIndoorWheelMovement(at = Date.now()) {
    if (!recordingIndoor || !isRecording) return false;
    if (isPaused) {
        if (!autoPaused) return false;
        resumeRecording(true);
    }
    if (isPaused) return false;
    autoPauseLastMovementAt = at;
    return true;
}

function startTimers() {
    clearInterval(timerInterval);
    clearInterval(draftInterval);
    updateTimerDisplay();
    timerInterval = setInterval(updateTimerDisplay, 1000);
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
    $('btn-route-photo').hidden = s === 'idle' || recordingIndoor;
}

function autoPauseMovementThreshold(accuracy) {
    return Math.max(12, Math.min(30, accuracy * 1.5));
}

function autoResumeMovementThreshold(accuracy) {
    return Math.max(20, Math.min(35, accuracy * 1.5));
}

function updateAutoPauseMovement(position, accuracy) {
    const now = Date.now();
    if (!autoPauseAnchor) {
        autoPauseAnchor = position;
        autoPauseLastMovementAt = now;
    } else if (dist(autoPauseAnchor, position) >= autoPauseMovementThreshold(accuracy)) {
        autoPauseAnchor = position;
        autoPauseLastMovementAt = now;
    }
    autoPauseLastPosition = position;
}

function updateAutoPauseResume(position, accuracy) {
    const now = Date.now();
    const fromPauseAnchor = autoPauseAnchor ? dist(autoPauseAnchor, position) : 0;
    if (!autoPauseResumeCandidate) {
        if (fromPauseAnchor >= autoResumeMovementThreshold(accuracy)) {
            autoPauseResumeCandidate = { distance: fromPauseAnchor, startedAt: now };
        }
        return;
    }

    const confirmedTravel = Math.max(6, Math.min(10, accuracy * 0.4));
    const confirmed = now - autoPauseResumeCandidate.startedAt >= AUTO_RESUME_CONFIRM_MS &&
        fromPauseAnchor >= autoResumeMovementThreshold(accuracy) &&
        fromPauseAnchor >= autoPauseResumeCandidate.distance + confirmedTravel;
    if (confirmed) {
        resumeRecording(true, position);
    } else if (now - autoPauseResumeCandidate.startedAt >= AUTO_RESUME_CONFIRM_MS * 6) {
        autoPauseResumeCandidate = null;
    }
}

function startAutoPauseMonitor() {
    clearInterval(autoPauseInterval);
    autoPauseInterval = setInterval(() => {
        if (isRecording && !isPaused && autoPauseLastMovementAt !== null
            && Date.now() - autoPauseLastMovementAt >= AUTO_PAUSE_AFTER_MS) {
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
    autoPauseResumeCandidate = null;
}

function resetRecordingState() {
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
    recordingIndoor = false;
    recordingSensorSamples = [];
    points = [];
    draftSavedPointCount = 0;
    totalDistance = 0;
    elev = makeElevTracker();
    lastAccepted = null;
    resumeBreak = false;
    movingMs = 0;
    segStart = null;
    startedAt = null;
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

function startRecording(activityType, indoor = false) {
    if (appExitInProgress) return false;
    unlockOffRouteSound();
    if (navigator.vibrate && localStorage.getItem('mtb_pro_recording_haptics') !== '0') navigator.vibrate([45, 35, 65]);
    resetRecordingState();
    batteryWarnings.clear();
    batteryPollAt = 0;
    $('ride-battery').textContent = '🔋 --';
    recordingActivityType = Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, activityType) ? activityType : 'mtb';
    recordingIndoor = indoor === true;
    rememberLastRecordingActivityType(recordingActivityType);
    isRecording = true;
    isPaused = false;
    if (recordingIndoor) autoPauseLastMovementAt = Date.now();
    if (!recordingIndoor) refreshGpsMode();
    startedAt = new Date().toISOString();
    segStart = Date.now();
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
    if (typeof safetyOnRecordingStarted === 'function') {
        safetyOnRecordingStarted().catch(error => console.error('No se pudo activar la protección de ruta:', error));
    }
    if (typeof safetyRender === 'function') safetyRender();
    if (typeof sensorsReconnectNow === 'function') sensorsReconnectNow();
    if (!recordingIndoor) publishMyLocation(true);
    startTrackingSafely(true, !recordingIndoor, 'iniciar');
}

function pauseRecording(automatic = false) {
    if (!isRecording || isPaused) return;
    const pauseAt = automatic && autoPauseLastMovementAt !== null
        ? autoPauseLastMovementAt
        : Date.now();
    if (segStart !== null) {
        movingMs += Math.max(0, pauseAt - segStart);
        segStart = null;
    }
    isPaused = true;
    autoPaused = automatic;
    resetCadenceDisplay();
    if (typeof resetSensorRecordingBaselines === 'function') resetSensorRecordingBaselines();
    if (!recordingIndoor) refreshGpsMode();
    stopAutoPauseMonitor();
    pauseTimers();
    stopRideAdvisories();
    releaseWake();
    if (!automatic && !followedRoute) {
        stopBgWatcher({ resumeForegroundGps: !recordingIndoor });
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

function resumeRecording(automatic = false, position = null) {
    if (appExitInProgress) return false;
    unlockOffRouteSound();
    isPaused = false;
    autoPaused = false;
    if (!recordingIndoor) refreshGpsMode();
    segStart = Date.now();
    resumeBreak = !automatic; // la pausa automática mantiene el track unido; la manual inicia otro tramo
    autoPauseAnchor = position;
    autoPauseLastPosition = position;
    autoPauseLastMovementAt = recordingIndoor || position ? Date.now() : null;
    autoPauseResumeCandidate = null;
    setBtnState('recording');
    if (!automatic && navigator.vibrate && localStorage.getItem('mtb_pro_recording_haptics') !== '0') navigator.vibrate([40, 30, 55]);
    startTimers();
    startAutoPauseMonitor();
    startRideAdvisories();
    if (!recordingIndoor) publishMyLocation(true);
    startTrackingSafely(false, !recordingIndoor, 'reanudar');
    if (typeof safetyRender === 'function') safetyRender();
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
let selectedRecordingIndoor = false;

const RECORDING_ACTIVITY_ILLUSTRATIONS = {
    mtb: 'app/activity-icons/mtb.png',
    hiking: 'app/activity-icons/hiking.png',
    road: 'app/activity-icons/road.png',
    horse: 'app/activity-icons/horse.png',
    running: 'app/activity-icons/running.png',
    indoor: 'app/activity-icons/indoor.png'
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
    const indoorOption = document.createElement('button');
    indoorOption.type = 'button';
    indoorOption.className = 'activity-type-option';
    indoorOption.dataset.recordingMode = 'indoor';
    indoorOption.setAttribute('aria-pressed', String(selectedRecordingIndoor));
    const indoorIcon = document.createElement('span');
    indoorIcon.className = 'activity-type-option-icon';
    setRecordingActivityIllustration(indoorIcon, 'indoor');
    const indoorLabel = document.createElement('span');
    indoorLabel.className = 'activity-type-option-label';
    indoorLabel.textContent = 'Indoor / rodillo';
    const indoorDescription = document.createElement('span');
    indoorDescription.className = 'activity-type-option-description';
    indoorDescription.textContent = 'Sin GPS · sensor de rueda';
    indoorOption.append(indoorIcon, indoorLabel, indoorDescription);
    options.replaceChildren(...activityOptions, indoorOption);
    return true;
}

function openActivityTypeDialog() {
    const dialog = $('activity-type-dialog');
    if (!dialog || typeof dialog.showModal !== 'function') {
        console.error('No se puede seleccionar la actividad: falta el diálogo de actividades.');
        return;
    }
    selectedRecordingActivityType = readLastRecordingActivityType();
    selectedRecordingIndoor = false;
    if (!renderActivityTypeOptions()) {
        console.error('No se puede seleccionar la actividad: falta la lista de actividades.');
        return;
    }
    dialog.showModal();
}

let recordingActionPending = false;
const activityTypeOptions = typeof $ === 'function' ? $('activity-type-options') : null;
if (activityTypeOptions) {
    activityTypeOptions.addEventListener('click', event => {
        const indoorOption = event.target.closest('button[data-recording-mode="indoor"]');
        if (indoorOption && activityTypeOptions.contains(indoorOption)) {
            selectedRecordingIndoor = true;
            selectedRecordingActivityType = 'mtb';
            indoorOption.setAttribute('aria-pressed', 'true');
            activityTypeOptions.querySelectorAll('button[data-activity-type]').forEach(button => {
                button.setAttribute('aria-pressed', 'false');
            });
            return;
        }
        const option = event.target.closest('button[data-activity-type]');
        if (!option || !activityTypeOptions.contains(option)
            || !Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, option.dataset.activityType)) return;
        selectedRecordingActivityType = option.dataset.activityType;
        selectedRecordingIndoor = false;
        activityTypeOptions.querySelectorAll('button[data-recording-mode="indoor"]').forEach(button => {
            button.setAttribute('aria-pressed', 'false');
        });
        activityTypeOptions.querySelectorAll('button[data-activity-type]').forEach(button => {
            button.setAttribute('aria-pressed', String(button === option));
        });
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
            const indoor = selectedRecordingIndoor;
            activityTypeDialog.close();
            if (!indoor && typeof gpsPrepareForRecording === 'function' && !(await gpsPrepareForRecording())) return;
            startRecording(activityType, indoor);
        } finally {
            recordingActionPending = false;
        }
    });
}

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
        try {
            const ok = await modal({ message: '¿Finalizar y guardar esta ruta?', ok: 'Guardar', cancel: 'Seguir grabando' });
            if (ok) await finishRecording();
        } finally {
            recordingActionPending = false;
        }
    });
}

async function finishRecording() {
    const hasGpsTrack = points.length > 1 && totalDistance >= 0.05 && !recordingIndoor;
    const hasIndoorActivity = recordingIndoor && totalDistance >= 0.05;
    const hasRoute = hasGpsTrack || hasIndoorActivity;
    let routeName = null;
    if (hasRoute) {
        routeName = await promptRequiredRouteName(fmtDate(startedAt));
        if (routeName === null) {
            toast('La ruta no se ha guardado; puedes finalizarla cuando quieras.');
            return;
        }
        if (routePhotoProcessing) await routePhotoProcessing;
    }
    if (segStart) { movingMs += Date.now() - segStart; segStart = null; }
    const sec = Math.round(movingMs / 1000);
    let routeSaved = !hasRoute;
    try {
        if (hasRoute) {
            isPaused = true;
            resetCadenceDisplay();
            if (typeof resetSensorRecordingBaselines === 'function') resetSensorRecordingBaselines();
            resetAutoPauseState();
            stopTimers();
            stopRideAdvisories();
            releaseWake();
            stopBgWatcher();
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
                activityType: recordingActivityType,
                indoor: recordingIndoor,
                name: `${routeActivityPrefix(recordingActivityType, recordingIndoor)}${routeName}`,
                createdBy: (typeof getRouteNickname === 'function' && getRouteNickname()) || 'Usuario local',
                startedAt,
                movingTimeSec: sec,
                distanceKm: +totalDistance.toFixed(3),
                elevationGain: recordingIndoor ? 0 : Math.round(elev.gain),
                hrAvg: hrs.length
                    ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length)
                    : sensorHrs.length
                        ? Math.round(sensorHrs.reduce((a, b) => a + b, 0) / sensorHrs.length)
                        : null,
                followedImportedRoute: !recordingIndoor && followedRoute && followedRoute.kind === 'imported'
                    ? followedRoute.name : null,
                pois: recordingPois.slice(),
                ...(recordingIndoor ? {
                    sensorSamples: recordingSensorSamples.map(sample => ({ ...sample }))
                } : {}),
                points: recordingIndoor ? [] : routePoints
            };
            if (!await saveRoute(route)) {
                saveDraft();
                toast('La ruta sigue en pausa. Libera espacio y vuelve a intentar guardarla; también puedes exportarla como GPX.');
                return;
            }
            routeSaved = true;
            toast(recordingIndoor
                ? `✅ Actividad indoor guardada: ${route.distanceKm.toFixed(2)} km · ${fmtDur(sec)}`
                : `✅ Ruta guardada: ${route.distanceKm.toFixed(2)} km · ${fmtDur(sec)} · +${route.elevationGain} m`, 5000);
        } else {
            toast(recordingIndoor
                ? 'No se guardó la actividad indoor: no hay distancia suficiente del sensor de rueda.'
                : 'La ruta es muy corta y no se ha guardado.');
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
            recordingIndoor = false;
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
            await runCleanup('borrar el borrador', clearDraft);
            if (cleanupFailures.length) {
                try {
                    toast(`La ruta se guardó, pero hubo errores al finalizar: ${cleanupFailures.join(', ')}.`, 6000);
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
    runSideEffect('actualizar la lista de rutas', () => savedRoutes.unshift(r));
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

function saveDraft() {
    if (!isRecording) return Promise.resolve(true);
    const movingMsSnapshot = draftMovingMs();
    if (!pendingDraft
        || pendingDraft.stateVersion !== draftStateVersion
        || pendingDraft.value.movingMs !== movingMsSnapshot) {
        pendingDraft = {
            sessionId: draftSessionId,
            revision: ++draftRevision,
            stateVersion: draftStateVersion,
            value: {
                format: 2,
                pointCount: points.length,
                pointChunkCount: Math.ceil(points.length / DRAFT_POINTS_CHUNK_SIZE),
                startedAt,
                activityType: recordingActivityType,
                indoor: recordingIndoor,
                movingMs: movingMsSnapshot,
                totalDistance,
                pois: recordingPois.slice(),
                sensorSamples: recordingSensorSamples.map(sample => ({ ...sample })),
                savedAt: Date.now()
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
                const chunks = [];
                if (snapshot.value.pointCount > draftSavedPointCount) {
                    const firstChunk = Math.floor(draftSavedPointCount / DRAFT_POINTS_CHUNK_SIZE);
                    for (let index = firstChunk; index < snapshot.value.pointChunkCount; index++) {
                        const start = index * DRAFT_POINTS_CHUNK_SIZE;
                        const end = Math.min(start + DRAFT_POINTS_CHUNK_SIZE, snapshot.value.pointCount);
                        chunks.push({ index, points: points.slice(start, end) });
                    }
                }
                await DB.kvSaveDraft(snapshot.value, chunks);
            } catch (error) {
                if (snapshot.sessionId !== draftSessionId) continue;
                console.warn('No se pudo guardar el borrador de la ruta:', error);
                return false;
            }
            if (snapshot.sessionId !== draftSessionId) continue;
            draftSavedPointCount = snapshot.value.pointCount;
            draftSavedRevision = snapshot.revision;
        }
        return true;
    };
    draftSavePromise = write().finally(() => { draftSavePromise = null; });
    return draftSavePromise;
}

async function clearDraft() {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
    clearTimeout(draftSaveMaxWaitTimer);
    draftSaveMaxWaitTimer = null;
    pendingDraft = null;
    if (draftSavePromise) await draftSavePromise;
    try {
        await DB.kvClearDraft();
        draftSavedPointCount = 0;
        draftSavedRevision = 0;
        draftRevision = 0;
        draftStateVersion = 0;
    } catch (error) {
        console.warn('No se pudo borrar el borrador de la ruta:', error);
    }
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
    points = d.points;
    draftSavedPointCount = d.format === 2 ? points.length : 0;
    recordingPois = Array.isArray(d.pois) ? d.pois.filter(routePoiCoordinatesValid) : [];
    startedAt = d.startedAt || new Date().toISOString();
    recordingActivityType = Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, d.activityType)
        ? d.activityType
        : activityTypeFromName(d.name) || 'mtb';
    recordingIndoor = d.indoor === true;
    recordingSensorSamples = Array.isArray(d.sensorSamples)
        ? d.sensorSamples.filter(isValidRecordingSensorSample).map(sample => ({ ...sample }))
        : [];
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
    resumeBreak = true;
    resetCadenceDisplay();
    setBtnState('paused');
    $('m-dist').textContent = totalDistance.toFixed(2);
    $('m-elevation').textContent = Math.round(elev.gain);
    $('m-moving').textContent = fmtClock(Math.floor(movingMs / 1000));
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

function isDraftRecoverable(d) {
    const hasValidDistance = d && (d.totalDistance === undefined || d.totalDistance === null
        || (Number.isFinite(d.totalDistance) && d.totalDistance >= 0));
    const isGpsPoint = point => Array.isArray(point)
        && Number.isFinite(point[0]) && Number.isFinite(point[1]);
    const hasValidSensorSamples = d && (d.sensorSamples === undefined
        || (Array.isArray(d.sensorSamples) && d.sensorSamples.every(isValidRecordingSensorSample)));
    return !!(hasValidDistance && Array.isArray(d.points)
        && hasValidSensorSamples
        && (d.points.some(isGpsPoint) || (d.indoor === true && d.points.length === 0))
        && d.points.every(point => point === null || isGpsPoint(point)));
}

function isValidRecordingSensorSample(sample) {
    if (!sample || typeof sample !== 'object'
        || !Number.isFinite(sample.elapsedSec) || sample.elapsedSec < 0) return false;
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

async function hydrateDraft(d) {
    if (!d || d.format !== 2) return d;
    if (!Number.isSafeInteger(d.pointCount) || d.pointCount < 0
        || !Number.isSafeInteger(d.pointChunkCount)
        || d.pointChunkCount !== Math.ceil(d.pointCount / DRAFT_POINTS_CHUNK_SIZE)) return null;

    const chunks = await DB.kvGetDraftPointChunks();
    if (chunks.length !== d.pointChunkCount) return null;
    const points = [];
    for (let index = 0; index < chunks.length; index++) {
        const chunk = chunks[index];
        const expectedLength = Math.min(
            DRAFT_POINTS_CHUNK_SIZE,
            d.pointCount - index * DRAFT_POINTS_CHUNK_SIZE
        );
        if (chunk.index !== index || !Array.isArray(chunk.points)
            || chunk.points.length !== expectedLength) return null;
        chunk.points.forEach(point => points.push(point));
    }
    return { ...d, points };
}

async function maybeRestoreDraft() {
    let d;
    try {
        d = await DB.kvGet('draft');
        if (!d) return;
        d = await hydrateDraft(d);
    } catch (error) {
        console.warn('No se pudo leer el borrador de la ruta:', error);
        return;
    }
    if (!d) {
        await clearDraft();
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
            if (discard) await clearDraft();
            return;
        }
        await clearDraft();
        return;
    }
    const saved = d.savedAt ? ` · guardada ${new Date(d.savedAt).toLocaleString('es-ES')}` : '';
    const ok = await modal({
        message: `Hay una grabación interrumpida (${(d.totalDistance || 0).toFixed(2)} km${saved}). ¿Quieres recuperarla?`,
        ok: 'Recuperar', cancel: 'Descartar'
    });
    if (ok) { restoreDraft(d); return; }
    await clearDraft();
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState === 'hidden') {
            if (isRecording) await saveDraft();
        } else if (isRecording && !isPaused) {
            updateTimerDisplay();
            acquireWake(); // el wake lock se pierde al ocultar la página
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
    };
}
