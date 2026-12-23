'use strict';

//  GPS
// ============================================================
const GPS_MAX_ACC_M = typeof MAX_ACC_M !== 'undefined' ? MAX_ACC_M : 30;
const GPS_MIN_STEP_M = typeof MIN_STEP_M !== 'undefined' ? MIN_STEP_M : 4;
const GPS_LOCATION_DISCLOSURE_KEY = 'senda-mtb-location-disclosure-version';
const GPS_LOCATION_DISCLOSURE_VERSION = '1';

const GPS_MAX_TRACK_GAP_MS = 120000;
const GPS_SIGNAL_STALE_MS = 15000;
const geoDist = typeof dist === 'function'
    ? dist
    : typeof MTBGeoDistance !== 'undefined'
        ? MTBGeoDistance.distanceMeters
        : typeof require === 'function'
            ? require('./geo-distance.js').distanceMeters
            : null;
if (typeof geoDist !== 'function') throw new Error('El helper de distancia geográfica no está cargado.');

const GPS_LOW_POWER_OPTIONS = { enableHighAccuracy: false, maximumAge: 10000, timeout: 20000 };
const GPS_ACTIVE_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };
const GPS_FOLLOW_OPTIONS = { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 };
const GPS_RECENTER_ACCURACY_M = 100;
const GPS_VISUAL_UPDATE_INTERVAL_MS = 1000;
const GPS_ROUTE_RENDER_BATCH_SIZE = 1000;
function gpsNativeShouldOwnLocation() {
    const nativeGps = typeof window !== 'undefined' && window.MtbNativeGps;
    const recordingNeedsGps = typeof isRecording !== 'undefined' && isRecording
        && (!isPaused || autoPaused);
    const navigationNeedsGps = Boolean(typeof followedRoute !== 'undefined' && followedRoute);
    const sessionId = typeof recordingNativeGpsSessionId !== 'undefined' && recordingNativeGpsSessionId
        ? recordingNativeGpsSessionId
        : typeof navigationNativeGpsSessionId !== 'undefined' ? navigationNativeGpsSessionId : null;
    return Boolean(nativeGps && nativeGps.isAvailable()
        && sessionId
        && (recordingNeedsGps || navigationNeedsGps)
        && (nativeGps.isActive() || gpsNativeStartPending));
}

function gpsBackgroundIsActive() {
    const service = typeof window !== 'undefined' && window.MtbGpsBackground;
    const nativeGps = typeof window !== 'undefined' && window.MtbNativeGps;
    return Boolean(service && service.isActive())
        || Boolean(nativeGps && nativeGps.isActive() && !nativeGps.isPaused());
}

let gpsWatchId = null, gpsRetryTimer = null, gpsRetryDelay = 2000;
let gpsWatchOptions = null;
let gpsPermissionDenied = false, gpsPermissionNoticeShown = false;
let gpsOneShotPending = false, gpsResumeCheckPending = false;
let gpsLocationServiceDisabled = false, gpsLocationUnavailable = false;
let gpsLocationSettingsResolutionAvailable = true, gpsLocationCheckPromise = null;
let gpsLocationDisclosurePromise = null;
let gpsCallbackToken = 0, gpsAppExitPrepared = false;
let gpsNativeStartPending = false;
let gpsRecenterPending = true;
let lastGpsSpeedFix = null;
let gpsDerivedSpeedKmh = null, gpsDerivedSpeedAt = 0;
let lastReliableGpsTimestamp = null;
let pendingGpsTrackBreak = false;
let lastElevationFix = null;
let pendingGpsVisualState = null, gpsVisualTimer = null, gpsVisualFrame = null;
let routeRenderFrame = null;
let lastGpsVisualUpdateAt = 0;

function gpsLocationSettingsPlugin() {
    const plugins = typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins;
    return plugins && plugins.LocationSettings || null;
}

function gpsHasLocationDisclosure() {
    try {
        return localStorage.getItem(GPS_LOCATION_DISCLOSURE_KEY) === GPS_LOCATION_DISCLOSURE_VERSION;
    } catch (error) {
        console.error('No se pudo comprobar el consentimiento de ubicación:', error);
        return false;
    }
}

async function gpsEnsureLocationDisclosure() {
    if (gpsHasLocationDisclosure()) return true;
    if (gpsLocationDisclosurePromise) return gpsLocationDisclosurePromise;
    gpsLocationDisclosurePromise = (async () => {
        const accepted = await modal({
            title: 'Uso de la ubicación',
            message: 'SENDA MTB accede a tu ubicación precisa para mostrar tu posición, grabar actividades y seguir rutas. Durante una grabación o un seguimiento, puede continuar recogiéndola en segundo plano, también con la pantalla apagada. La actividad se guarda en este dispositivo y, si usas una cuenta, puede sincronizarse con el servidor. Solo al publicar una ruta se comparte públicamente una copia simplificada y los elementos que incluyas. El proveedor del mapa puede recibir solicitudes de teselas de la zona que consultas. Si no aceptas, no se iniciará el acceso al GPS.',
            ok: 'Aceptar y continuar',
            cancel: 'Ahora no'
        });
        if (!accepted) return false;
        try {
            localStorage.setItem(GPS_LOCATION_DISCLOSURE_KEY, GPS_LOCATION_DISCLOSURE_VERSION);
            return true;
        } catch (error) {
            console.error('No se pudo guardar el consentimiento de ubicación:', error);
            toast('No se pudo guardar tu consentimiento. No se iniciará el GPS.', 7000);
            return false;
        }
    })().finally(() => { gpsLocationDisclosurePromise = null; });
    return gpsLocationDisclosurePromise;
}

