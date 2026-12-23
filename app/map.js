'use strict';

//  MAPA
// ============================================================
let lastRidePreviewLayer = null;
let routeDirectionsAttributionControl = null;
const ROUTE_DIRECTIONS_ATTRIBUTION = 'Indicaciones: © <a href="https://www.openstreetmap.org/copyright">Colaboradores de OpenStreetMap</a>';
const MAP_GPS_FOLLOW_RESUME_MS = 10000;
const MAP_LAST_POSITION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAP_DEFAULT_CENTER = Object.freeze([42.8782, -8.5448]);
let mapFollowResumeTimer = null;
let mapFollowInteractionDepth = 0;
let mapFollowTouchGestureActive = false;
let mapFollowBoundMap = null;
let mapFollowBoundContainer = null;

function mapFollowClearResumeTimer() {
    if (mapFollowResumeTimer !== null) {
        clearTimeout(mapFollowResumeTimer);
        mapFollowResumeTimer = null;
    }
}

function mapFollowGpsActive() {
    return (typeof isRecording !== 'undefined' && isRecording === true)
        || (typeof followedRoute !== 'undefined' && followedRoute !== null);
}

function mapFollowPositionPrecise() {
    const recenterLimit = typeof GPS_RECENTER_ACCURACY_M === 'number'
        ? GPS_RECENTER_ACCURACY_M : 100;
    return lastLat !== null && lastLon !== null
        && Number.isFinite(lastAccuracy)
        && lastAccuracy >= 0
        && lastAccuracy <= recenterLimit;
}

function mapFollowActivateGps() {
    if (!mapFollowPositionPrecise()) return false;
    following = true;
    updateCenterBtn();
    if (map) {
        map.setView([lastLat, lastLon], Math.max(map.getZoom(), 16));
        if (lastHeading !== null) applyMapHeading(lastHeading);
    }
    return true;
}

function mapFollowResumeGps() {
    if (mapFollowInteractionDepth > 0 || !mapFollowGpsActive()) return false;
    return mapFollowActivateGps();
}

function mapFollowScheduleResume() {
    mapFollowClearResumeTimer();
    if (mapFollowInteractionDepth > 0 || !mapFollowGpsActive() || following) return;
    mapFollowResumeTimer = setTimeout(() => {
        mapFollowResumeTimer = null;
        mapFollowResumeGps();
    }, MAP_GPS_FOLLOW_RESUME_MS);
}

function mapFollowManualInteractionStart() {
    mapFollowInteractionDepth++;
    mapFollowClearResumeTimer();
    following = false;
    updateCenterBtn();
}

function mapFollowManualInteractionEnd() {
    mapFollowInteractionDepth = Math.max(0, mapFollowInteractionDepth - 1);
    if (mapFollowInteractionDepth === 0) mapFollowScheduleResume();
}

function mapFollowManualInput() {
    mapFollowManualInteractionStart();
    mapFollowManualInteractionEnd();
}

function mapFollowTouchStart(event) {
    if (!event.touches || event.touches.length < 2 || mapFollowTouchGestureActive) return;
    mapFollowTouchGestureActive = true;
    mapFollowManualInteractionStart();
}

function mapFollowTouchEnd(event) {
    if (!mapFollowTouchGestureActive) return;
    const touches = event && event.touches ? event.touches : [];
    if (touches.length >= 2) return;
    mapFollowTouchGestureActive = false;
    mapFollowManualInteractionEnd();
}

function mapFollowDetachHandlers() {
    mapFollowClearResumeTimer();
    if (mapFollowBoundMap) {
        mapFollowBoundMap.off('dragstart', mapFollowManualInteractionStart);
        mapFollowBoundMap.off('dragend', mapFollowManualInteractionEnd);
        mapFollowBoundMap.off('rotatestart', mapFollowManualInteractionStart);
        mapFollowBoundMap.off('rotateend', mapFollowManualInteractionEnd);
        mapFollowBoundMap.off('dblclick', mapFollowManualInput);
    }
    if (mapFollowBoundContainer) {
        mapFollowBoundContainer.removeEventListener('touchstart', mapFollowTouchStart);
        mapFollowBoundContainer.removeEventListener('touchend', mapFollowTouchEnd);
        mapFollowBoundContainer.removeEventListener('touchcancel', mapFollowTouchEnd);
        mapFollowBoundContainer.removeEventListener('wheel', mapFollowManualInput);
    }
    mapFollowBoundMap = null;
    mapFollowBoundContainer = null;
    mapFollowInteractionDepth = 0;
    mapFollowTouchGestureActive = false;
}

