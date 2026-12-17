'use strict';

//  MAPA
// ============================================================
let lastRidePreviewLayer = null;
let routeDirectionsAttributionControl = null;
const ROUTE_DIRECTIONS_ATTRIBUTION = 'Indicaciones: © <a href="https://www.openstreetmap.org/copyright">Colaboradores de OpenStreetMap</a>';

function initMap() {
    if (typeof L === 'undefined') {
        $('map').innerHTML = '<div style="padding:90px 24px; text-align:center; color:#b0b0b0;">No se pudo cargar el mapa (sin conexión y sin copia guardada). Puedes seguir grabando; el track se guarda igualmente.</div>';
        return;
    }
    let center = [13.4125, 103.867];
    try {
        const lp = JSON.parse(localStorage.getItem('mtb_pro_last_pos'));
        if (Array.isArray(lp) && lp.length === 2) {
            const lat = Number(lp[0]), lon = Number(lp[1]);
            if (Number.isFinite(lat) && Number.isFinite(lon)
                && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
                center = [lat, lon];
            }
        }
    } catch (e) {}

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

    // Al arrastrar el mapa se desactiva el seguimiento automático
    map.on('dragstart', () => { following = false; updateCenterBtn(); });
    map.on('rotatestart', () => { following = false; updateCenterBtn(); });
    map.getContainer().addEventListener('touchstart', event => {
        if (event.touches.length >= 2) {
            following = false;
            updateCenterBtn();
        }
    }, { passive: true });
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
    $('btn-center').classList.toggle('active', following);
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

$('btn-center').addEventListener('click', () => {
    if (lastLat === null) { void gpsRequestLocationActivation(); toast('Buscando señal GPS...'); return; }
    const recenterLimit = typeof GPS_RECENTER_ACCURACY_M === 'number' ? GPS_RECENTER_ACCURACY_M : 100;
    if (!Number.isFinite(lastAccuracy) || lastAccuracy < 0 || lastAccuracy > recenterLimit) {
        void gpsRequestLocationActivation();
        toast('Buscando una posición GPS más precisa…');
        return;
    }
    following = true;
    updateCenterBtn();
    if (map) {
        map.setView([lastLat, lastLon], Math.max(map.getZoom(), 16));
        if (lastHeading !== null) applyMapHeading(lastHeading);
    }
});
$('btn-map-zoom-in').addEventListener('click', () => {
    if (!map) return;
    following = false;
    updateCenterBtn();
    map.zoomIn();
});
$('btn-map-zoom-out').addEventListener('click', () => {
    if (!map) return;
    following = false;
    updateCenterBtn();
    map.zoomOut();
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