function gpsCheckLocationServices() {
    const plugin = gpsLocationSettingsPlugin();
    if (!plugin || typeof plugin.ensureLocationEnabled !== 'function') return Promise.resolve(null);
    if (gpsLocationCheckPromise) return gpsLocationCheckPromise;

    gpsLocationCheckPromise = plugin.ensureLocationEnabled()
        .then(result => {
            if (!result || typeof result.enabled !== 'boolean') {
                throw new Error('El sistema no devolvió el estado de la ubicación.');
            }
            gpsLocationServiceDisabled = !result.enabled;
            gpsLocationSettingsResolutionAvailable = result.resolutionAvailable !== false;
            gpsLocationUnavailable = false;
            if (typeof dashboardUpdateGpsStatus === 'function') dashboardUpdateGpsStatus();
            return result.enabled;
        })
        .catch(error => {
            console.error('No se pudo comprobar si la ubicación está activada:', error);
            toast('No se pudo comprobar el GPS. Puedes reintentarlo desde el indicador GPS.', 6000);
            return null;
        })
        .finally(() => { gpsLocationCheckPromise = null; });
    return gpsLocationCheckPromise;
}

async function gpsInitializeAtStartup() {
    if (!await gpsEnsureLocationDisclosure()) return;
    const nativeGps = typeof window !== 'undefined' ? window.MtbNativeGps : null;
    if (nativeGps && nativeGps.isAvailable()) {
        try {
            // Si Android restauró un servicio tras reiniciar el proceso, se pausa
            // hasta que el borrador local se recupere explícitamente.
            await nativeGps.pauseExisting();
        } catch (error) {
            console.warn('No se pudo pausar la sesión GPS nativa recuperada:', error);
        }
    }
    if (!gpsLocationSettingsPlugin()) {
        startGps();
        return;
    }
    const enabled = await gpsCheckLocationServices();
    if (enabled !== false) startGps();
}

async function gpsPrepareForRecording() {
    if (!await gpsEnsureLocationDisclosure()) {
        toast('No se inició la actividad porque no se aceptó el uso de la ubicación.', 6000);
        return false;
    }
    const plugin = gpsLocationSettingsPlugin();
    if (plugin) {
        if (typeof plugin.checkLocationPermission !== 'function'
            || typeof plugin.requestLocationPermission !== 'function') {
            console.error('El plugin de ubicación no permite comprobar el permiso preciso.');
            toast('No se pudo comprobar el permiso de ubicación. Actualiza la app y vuelve a intentarlo.', 7000);
            return false;
        }
        try {
            let permission = await plugin.checkLocationPermission();
            if (!permission || typeof permission.fineGranted !== 'boolean') {
                throw new Error('El sistema no devolvió el permiso preciso de ubicación.');
            }
            if (!permission.fineGranted) {
                permission = await plugin.requestLocationPermission();
                if (!permission || typeof permission.fineGranted !== 'boolean') {
                    throw new Error('El sistema no devolvió el permiso preciso de ubicación.');
                }
            }
            if (!permission.fineGranted) {
                const openSettings = typeof plugin.openAppSettings === 'function'
                    && await modal({
                        message: 'Para grabar una ruta se necesita el permiso de ubicación precisa. Puedes activarlo en los ajustes de la aplicación.',
                        ok: 'Abrir ajustes', cancel: 'Ahora no'
                    });
                if (!openSettings) {
                    toast('No se inició la actividad porque falta el permiso de ubicación precisa.', 6000);
                    return false;
                }
                await plugin.openAppSettings();
                permission = await plugin.checkLocationPermission();
                if (!permission || typeof permission.fineGranted !== 'boolean') {
                    throw new Error('El sistema no devolvió el permiso preciso de ubicación.');
                }
                if (!permission.fineGranted) {
                    toast('No se inició la actividad porque sigue desactivada la ubicación precisa.', 6000);
                    return false;
                }
            }
        } catch (error) {
            console.error('No se pudo comprobar el permiso de ubicación:', error);
            toast('No se pudo comprobar el permiso GPS. Revisa los permisos de la aplicación.', 7000);
            return false;
        }

        const enabled = await gpsCheckLocationServices();
        if (enabled === false && !gpsLocationSettingsResolutionAvailable
            && typeof plugin.openLocationSettings === 'function') {
            try {
                const result = await plugin.openLocationSettings();
                if (!result || typeof result.enabled !== 'boolean') {
                    throw new Error('El sistema no devolvió el estado de la ubicación.');
                }
                gpsLocationServiceDisabled = !result.enabled;
                gpsLocationUnavailable = false;
                dashboardUpdateGpsStatus();
                if (result.enabled) startGps(true);
                else toast('No se inició la actividad porque la ubicación sigue desactivada.', 6000);
                return result.enabled;
            } catch (error) {
                console.error('No se pudieron abrir los ajustes de ubicación:', error);
                toast('No se pudo abrir la configuración de ubicación.', 6000);
                return false;
            }
        }
        if (enabled === false) {
            toast('No se inició la actividad porque la ubicación sigue desactivada.', 6000);
            return false;
        }
        return true;
    }

    if (gpsLocationUnavailable) {
        const retry = await modal({
            title: 'GPS sin señal',
            message: 'Comprueba que la ubicación del teléfono esté activada y que Senda MTB tenga permiso. Después puedes reintentar.',
            ok: 'Reintentar GPS',
            cancel: 'Ahora no'
        });
        if (!retry) return false;
        gpsLocationUnavailable = false;
        startGps(true);
    }
    return true;
}

async function gpsRequestLocationActivation() {
    if (!await gpsEnsureLocationDisclosure()) return false;
    const plugin = gpsLocationSettingsPlugin();
    if (plugin) {
        const enabled = await gpsCheckLocationServices();
        if (enabled === true) {
            gpsPermissionDenied = false;
            gpsPermissionNoticeShown = false;
            startGps(true);
            return true;
        }
        if (enabled === false && !gpsLocationSettingsResolutionAvailable
            && typeof plugin.openLocationSettings === 'function') {
            try {
                const result = await plugin.openLocationSettings();
                if (!result || typeof result.enabled !== 'boolean') {
                    throw new Error('El sistema no devolvió el estado de la ubicación.');
                }
                gpsLocationServiceDisabled = !result.enabled;
                gpsLocationUnavailable = false;
                dashboardUpdateGpsStatus();
                if (result.enabled) startGps(true);
                return result.enabled;
            } catch (error) {
                console.error('No se pudieron abrir los ajustes de ubicación:', error);
                toast('No se pudo abrir la configuración de ubicación.', 6000);
                return false;
            }
        }
        if (enabled === false) {
            toast('Activa la ubicación del teléfono para usar el GPS.', 6000);
        }
        return false;
    }

    if (firstFix) {
        startGps(true);
        return true;
    }
    const retry = await modal({
        title: 'GPS sin señal',
        message: 'Comprueba que la ubicación del teléfono esté activada y que el navegador tenga permiso para usarla. Después puedes reintentar.',
        ok: 'Reintentar GPS',
        cancel: 'Ahora no'
    });
    if (!retry) return false;
    gpsLocationUnavailable = false;
    if (typeof dashboardUpdateGpsStatus === 'function') dashboardUpdateGpsStatus();
    startGps(true);
    return true;
}