function mapFollowBindHandlers(targetMap) {
    mapFollowDetachHandlers();
    mapFollowBoundMap = targetMap;
    mapFollowBoundContainer = targetMap.getContainer();
    targetMap.on('dragstart', mapFollowManualInteractionStart);
    targetMap.on('dragend', mapFollowManualInteractionEnd);
    targetMap.on('rotatestart', mapFollowManualInteractionStart);
    targetMap.on('rotateend', mapFollowManualInteractionEnd);
    targetMap.on('dblclick', mapFollowManualInput);
    mapFollowBoundContainer.addEventListener('touchstart', mapFollowTouchStart, { passive: true });
    mapFollowBoundContainer.addEventListener('touchend', mapFollowTouchEnd, { passive: true });
    mapFollowBoundContainer.addEventListener('touchcancel', mapFollowTouchEnd, { passive: true });
    mapFollowBoundContainer.addEventListener('wheel', mapFollowManualInput, { passive: true });
}

function mapInitialCenter(storedValue, now = Date.now()) {
    try {
        const saved = JSON.parse(storedValue);
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return MAP_DEFAULT_CENTER.slice();
        const coordinates = saved.coordinates;
        const savedAt = saved.savedAt;
        if (!Array.isArray(coordinates) || coordinates.length !== 2
            || !Number.isFinite(savedAt) || savedAt > now || now - savedAt > MAP_LAST_POSITION_MAX_AGE_MS) {
            return MAP_DEFAULT_CENTER.slice();
        }
        const [lat, lon] = coordinates;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)
            || lat < -90 || lat > 90 || lon < -180 || lon > 180) return MAP_DEFAULT_CENTER.slice();
        return [lat, lon];
    } catch (error) {
        return MAP_DEFAULT_CENTER.slice();
    }
}

function mapCenterOnGps() {
    mapFollowClearResumeTimer();
    if (lastLat === null) {
        void gpsRequestLocationActivation();
        toast('Buscando señal GPS...');
        return;
    }
    if (!mapFollowPositionPrecise()) {
        void gpsRequestLocationActivation();
        toast('Buscando una posición GPS más precisa…');
        return;
    }
    mapFollowActivateGps();
}

function initMap() {
    if (typeof L === 'undefined') {
        $('map').innerHTML = '<div style="padding:90px 24px; text-align:center; color:#b0b0b0;">No se pudo cargar el mapa (sin conexión y sin copia guardada). Puedes seguir grabando; el track se guarda igualmente.</div>';
        return;
    }
    const center = mapInitialCenter(localStorage.getItem('mtb_pro_last_pos'));

    const supportsRotation = typeof L.Map.prototype.setBearing === 'function';
    map = L.map('map', {
        zoomControl: false,
        attributionControl: false,
        minZoom: 5,
        maxZoom: MAP_MAX_ZOOM,
        rotate: supportsRotation,
        touchRotate: supportsRotation,
        rotateControl: false
    }).setView(center, 15);
    routeDirectionsAttributionControl = L.control.attribution({ prefix: false }).addTo(map);
    map.on('click', event => { if (typeof routePlannerHandleMapClick === 'function') routePlannerHandleMapClick(event); });
    window.map = map;

    offlineTileLayer = createOfflineTileLayer();
    mapStyleLayers = createMapStyleLayers();
    applyMapStyle();

    savedRouteLayer = L.polyline([], { color: '#29b6f6', weight: 4, dashArray: '5, 5' }).addTo(map);
    lastRidePreviewLayer = L.polyline([], { color: '#168cff', weight: 5, opacity: .95, lineCap: 'round' }).addTo(map);

    mapFollowBindHandlers(map);
    map.on('zoomend', updateMapZoomButtons);
    updateMapZoomButtons();
    setTimeout(() => map.invalidateSize(), 300);

    // WebView puede conservar un tamaño obsoleto al girar o volver de segundo plano.
    const refreshMapViewport = () => {
        if (!map || document.hidden) return;
        requestAnimationFrame(() => {
            if (!map || document.hidden) return;
            map.invalidateSize({ pan: false, debounceMoveend: true });
            if (following && currentPage === 0 && lastLat !== null && lastLon !== null) {
                map.setView([lastLat, lastLon], map.getZoom(), { animate: false });
            }
        });
    };
    window.addEventListener('resize', refreshMapViewport, { passive: true });
    window.addEventListener('orientationchange', () => setTimeout(refreshMapViewport, 250), { passive: true });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) setTimeout(refreshMapViewport, 150);
    });
}

function clearLastRideMapPreview() {
    if (lastRidePreviewLayer) lastRidePreviewLayer.setLatLngs([]);
}