function gpsSpeedFromFix(position, timestamp, accuracy) {
    if (!Number.isFinite(timestamp) || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > GPS_MAX_ACC_M) return null;
    const previous = lastGpsSpeedFix;
    if (!previous || timestamp <= previous.timestamp || timestamp - previous.timestamp > 10000) {
        lastGpsSpeedFix = { position, timestamp };
        gpsDerivedSpeedKmh = 0;
        gpsDerivedSpeedAt = Date.now();
        return 0;
    }

    const distance = geoDist(previous.position, position);
    const elapsedSeconds = (timestamp - previous.timestamp) / 1000;
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0) return null;
    if (distance < GPS_MIN_STEP_M) {
        const stillFresh = Number.isFinite(gpsDerivedSpeedAt)
            && Date.now() - gpsDerivedSpeedAt <= 3000;
        return stillFresh ? gpsDerivedSpeedKmh : null;
    }

    lastGpsSpeedFix = { position, timestamp };
    const speedMs = distance / elapsedSeconds;
    if (!Number.isFinite(speedMs)) {
        gpsDerivedSpeedKmh = 0;
        gpsDerivedSpeedAt = Date.now();
        return 0;
    }
    gpsDerivedSpeedKmh = speedMs * 3.6;
    gpsDerivedSpeedAt = Date.now();
    return gpsDerivedSpeedKmh;
}

function resolveGpsSpeedKmh(nativeSpeedMs, derivedSpeedKmh, nativeSpeedIsValid) {
    const nativeValid = nativeSpeedIsValid === true
        && Number.isFinite(nativeSpeedMs) && nativeSpeedMs >= 0;
    const derivedValid = Number.isFinite(derivedSpeedKmh)
        && derivedSpeedKmh >= 0;
    const nativeKmh = nativeValid ? nativeSpeedMs * 3.6 : null;
    if (derivedValid && (nativeKmh === null || (nativeKmh < 1.8 && derivedSpeedKmh >= 1.8))) {
        return derivedSpeedKmh;
    }
    return nativeKmh;
}

function resetGpsRecordingTrackState() {
    lastReliableGpsTimestamp = null;
    pendingGpsTrackBreak = false;
}

function isUsableAltitude(coords, previous, elapsedSeconds) {
    const altitude = coords.altitude;
    if (!Number.isFinite(altitude) || altitude < -500 || altitude > 9000) return false;

    const verticalAccuracy = coords.altitudeAccuracy;
    if (Number.isFinite(verticalAccuracy) && verticalAccuracy > 15) return false;

    if (previous && elapsedSeconds > 0) {
        const verticalSpeed = Math.abs(altitude - previous.altitude) / elapsedSeconds;
        if (verticalSpeed > 5) return false; // valor inicial; calibrar con equipos reales
    }
    return true;
}

function scheduleGpsVisualUpdate(state) {
    pendingGpsVisualState = state;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (gpsVisualTimer !== null || gpsVisualFrame !== null) return;
    const delay = Math.max(0, GPS_VISUAL_UPDATE_INTERVAL_MS - (Date.now() - lastGpsVisualUpdateAt));
    gpsVisualTimer = setTimeout(() => {
        gpsVisualTimer = null;
        const render = () => {
            gpsVisualFrame = null;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            const latest = pendingGpsVisualState;
            pendingGpsVisualState = null;
            if (!latest) return;
            lastGpsVisualUpdateAt = Date.now();
            renderGpsVisualUpdate(latest);
        };
        if (typeof requestAnimationFrame === 'function') gpsVisualFrame = requestAnimationFrame(render);
        else render();
    }, delay);
}