function openLastRideOnMap(route) {
    const lines = route && typeof CommunityRouteGeometry !== 'undefined'
        && typeof CommunityRouteGeometry.rawSegments === 'function'
        ? CommunityRouteGeometry.rawSegments(route.points)
        : [];
    if (!lines.length) {
        goToPage(0);
        toast('Esta salida no contiene un trazado que se pueda mostrar.');
        return;
    }
    if (!map || !lastRidePreviewLayer) {
        goToPage(0);
        toast('No se pudo cargar el mapa para mostrar este recorrido.');
        return;
    }

    mapFollowClearResumeTimer();
    lastRidePreviewLayer.setLatLngs(lines);
    following = false;
    updateCenterBtn();
    goToPage(0);
    setTimeout(() => {
        if (!map || !lastRidePreviewLayer) return;
        map.invalidateSize({ pan: false });
        const bounds = lastRidePreviewLayer.getBounds();
        if (bounds.isValid()) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 });
    }, 180);
}

function setRouteDirectionsAttribution(enabled) {
    if (!routeDirectionsAttributionControl) return;
    if (enabled) routeDirectionsAttributionControl.addAttribution(ROUTE_DIRECTIONS_ATTRIBUTION);
    else routeDirectionsAttributionControl.removeAttribution(ROUTE_DIRECTIONS_ATTRIBUTION);
}

function updateMapZoomButtons() {
    if (!map) return;
    $('btn-map-zoom-in').disabled = map.getZoom() >= map.getMaxZoom();
    $('btn-map-zoom-out').disabled = map.getZoom() <= map.getMinZoom();
}

function updateCenterBtn() {
    const button = $('btn-center');
    button.classList.toggle('active', following);
    button.setAttribute('aria-pressed', String(following));
    const hasGpsFix = lastLat !== null && lastLon !== null;
    const centerIndicator = $('gps-center-indicator');
    if (centerIndicator) centerIndicator.hidden = !(following && hasGpsFix);
    if (userMarker && userMarker.setOpacity) {
        userMarker.setOpacity(following && hasGpsFix ? 0 : 1);
    } else if (userMarker && userMarker.setStyle) {
        const visible = !(following && hasGpsFix);
        userMarker.setStyle({ opacity: visible ? 1 : 0, fillOpacity: visible ? 1 : 0 });
    }
}

$('btn-center').addEventListener('click', mapCenterOnGps);
$('btn-map-zoom-in').addEventListener('click', () => {
    if (!map) return;
    mapFollowManualInteractionStart();
    map.zoomIn();
    mapFollowManualInteractionEnd();
});
$('btn-map-zoom-out').addEventListener('click', () => {
    if (!map) return;
    mapFollowManualInteractionStart();
    map.zoomOut();
    mapFollowManualInteractionEnd();
});

// Alterna entre norte arriba y mapa girado según la dirección de la ruta.
function updateOrientBtn() {
    const btn = $('btn-map-north');
    btn.textContent = mapRotationEnabled ? '➤' : 'N';
    btn.classList.toggle('route', mapRotationEnabled);
    btn.setAttribute('aria-pressed', mapRotationEnabled ? 'true' : 'false');
    btn.title = mapRotationEnabled ? 'Mapa según la dirección de la ruta (pulsa para norte arriba)' : 'Norte arriba (pulsa para seguir la dirección de la ruta)';
}
function setMapRotationMode(enabled) {
    mapRotationEnabled = enabled;
    localStorage.setItem('mtb_pro_map_rotation', enabled ? '1' : '0');
    if (typeof queueCloudPreferencesSync === 'function') queueCloudPreferencesSync();
    const setting = $('setting-map-rotation');
    if (setting) setting.checked = enabled;
    updateOrientBtn();
    if (!map || typeof map.setHeading !== 'function') return;
    map.stop();
    if (!enabled) map.setHeading(0, { ease: 0.2, deadzone: 1 });
    else if (lastHeading !== null) applyMapHeading(lastHeading);
}
$('btn-map-north').addEventListener('click', () => setMapRotationMode(!mapRotationEnabled));
updateOrientBtn();

const largeControlsSetting = $('setting-large-controls');
if (largeControlsSetting) {
    const enabled = localStorage.getItem('mtb_pro_large_controls') === '1';
    document.documentElement.classList.toggle('large-controls', enabled);
    largeControlsSetting.checked = enabled;
    largeControlsSetting.addEventListener('change', () => {
        const isEnabled = largeControlsSetting.checked;
        document.documentElement.classList.toggle('large-controls', isEnabled);
        localStorage.setItem('mtb_pro_large_controls', isEnabled ? '1' : '0');
        if (typeof queueCloudPreferencesSync === 'function') queueCloudPreferencesSync();
    });
}

// ============================================================