function scheduleRouteRenderFrame() {
    if (routeRenderFrame !== null || !map || routeRenderedPointCount >= points.length
        || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    if (typeof requestAnimationFrame === 'function') {
        routeRenderFrame = requestAnimationFrame(() => {
            routeRenderFrame = null;
            renderPendingRoutePoints();
        });
    } else {
        renderPendingRoutePoints();
    }
}

function renderPendingRoutePoints() {
    if (!map || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    const batchSize = typeof requestAnimationFrame === 'function'
        ? GPS_ROUTE_RENDER_BATCH_SIZE
        : points.length;
    const end = Math.min(points.length, routeRenderedPointCount + batchSize);
    if (routeRenderedPointCount >= end) return;
    const changedLayers = new Map();
    const newLayers = [];
    for (let index = routeRenderedPointCount; index < end; index++) {
        const point = points[index];
        if (!Array.isArray(point)) {
            routePolyline = null;
            routePolylinePoints = [];
            routePolylineLastPoint = null;
            routePolylinePointCount = 0;
            continue;
        }
        const ll = [point[0], point[1]];
        const breakSegment = point[5] === 1;
        if (breakSegment || !routePolyline || routePolylinePointCount >= MAX_ROUTE_RENDER_POINTS) {
            const continuesChunk = !breakSegment && routePolyline && routePolylineLastPoint;
            routePolylinePoints = continuesChunk ? [routePolylineLastPoint, ll] : [ll];
            routePolyline = L.polyline(routePolylinePoints, { color: '#ff9800', weight: 5 });
            routePolylines.push(routePolyline);
            newLayers.push(routePolyline);
            routePolylinePointCount = routePolylinePoints.length;
        } else {
            routePolylinePoints.push(ll);
            routePolylinePointCount++;
            if (!changedLayers.has(routePolyline)) {
                changedLayers.set(routePolyline, { latlngs: routePolylinePoints, added: [] });
            }
            changedLayers.get(routePolyline).added.push(ll);
        }
        routePolylineLastPoint = ll;
    }
    routeRenderedPointCount = end;
    changedLayers.forEach((update, layer) => {
        if (update.added.length === 1) layer.addLatLng(update.added[0]);
        else layer.setLatLngs(update.latlngs);
    });
    newLayers.forEach(layer => layer.addTo(map));
    if (routeRenderedPointCount < points.length) scheduleRouteRenderFrame();
}

function resetGpsRouteRenderer() {
    if (routeRenderFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(routeRenderFrame);
    }
    routeRenderFrame = null;
    routeRenderedPointCount = 0;
}

function pauseGpsVisualUpdates() {
    if (gpsVisualTimer !== null) clearTimeout(gpsVisualTimer);
    gpsVisualTimer = null;
    if (gpsVisualFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(gpsVisualFrame);
    }
    gpsVisualFrame = null;
    if (routeRenderFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(routeRenderFrame);
    }
    routeRenderFrame = null;
}

function renderGpsVisualUpdate(state) {
    if (typeof dashboardUpdateGpsStatus === 'function') dashboardUpdateGpsStatus();
    if (state.followedMatch) updateMapRouteProfilePosition(state.followedMatch);
    if (state.heading !== null && Number.isFinite(state.heading)) applyMapHeading(state.heading);
    $('m-speed').textContent = displayedSpeedKmh(state.speedKmh).toFixed(1);
    if (map) {
        if (!userMarker) {
            userMarker = L.marker(state.ll, { icon: gpsPositionIcon(), interactive: false, keyboard: false }).addTo(map);
        } else {
            userMarker.setLatLng(state.ll);
        }
        const point = map.latLngToContainerPoint(state.ll);
        const mapSize = map.getSize();
        const outsideCenterZone = Math.abs(point.x - mapSize.x / 2) > mapSize.x * 0.22
            || Math.abs(point.y - mapSize.y / 2) > mapSize.y * 0.22;
        const accurateEnoughToRecenter = Number.isFinite(state.accuracy)
            && state.accuracy >= 0 && state.accuracy <= GPS_RECENTER_ACCURACY_M;
        const shouldRecenter = (!firstFix && accurateEnoughToRecenter)
            || (following && accurateEnoughToRecenter && (outsideCenterZone || gpsRecenterPending));
        if (!firstFix) firstFix = true;
        if (shouldRecenter) {
            map.setView(state.ll, Math.max(map.getZoom(), 16));
            gpsRecenterPending = false;
        }
        updateCenterBtn();
        if (following && accurateEnoughToRecenter && (typeof currentPage === 'undefined' || currentPage === 0)) {
            const mapIsRotating = mapRotationEnabled ||
                (typeof map.getBearing === 'function' && Math.abs(map.getBearing()) > 0.1);
            map.panTo(state.ll, { animate: !mapIsRotating, duration: 0.35 });
        }
    }
    renderPendingRoutePoints();
    if (isRecording && !isPaused) {
        $('m-dist').textContent = totalDistance.toFixed(2);
        $('m-elevation').textContent = Math.round(elev.gain);
    }
    if (typeof appStateUpdate === 'function') appStateUpdate({ gpsVisualUpdatedAt: Date.now() });
}

function clearGpsWatch() {
    gpsCallbackToken++;
    gpsOneShotPending = false;
    if (gpsWatchId === null || !navigator.geolocation) return;
    try { navigator.geolocation.clearWatch(gpsWatchId); } catch (e) {}
    gpsWatchId = null;
    gpsWatchOptions = null;
}

function preferredSpeedKmh(gpsSpeed, now = Date.now()) {
    const bleSpeed = typeof currentBleSpeed !== 'undefined' ? currentBleSpeed : null;
    const bleSpeedAt = typeof currentBleSpeedAt !== 'undefined' ? currentBleSpeedAt : 0;
    const bleSpeedFresh = Number.isFinite(bleSpeed) && bleSpeed >= 0
        && now >= bleSpeedAt && now - bleSpeedAt <= 5000;
    return bleSpeedFresh
        ? bleSpeed
        : Number.isFinite(gpsSpeed) ? gpsSpeed : 0;
}

function displayedSpeedKmh(gpsSpeed, now = Date.now()) {
    const speed = preferredSpeedKmh(gpsSpeed, now);
    return isPaused || speed < 0.5 ? 0 : speed;
}

function updateSpeedDisplay() {
    const gpsSpeed = typeof lastGpsSpeedKmh !== 'undefined' ? lastGpsSpeedKmh : 0;
    $('m-speed').textContent = displayedSpeedKmh(gpsSpeed).toFixed(1);
}

function stopGpsForAppExit() {
    gpsAppExitPrepared = true;
    clearGpsWatch();
    clearTimeout(gpsRetryTimer);
    gpsRetryTimer = null;
}

function gpsClearDeletedAccountLocation() {
    localStorage.removeItem('mtb_pro_last_pos');
    lastLat = null;
    lastLon = null;
    lastAccuracy = null;
    lastPositionAt = 0;
    lastGpsFixAccuracy = null;
    lastGpsFixAt = 0;
    lastReliableGpsTimestamp = null;
    if (userMarker && map) map.removeLayer(userMarker);
    userMarker = null;
    return true;
}

function resumeGpsAfterAppExitFailure() {
    gpsAppExitPrepared = false;
    try { refreshGpsMode(); }
    catch (error) { console.warn('No se pudo reanudar el GPS tras cancelar el cierre:', error); }
}

function scheduleGpsRetry() {
    if (gpsAppExitPrepared || gpsRetryTimer || gpsPermissionDenied) return;
    const delay = gpsRetryDelay;
    gpsRetryDelay = Math.min(15000, Math.round(gpsRetryDelay * 1.7));
    gpsRetryTimer = setTimeout(() => {
        gpsRetryTimer = null;
        if (gpsPermissionDenied) return;
        startGps(true);
    }, delay);
}

function handleGpsError(error) {
    if (gpsAppExitPrepared) return;
    console.warn('GPS error:', error);
    if (error.code === 1) {
        gpsPermissionDenied = true;
        if (typeof dashboardUpdateGpsStatus === 'function') dashboardUpdateGpsStatus();
        clearTimeout(gpsRetryTimer);
        gpsRetryTimer = null;
        if (!gpsPermissionNoticeShown) {
            gpsPermissionNoticeShown = true;
            toast('Permiso de ubicación denegado: actívalo en los ajustes de la aplicación.', 7000);
        }
        return;
    }
    gpsLocationUnavailable = true;
    if (typeof dashboardUpdateGpsStatus === 'function') dashboardUpdateGpsStatus();
    // POSITION_UNAVAILABLE y TIMEOUT: sustituir la vigilancia para que Android vuelva a solicitar una posición.
    scheduleGpsRetry();
}

function requestCurrentGpsFix() {
    if (gpsAppExitPrepared || !gpsHasLocationDisclosure()
        || !navigator.geolocation || gpsOneShotPending || gpsBackgroundIsActive()) return;
    const callbackToken = gpsCallbackToken;
    gpsOneShotPending = true;
    navigator.geolocation.getCurrentPosition(pos => {
        if (callbackToken !== gpsCallbackToken || gpsAppExitPrepared) return;
        gpsOneShotPending = false;
        gpsRetryDelay = 2000;
        if (!gpsBackgroundIsActive()) onPos(pos);
    }, error => {
        if (callbackToken !== gpsCallbackToken || gpsAppExitPrepared) return;
        gpsOneShotPending = false;
        handleGpsError(error);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 });
}

function startGps(force = false) {
    if (gpsAppExitPrepared || !gpsHasLocationDisclosure()) return;
    if (gpsNativeShouldOwnLocation()) {
        clearGpsWatch();
        return;
    }
    if (!navigator.geolocation) { toast('Este dispositivo no tiene geolocalización'); return; }
    if (gpsBackgroundIsActive()) {
        clearGpsWatch();
        return;
    }
    if (gpsPermissionDenied && !force) return;
    const options = isRecording && (!isPaused || autoPaused)
        ? GPS_ACTIVE_OPTIONS
        : followedRoute ? GPS_FOLLOW_OPTIONS : GPS_LOW_POWER_OPTIONS;
    if (!force && gpsWatchId !== null && gpsWatchOptions === options) return;
    if (force) gpsPermissionDenied = false;
    clearTimeout(gpsRetryTimer);
    gpsRetryTimer = null;
    clearGpsWatch();
    gpsWatchOptions = options;
    const callbackToken = gpsCallbackToken;
    gpsWatchId = navigator.geolocation.watchPosition(pos => {
        if (callbackToken !== gpsCallbackToken || gpsAppExitPrepared) return;
        gpsRetryDelay = 2000;
        gpsPermissionDenied = false;
        if (!gpsBackgroundIsActive()) onPos(pos);
    }, error => {
        if (callbackToken !== gpsCallbackToken || gpsAppExitPrepared) return;
        handleGpsError(error);
    }, options);
    if (force || !firstFix || gpsRecenterPending) requestCurrentGpsFix();
}

function refreshGpsMode() {
    if (typeof recordingHasGpsInterruption === 'function' && recordingHasGpsInterruption()) {
        clearGpsWatch();
        return;
    }
    const recordingNeedsGps = isRecording && (!isPaused || autoPaused);
    const navigationNeedsGps = Boolean(followedRoute);
    if (typeof startBgWatcher === 'function'
        && (recordingNeedsGps || navigationNeedsGps)) {
        Promise.resolve(startBgWatcher()).catch(error => {
            console.error('No se pudo activar el servicio GPS de seguimiento:', error);
        });
    }
    if (document.visibilityState === 'hidden') {
        if (gpsBackgroundIsActive() || (!isRecording && !followedRoute)) clearGpsWatch();
        return;
    }
    startGps();
}

async function resumeGpsAfterForeground() {
    if (gpsAppExitPrepared || document.visibilityState === 'hidden' || gpsResumeCheckPending) return;
    if (typeof recordingHasGpsInterruption === 'function' && recordingHasGpsInterruption()) return;
    gpsResumeCheckPending = true;
    try {
        const nativeGps = typeof window !== 'undefined' ? window.MtbNativeGps : null;
        if (nativeGps && nativeGps.isAvailable() && !gpsNativeStartPending
            && typeof nativeGps.getStatus === 'function') {
            const status = await nativeGps.getStatus();
            const isRecordingSession = Boolean(isRecording
                && status && status.sessionId === recordingNativeGpsSessionId);
            const isNavigationSession = Boolean(followedRoute && status
                && status.sessionId === navigationNativeGpsSessionId);
            if (status && status.stoppedByUser === true
                && (isRecordingSession || isNavigationSession)) {
                if (isRecordingSession) {
                    if (typeof nativeGps.handleInterruption === 'function') {
                        nativeGps.handleInterruption('user-stopped', status);
                    } else if (typeof recordingHandleNativeGpsInterruption === 'function') {
                        recordingHandleNativeGpsInterruption('user-stopped');
                    }
                }
                return;
            }
            if (isRecordingSession && !isPaused
                && ((status.active === true && status.paused === true)
                    || status.active === false || status.serviceRunning === false)) {
                const permissionRevoked = status.lastError
                    && /permiso.*ubicaci[oó]n/i.test(String(status.lastError));
                const locationDisabled = status.lastError
                    && /ubicaci[oó]n.*desactivad/i.test(String(status.lastError));
                const reason = status.active === true && status.paused === true
                    ? 'heartbeat-timeout'
                    : permissionRevoked ? 'permission-revoked'
                        : locationDisabled ? 'location-disabled'
                        : status.lastError ? 'service-error' : 'service-stopped';
                if (typeof nativeGps.handleInterruption === 'function') {
                    nativeGps.handleInterruption(reason, status);
                } else if (typeof recordingHandleNativeGpsInterruption === 'function') {
                    recordingHandleNativeGpsInterruption(reason);
                }
                return;
            }
        }
        if (gpsNativeShouldOwnLocation()) {
            await nativeGps.start({
                mode: followedRoute && isPaused ? 'following' : 'recording',
                lowPower: Boolean(isRecording && isPaused && autoPaused),
                paused: false
            });
            await nativeGps.flush();
            return;
        }
        if (navigator.permissions && navigator.permissions.query) {
            const permission = await navigator.permissions.query({ name: 'geolocation' });
            if (gpsAppExitPrepared) return;
            if (permission.state === 'denied') {
                gpsPermissionDenied = true;
                return;
            }
        } else if (gpsAppExitPrepared || gpsPermissionDenied) {
            return;
        }
        gpsPermissionDenied = false;
        gpsPermissionNoticeShown = false;
        const signalIsStale = !Number.isFinite(lastPositionAt)
            || Date.now() - lastPositionAt > GPS_SIGNAL_STALE_MS;
        const backgroundService = typeof window !== 'undefined' ? window.MtbGpsBackground : null;
        if (gpsBackgroundIsActive() && signalIsStale && backgroundService) {
            await backgroundService.stop({ resumeForegroundGps: false });
            if (gpsAppExitPrepared || document.visibilityState === 'hidden') return;
            const restarted = await backgroundService.start();
            if (!restarted) {
                startGps(true);
                toast('No se pudo reactivar el GPS en segundo plano. Continúa en primer plano y comprueba la señal.', 7000);
            }
        } else {
            startGps();
        }
        if (!gpsBackgroundIsActive() && signalIsStale) {
            requestCurrentGpsFix();
        }
    } catch (error) {
        if (!gpsPermissionDenied) {
            if (!gpsBackgroundIsActive()) {
                startGps(true);
            }
            toast('No se pudo recuperar el seguimiento GPS al volver a la app. Comprueba la señal.', 7000);
            console.error('No se pudo recuperar el seguimiento GPS:', error);
        }
    } finally {
        gpsResumeCheckPending = false;
    }
}

if (typeof document !== 'undefined') {
    const mapGpsStatus = typeof document.getElementById === 'function'
        ? document.getElementById('map-live-gps')
        : null;
    mapGpsStatus?.addEventListener('click', () => {
        void gpsRequestLocationActivation();
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            pauseGpsVisualUpdates();
            gpsRecenterPending = true;
            refreshGpsMode();
        }
        else {
            resumeGpsAfterForeground();
            if (pendingGpsVisualState) scheduleGpsVisualUpdate(pendingGpsVisualState);
            else scheduleRouteRenderFrame();
        }
    });
}
if (typeof window !== 'undefined') {
    window.addEventListener('focus', resumeGpsAfterForeground);
}
if (typeof document !== 'undefined' && typeof setInterval === 'function') {
    setInterval(() => {
        if (typeof dashboardUpdateGpsStatus === 'function') dashboardUpdateGpsStatus();
    }, 5000);
}

function bearingBetween(from, to) {
    const rad = Math.PI / 180;
    const lat1 = from[0] * rad, lat2 = to[0] * rad;
    const dLon = (to[1] - from[1]) * rad;
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function routeHeadingFromFollowedRoute(routeIndex) {
    if (!followedRoute || followedRoute.pts.length < 2 || !Number.isInteger(routeIndex)) return null;
    const prevIndex = Math.max(0, routeIndex);
    const nextIndex = Math.min(followedRoute.pts.length - 1, routeIndex + 1);
    if (prevIndex === nextIndex || !Array.isArray(followedRoute.pts[prevIndex])
        || !Array.isArray(followedRoute.pts[nextIndex])
        || (followedRoute.breakBefore && followedRoute.breakBefore[nextIndex])) return null;
    return bearingBetween(followedRoute.pts[prevIndex], followedRoute.pts[nextIndex]);
}

function applyMapHeading(heading) {
    if (mapRotationEnabled && map && following && typeof map.setHeading === 'function') {
        map.setHeading(heading, { ease: 0.2, deadzone: 1 });
    }
}

function gpsPositionIcon() {
    const avatarUrl = typeof getAccountAvatarUrl === 'function' ? getAccountAvatarUrl() : '';
    const image = avatarUrl
        ? `<img src="${avatarUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" alt="">`
        : '<span class="gps-position-dot"></span>';
    return L.divIcon({
        className: 'gps-position-icon',
        html: `<span class="gps-position-avatar">${image}</span>`,
        iconSize: [36, 36],
        iconAnchor: [18, 18]
    });
}

function updateGpsAvatarMarkers() {
    const avatar = typeof getAccountAvatarUrl === 'function' ? getAccountAvatarUrl() : '';
    const centerImage = $('gps-center-avatar');
    const centerIndicator = $('gps-center-indicator');
    if (centerImage && centerIndicator) {
        if (avatar) {
            centerImage.src = avatar;
            centerImage.hidden = false;
            centerIndicator.classList.add('has-avatar');
        } else {
            centerImage.removeAttribute('src');
            centerImage.hidden = true;
            centerIndicator.classList.remove('has-avatar');
        }
    }
    if (userMarker && typeof userMarker.setIcon === 'function') {
        userMarker.setIcon(gpsPositionIcon());
    }
}

function onPos(pos) {
    if (!pos || !pos.coords || !Number.isFinite(pos.coords.latitude) || !Number.isFinite(pos.coords.longitude)) return;
    const { latitude: lat, longitude: lon, accuracy, speed } = pos.coords;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    const gpsDistance = typeof geoDist === 'function'
        ? geoDist
        : (typeof dist === 'function' ? dist : () => 0);
    const t = Number.isFinite(pos.timestamp) ? pos.timestamp : Date.now();
    const hasPreciseFix = Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= GPS_MAX_ACC_M;
    let reliableFixGapMs = null;
    if (hasPreciseFix && Number.isFinite(t)
        && (lastReliableGpsTimestamp === null || t > lastReliableGpsTimestamp)) {
        if (lastReliableGpsTimestamp !== null) reliableFixGapMs = t - lastReliableGpsTimestamp;
        lastReliableGpsTimestamp = t;
    }
    gpsLocationServiceDisabled = false;
    gpsLocationUnavailable = false;
    const ll = [lat, lon];
    const receivedAt = Date.now();
    if (Number.isFinite(accuracy) && accuracy >= 0) {
        lastGpsFixAccuracy = accuracy;
        lastGpsFixAt = Number.isFinite(t) && t <= receivedAt ? t : receivedAt;
    } else {
        lastGpsFixAccuracy = null;
        lastGpsFixAt = receivedAt;
    }
    if (Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 500) {
        lastLat = lat;
        lastLon = lon;
        lastAccuracy = accuracy;
        lastPositionAt = Number.isFinite(t) && t <= receivedAt ? t : receivedAt;
    }
    if (typeof document !== 'undefined' && document.getElementById('safety-workspace')?.hidden === false
        && typeof safetyRenderLocation === 'function') safetyRenderLocation();
    if (typeof safetyUpdateQuickButton === 'function') safetyUpdateQuickButton();
    const followedMatch = followedRoute && hasPreciseFix ? findFollowedRouteMatch(lat, lon) : null;
    if (followedMatch) checkUpcomingRouteTurn(followedMatch);
    if (followedMatch && !isPaused && (isRecording || followedRoute
        || (typeof cockpitOledSaverEnabled === 'function' && cockpitOledSaverEnabled()
            && typeof currentPage !== 'undefined' && currentPage === 6))) {
        checkOffRoute(lat, lon, followedMatch);
    }

    // El GPS nativo puede no incluir rumbo: en ese caso lo calculamos
    // con el desplazamiento entre posiciones fiables mientras avanzamos.
    const hasSpeed = speed != null && Number.isFinite(speed);
    const movingSpeed = hasSpeed ? speed : 0;
    const gpsHeading = pos.coords.heading;
    let heading = null;
    let visualHeading = null;
    if (movingSpeed >= 1.2 && hasPreciseFix) {
        if (gpsHeading != null && Number.isFinite(gpsHeading) && gpsHeading >= 0) {
            heading = gpsHeading;
        } else if (lastCourseFix && gpsDistance(lastCourseFix, ll) >= GPS_MIN_STEP_M) {
            heading = bearingBetween(lastCourseFix, ll);
        }
        lastCourseFix = ll;
    } else if (hasPreciseFix) {
        if (lastCourseFix && gpsDistance(lastCourseFix, ll) >= 8) {
            heading = bearingBetween(lastCourseFix, ll);
            lastCourseFix = ll;
        } else if (!lastCourseFix) {
            lastCourseFix = ll;
        }
    }
    if (followedRoute && map && typeof map.setHeading === 'function') {
        const routeHeading = routeHeadingFromFollowedRoute(followedMatch && followedMatch.index);
        const travelHeading = heading !== null ? heading : routeHeading;
        if (travelHeading != null) {
            lastHeading = travelHeading;
            visualHeading = travelHeading;
        }
    } else if (heading != null && Number.isFinite(heading)) {
        lastHeading = heading;
        visualHeading = heading;
    }

    if (Date.now() - lastPosSave > 15000 && Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 500) {
        lastPosSave = Date.now();
        try {
            localStorage.setItem('mtb_pro_last_pos', JSON.stringify({ coordinates: ll, savedAt: Date.now() }));
        } catch (e) {}
    }

    // Velocidad (siempre visible; 0 en pausa o casi parado)
    const now = Date.now();
    const gpsTimestamp = t;
    const calculatedGpsSpeed = gpsSpeedFromFix(ll, gpsTimestamp, accuracy);
    const nativeSpeedIsValid = Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= GPS_MAX_ACC_M
        && Number.isFinite(speed) && speed >= 0;
    const gpsSpeed = resolveGpsSpeedKmh(speed, calculatedGpsSpeed, nativeSpeedIsValid);
    lastGpsSpeedKmh = Number.isFinite(gpsSpeed) ? gpsSpeed : 0;
    let kmh = preferredSpeedKmh(gpsSpeed, now);
    const nativeReplayDuringPause = pos.nativeReplayDuringPause === true
        && isRecording && isPaused && !autoPaused;
    if (nativeReplayDuringPause) kmh = Number.isFinite(gpsSpeed) ? gpsSpeed : 0;
    if ((isPaused && !nativeReplayDuringPause) || kmh < 0.5) kmh = 0;

    if (isRecording && !isPaused && typeof recordingObserveSpeed === 'function'
        && hasPreciseFix && Number.isFinite(t) && t <= now && now - t <= 5000) {
        const validNativeSpeed = nativeSpeedIsValid;
        const validDerivedSpeed = Number.isFinite(calculatedGpsSpeed) && calculatedGpsSpeed >= 0.5;
        recordingObserveSpeed('gps', validNativeSpeed || validDerivedSpeed ? gpsSpeed : null, now);
    }
    const hasReliableFixGap = reliableFixGapMs > GPS_MAX_TRACK_GAP_MS;
    if (hasReliableFixGap && isRecording) pendingGpsTrackBreak = true;
    if (isRecording && hasPreciseFix) {
        if (isPaused && autoPaused && autoPauseAnchor) {
            updateAutoPauseResume(ll, accuracy, t);
        } else if (!isPaused) {
            updateAutoPauseMovement(ll, accuracy, t, speed, nativeSpeedIsValid);
        }
    }

    const visualState = { ll, speedKmh: lastGpsSpeedKmh, heading: visualHeading, followedMatch, accuracy };
    scheduleGpsVisualUpdate(visualState);

    if (!isRecording || (isPaused && !nativeReplayDuringPause)) return;

    if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > GPS_MAX_ACC_M) return; // precisión ausente, inválida o señal pobre: no se graba
    if (typeof recordingResolveGpsGap === 'function') {
        recordingResolveGpsGap(lastAccepted && lastAccepted.t, t);
    }
    publishMyLocation();

    let add = 0, brk = false;

    if (!lastAccepted || resumeBreak) {
        brk = points.length > 0; // primer punto tras una pausa: nuevo tramo, sin sumar distancia
    } else {
        const d = gpsDistance(lastAccepted.ll, ll);
        const acceptedStepMeters = Math.max(GPS_MIN_STEP_M, hasPreciseFix ? accuracy * 0.5 : GPS_MIN_STEP_M);
        if (d < acceptedStepMeters) return; // parado o ruido
        const elapsedMs = t - lastAccepted.t;
        const dt = elapsedMs / 1000;
        if (!Number.isFinite(dt) || dt <= 0) return; // timestamps repetidos, invertidos o inválidos

        const unobservedJump = elapsedMs > 120000 && d > 100;
        if (pendingGpsTrackBreak || unobservedJump) {
            brk = true;
        } else {
            add = d / 1000;
        }
    }
    resumeBreak = false;

    if (!lastAccepted || brk) lastElevationFix = null;
    const elapsedSeconds = lastElevationFix ? (t - lastElevationFix.timestamp) / 1000 : 0;
    const recordedAltitude = isUsableAltitude(pos.coords, lastElevationFix, elapsedSeconds)
        ? pos.coords.altitude
        : null;

    totalDistance += add;
    if (brk) elev.reset();
    elev.add(recordedAltitude);

    const pt = [
        +lat.toFixed(6), +lon.toFixed(6),
        recordedAltitude !== null ? Math.round(recordedAltitude * 10) / 10 : null,
        t, !nativeReplayDuringPause && currentHr !== null
            && now - sensorStates.hr.lastReadingAt <= 5000 ? currentHr : null,
        brk ? 1 : null, kmh,
        !nativeReplayDuringPause && currentCadence !== null
            && now - sensorStates.cadence.lastCadenceAt <= 5000 ? currentCadence : null,
        !nativeReplayDuringPause && currentPower !== null
            && now - sensorStates.power.lastReadingAt <= 5000 ? currentPower : null
    ];
    points.push(pt);
    pendingGpsTrackBreak = false;
    if (recordedAltitude !== null && Number.isFinite(t)) {
        lastElevationFix = { timestamp: t, altitude: recordedAltitude };
    }

    lastAccepted = { ll, t };
    scheduleDraftSave();

}

// En Android, SendaLocation comparte fixes entre grabación y seguimiento de ruta.
// La lógica de puntos, filtros, navegación y métricas permanece en onPos().
if (typeof window !== 'undefined' && typeof createNativeGpsBridge === 'function') {
    window.MtbNativeGps = createNativeGpsBridge({
        getPlugin() {
            const capacitor = window.Capacitor;
            if (!capacitor || typeof capacitor.isNativePlatform !== 'function'
                || !capacitor.isNativePlatform()) return null;
            const platform = typeof capacitor.getPlatform === 'function'
                ? capacitor.getPlatform() : capacitor.platform;
            if (platform !== 'android') return null;
            return capacitor.Plugins && capacitor.Plugins.SendaLocation || null;
        },
        getSession() {
            const recordingSessionId = typeof recordingNativeGpsSessionId === 'string'
                ? recordingNativeGpsSessionId : null;
            const navigationSessionId = typeof navigationNativeGpsSessionId === 'string'
                ? navigationNativeGpsSessionId : null;
            const sessionId = recordingSessionId || navigationSessionId;
            if (!sessionId) return null;
            return {
                sessionId,
                lowPower: Boolean(recordingSessionId && isPaused && autoPaused),
                lastSequence: recordingSessionId
                    ? (Number.isSafeInteger(recordingNativeGpsLastSequence)
                        ? recordingNativeGpsLastSequence : 0)
                    : (Number.isSafeInteger(navigationNativeGpsLastSequence)
                        ? navigationNativeGpsLastSequence : 0)
            };
        },
        onPosition(position) {
            // The bridge tags only queued fixes that the caller explicitly asked
            // to replay into a manually paused recording.
            onPos(position);
        },
        onCheckpoint(sessionId, sequence) {
            if (typeof recordingCommitNativeGpsCheckpoint !== 'function') return false;
            return recordingCommitNativeGpsCheckpoint(sessionId, sequence);
        },
        isRecording() {
            return Boolean(isRecording);
        },
        onInterrupted(interruption) {
            if (typeof recordingHandleNativeGpsInterruption === 'function') {
                recordingHandleNativeGpsInterruption(interruption && interruption.reason);
            }
        },
        isVisible() {
            return typeof document === 'undefined' || document.visibilityState === 'visible'
                || Boolean(isRecording)
                || Boolean(followedRoute);
        },
        isAppVisible() {
            return typeof document === 'undefined' || document.visibilityState === 'visible';
        },
        onError(error) {
            console.warn('GPS nativo SENDA:', error);
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden'
                && typeof notifyBgTrackingInterrupted === 'function') {
                notifyBgTrackingInterrupted();
            } else if (typeof toast === 'function') {
                toast('El GPS nativo necesita recuperarse. Las posiciones pendientes permanecen guardadas.', 6000);
            }
        }
    });
}

// ============================================================
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        bearingBetween,
        isUsableAltitude,
        gpsSpeedFromFix,
        resolveGpsSpeedKmh,
        preferredSpeedKmh,
        resetGpsSpeedFix: () => {
            lastGpsSpeedFix = null;
            gpsDerivedSpeedKmh = null;
            gpsDerivedSpeedAt = 0;
        },
        GPS_ACTIVE_OPTIONS,
        GPS_FOLLOW_OPTIONS,
        GPS_LOW_POWER_OPTIONS,
        GPS_MAX_ACC_M,
        GPS_MIN_STEP_M,

        GPS_MAX_TRACK_GAP_MS
    };
}
