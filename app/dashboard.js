'use strict';

const BATTERY_GUIDANCE_KEY = 'senda-mtb-battery-guidance-v1';

async function dashboardMaybeShowBatteryGuidance() {
    const capacitor = typeof window !== 'undefined' ? window.Capacitor : null;
    if (!capacitor || typeof capacitor.getPlatform !== 'function'
        || capacitor.getPlatform() !== 'android') return false;

    try {
        if (localStorage.getItem(BATTERY_GUIDANCE_KEY) === 'shown') return false;
    } catch (error) {
        console.error('No se pudo comprobar si ya se mostró el aviso de batería:', error);
    }

    let openSettings;
    try {
        openSettings = await modal({
            title: 'Grabación con pantalla apagada',
            message: 'Android puede limitar SENDA MTB en segundo plano. Para reducir el riesgo de interrupciones, abre los ajustes de la aplicación y busca Batería. Activa «Permitir actividad en segundo plano» o elige «Sin restricciones» si aparece. El nombre varía según el dispositivo; esta opción puede aumentar el consumo y no garantiza que Android mantenga la grabación.',
            ok: 'Abrir ajustes de SENDA MTB',
            cancel: 'Ahora no'
        });
    } catch (error) {
        console.error('No se pudo mostrar el aviso de batería:', error);
        return false;
    }

    try {
        localStorage.setItem(BATTERY_GUIDANCE_KEY, 'shown');
    } catch (error) {
        console.error('No se pudo recordar el aviso de batería:', error);
    }
    if (openSettings !== true) return false;

    try {
        const plugin = capacitor.Plugins && capacitor.Plugins.LocationSettings;
        if (!plugin || typeof plugin.openAppSettings !== 'function') {
            throw new Error('El plugin de ajustes de Android no está disponible.');
        }
        await plugin.openAppSettings();
        return true;
    } catch (error) {
        console.error('No se pudieron abrir los ajustes de batería:', error);
        toast('No se pudieron abrir los ajustes. Ve a Ajustes > Aplicaciones > SENDA MTB > Batería.', 7000);
        return false;
    }
}

function dashboardUpdateGreeting() {
    const greeting = $('home-greeting');
    if (greeting) {
        // dashboard.js se carga antes que cloud.js: si Cloud aún no existe se lee el apodo guardado.
        // cloud.js vuelve a pintar el saludo al cargar y al cambiar la sesión.
        const stored = typeof Cloud !== 'undefined' ? Cloud.nickname : localStorage.getItem('mtb_pro_nickname');
        const nickname = String(stored || '').trim();
        greeting.textContent = `¡Hola, ${nickname || 'Biker'}!`;
    }

    const avatar = $('home-avatar');
    const avatarImage = $('home-avatar-image');
    const placeholder = $('home-avatar-placeholder');
    if (avatar && avatarImage && placeholder) {
        const avatarUrl = typeof getAccountAvatarUrl === 'function' ? getAccountAvatarUrl() : '';
        avatar.hidden = !avatarUrl;
        placeholder.hidden = Boolean(avatarUrl);
        if (avatarUrl) avatarImage.src = avatarUrl;
        else avatarImage.removeAttribute('src');
    }
    if (typeof profileRender === 'function') profileRender();
}

function dashboardInitAvatarViewer() {
    const trigger = $('home-avatar');
    const source = $('home-avatar-image');
    const dialog = $('home-avatar-dialog');
    const preview = $('home-avatar-dialog-image');
    const closeButton = $('home-avatar-dialog-close');
    if (!trigger || !source || !dialog || !preview || !closeButton) return;

    trigger.addEventListener('click', () => {
        if (trigger.hidden || !source.src || dialog.open) return;
        preview.src = source.src;
        dialog.showModal();
    });
    preview.addEventListener('click', () => dialog.close());
    closeButton.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
        if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => preview.removeAttribute('src'));
}

function dashboardUpdateNav(page = currentPage) {
    const navPage = page === 6 ? 0 : page;
    document.querySelectorAll('.sidebar-link[data-page]').forEach(button => {
        const pageMatches = Number(button.dataset.page) === navPage;
        const slideMatches = button.dataset.statsSlide === undefined
            || Number(button.dataset.statsSlide) === activeStatsSlide;
        button.classList.toggle('active', pageMatches && slideMatches);
    });
    document.querySelectorAll('.mobile-nav .nav-btn[data-page]').forEach(button => {
        button.classList.toggle('active', Number(button.dataset.page) === navPage);
    });
}

function dashboardUpdateGpsStatus() {
    const status = $('dashboard-gps-status');
    const accuracy = typeof lastGpsFixAccuracy !== 'undefined'
        ? (Number.isFinite(lastGpsFixAccuracy) ? Number(lastGpsFixAccuracy) : null)
        : Number(typeof lastAccuracy !== 'undefined' ? lastAccuracy : null);
    const locationDisabled = typeof gpsLocationServiceDisabled !== 'undefined' && gpsLocationServiceDisabled;
    const staleAfterMs = typeof GPS_SIGNAL_STALE_MS === 'number' ? GPS_SIGNAL_STALE_MS : 15000;
    const positionTimestamp = typeof lastGpsFixAt !== 'undefined' && Number.isFinite(lastGpsFixAt) && lastGpsFixAt > 0
        ? lastGpsFixAt
        : (typeof lastPositionAt !== 'undefined' ? lastPositionAt : 0);
    const positionIsStale = firstFix && typeof positionTimestamp === 'number' && Number.isFinite(positionTimestamp)
        && positionTimestamp > 0 && Date.now() - positionTimestamp > staleAfterMs;
    const locationUnavailable = (typeof gpsLocationUnavailable !== 'undefined' && gpsLocationUnavailable)
        || positionIsStale;
    const quality = !firstFix || positionIsStale || !Number.isFinite(accuracy) || accuracy < 0
        ? 0
        : accuracy <= 5 ? 4
            : accuracy <= 10 ? 3
                : accuracy <= 20 ? 2 : 1;
    const labels = ['Buscando', 'Débil', 'Aceptable', 'Buena', 'Excelente'];
    const mapStatus = $('map-live-gps');
    if (mapStatus) {
        mapStatus.setAttribute('data-gps-quality', String(quality));
        mapStatus.setAttribute('data-location-disabled', String(locationDisabled));
        mapStatus.setAttribute('data-location-unavailable', String(locationUnavailable));
        const mapStatusLabel = mapStatus.querySelector('[data-gps-status-label]');
        if (mapStatusLabel) {
            mapStatusLabel.textContent = locationDisabled
                ? (typeof gpsLocationSettingsResolutionAvailable !== 'undefined'
                    && !gpsLocationSettingsResolutionAvailable ? 'Ajustes GPS' : 'Activar GPS')
                : locationUnavailable ? 'Sin señal' : 'GPS';
        }
        mapStatus.setAttribute('aria-label', locationDisabled
            ? 'GPS desactivado. Toca para activarlo.'
            : locationUnavailable
                ? 'Sin señal GPS. Toca para comprobar y reintentar.'
                : `Calidad GPS: ${labels[quality]}. Toca para actualizar.`);
    }
    if (!status) return;
    const bars = Array.from({ length: 4 }, (_, index) =>
        `<i${index < quality ? ' class="active"' : ''}></i>`
    ).join('');
    status.classList.toggle('ready', quality > 0);
    status.setAttribute('data-gps-quality', String(quality));
    const statusLabel = locationDisabled ? 'Desactivado' : locationUnavailable ? 'Sin señal' : labels[quality];
    status.setAttribute('aria-label', locationDisabled
        ? 'GPS desactivado'
        : locationUnavailable ? 'GPS sin señal' : `Calidad GPS: ${labels[quality]}${quality ? `, ${quality} de 4 barras` : ''}`);
    status.innerHTML = `<span class="gps-signal-bars" aria-hidden="true">${bars}</span><span>GPS<span class="gps-status-detail"> · ${statusLabel}</span></span>`;
    if (typeof appStateUpdate === 'function') appStateUpdate({ gpsStatusUpdatedAt: Date.now() });
}

function dashboardUpdateNetworkStatus() {
    const mapNetworkStatus = $('map-network-status');
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (mapNetworkStatus) {
        mapNetworkStatus.hidden = online;
        mapNetworkStatus.textContent = online ? '' : 'Sin conexión · usa mapas descargados';
        mapNetworkStatus.setAttribute('aria-label', online
            ? 'El dispositivo tiene conexión de red.'
            : 'El dispositivo no tiene conexión. Usa mapas descargados para consultar el mapa.');
    }
    if (!navigator.onLine) {
        dashboardCancelServerHealthRequest();
        dashboardSetServerStatus('offline');
    }

    if (typeof renderProfileManualSyncButton === 'function') renderProfileManualSyncButton();
}

function dashboardSetServerStatus(state, server) {
    if (server && typeof Cloud !== 'undefined') {
        try {
            if (Cloud.server !== server) return;
        } catch (error) {
            return;
        }
    }
    const indicator = $('acc-server-status');
    const status = {
        checking: ['Comprobando…', 'Estado del servidor: comprobando'],
        connected: ['Conectado', 'Estado del servidor: conectado'],
        offline: ['Sin conexión', 'Estado del servidor: sin conexión']
    }[state];
    if (!status) return;

    if (indicator) {
        indicator.classList.toggle('connected', state === 'connected');
        indicator.classList.toggle('offline', state === 'offline');
        indicator.setAttribute('aria-label', status[1]);
        indicator.title = status[1];
        const label = indicator.querySelector('span');
        if (label) label.textContent = status[0];
    }
    if (typeof appStateUpdate === 'function') appStateUpdate({ serverStatus: state });
}

let dashboardServerHealthCheckId = 0;
let dashboardServerHealthRequest = null;
let dashboardServerHealthPoll = null;
const DASHBOARD_SERVER_HEALTH_INTERVAL_MS = 120000;

function dashboardCancelServerHealthRequest() {
    const request = dashboardServerHealthRequest;
    if (!request) return;
    dashboardServerHealthRequest = null;
    dashboardServerHealthCheckId++;
    clearTimeout(request.timeout);
    request.controller.abort();
}

async function dashboardCheckServerStatus() {
    if (typeof Cloud === 'undefined') return false;
    if (!navigator.onLine) {
        dashboardCancelServerHealthRequest();
        dashboardSetServerStatus('offline');
        return false;
    }

    let server;
    try { server = Cloud.server; }
    catch (error) {
        dashboardCancelServerHealthRequest();
        dashboardSetServerStatus('offline');
        return false;
    }
    if (!server) {
        dashboardCancelServerHealthRequest();
        dashboardSetServerStatus('offline');
        return false;
    }

    if (dashboardServerHealthRequest && dashboardServerHealthRequest.server === server) {
        return dashboardServerHealthRequest.promise;
    }
    dashboardCancelServerHealthRequest();

    const checkId = ++dashboardServerHealthCheckId;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const request = { server, controller, timeout, promise: null };
    dashboardServerHealthRequest = request;
    request.promise = (async () => {
        try {
            const response = await fetch(`${server}/api/health`, {
                method: 'GET',
                signal: controller.signal,
                credentials: 'omit',
                cache: 'no-store',
                redirect: 'error'
            });
            if (checkId !== dashboardServerHealthCheckId
                || dashboardServerHealthRequest !== request || Cloud.server !== server) return false;
            dashboardSetServerStatus(response.ok ? 'connected' : 'offline', server);
            return response.ok;
        } catch (error) {
            if (checkId !== dashboardServerHealthCheckId || dashboardServerHealthRequest !== request) return false;
            try {
                if (Cloud.server !== server) return false;
            } catch (serverError) {
                // The configured server is invalid; show the same unavailable state.
            }
            dashboardSetServerStatus('offline');
            return false;
        } finally {
            clearTimeout(request.timeout);
            if (dashboardServerHealthRequest === request) dashboardServerHealthRequest = null;
        }
    })();
    return request.promise;
}

function dashboardStartServerStatusUpdates() {
    if (dashboardServerHealthPoll !== null) return;
    dashboardSetServerStatus('checking');
    void dashboardCheckServerStatus();
    dashboardServerHealthPoll = setInterval(() => {
        if (document.visibilityState === 'visible') void dashboardCheckServerStatus();
    }, DASHBOARD_SERVER_HEALTH_INTERVAL_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void dashboardCheckServerStatus();
    });
}

function dashboardLatestRecordedRoute() {
    return (Array.isArray(savedRoutes) ? savedRoutes : [])
        .filter(route => route && (route.kind === 'recorded' || !route.kind))
        .sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0))[0] || null;
}

let dashboardTerrainMap = null;
let dashboardMapPreviewGeneration = 0;
let dashboardMapPreviewLoadHandle = null;
let dashboardMapPreviewLoadHandleType = '';

function dashboardCancelMapLibrePreviewLoad() {
    if (dashboardMapPreviewLoadHandle === null) return;
    if (dashboardMapPreviewLoadHandleType === 'idle'
        && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(dashboardMapPreviewLoadHandle);
    } else {
        clearTimeout(dashboardMapPreviewLoadHandle);
    }
    dashboardMapPreviewLoadHandle = null;
    dashboardMapPreviewLoadHandleType = '';
}

function dashboardDisposeMapPreview() {
    dashboardMapPreviewGeneration++;
    dashboardCancelMapLibrePreviewLoad();
    if (dashboardTerrainMap) {
        dashboardTerrainMap.remove();
        dashboardTerrainMap = null;
    }
    const container = $('home-map');
    if (!container) return;
    container.replaceChildren();
    container.dataset.previewKey = '';
}

function dashboardScheduleMapLibrePreview(routeKey) {
    if (typeof loadAppLibrary !== 'function') {
        console.error('No está disponible el cargador de MapLibre.');
        return;
    }
    const generation = dashboardMapPreviewGeneration;
    const load = () => {
        dashboardMapPreviewLoadHandle = null;
        dashboardMapPreviewLoadHandleType = '';
        if (generation !== dashboardMapPreviewGeneration
            || (typeof currentPage !== 'undefined' && currentPage !== 5)
            || !navigator.onLine) return;
        void loadAppLibrary('maplibre').then(() => {
            if (generation !== dashboardMapPreviewGeneration
                || (typeof currentPage !== 'undefined' && currentPage !== 5)
                || !navigator.onLine) return;
            const latest = dashboardLatestRecordedRoute();
            const latestKey = latest && typeof routeReliefKey === 'function'
                ? routeReliefKey(latest)
                : latest ? [latest.id, latest.points && latest.points.length].join('|') : 'empty';
            if (latestKey === routeKey) dashboardRenderMapPreview(latest);
        }).catch(error => {
            console.warn('No se pudo cargar MapLibre para la vista de la última ruta:', error);
        });
    };
    if (typeof window.requestIdleCallback === 'function') {
        dashboardMapPreviewLoadHandleType = 'idle';
        dashboardMapPreviewLoadHandle = window.requestIdleCallback(load, { timeout: 2000 });
    } else {
        dashboardMapPreviewLoadHandleType = 'timeout';
        dashboardMapPreviewLoadHandle = window.setTimeout(load, 250);
    }
}

function dashboardTerrainRouteSegments(route) {
    const points = Array.isArray(route && route.points) ? route.points : [];
    const segments = [];
    let segment = [];
    let lastPoint = null;
    let segmentIndex = 0;
    const finish = () => {
        if (lastPoint && segment.length && segment[segment.length - 1] !== lastPoint) {
            segment.push(lastPoint);
        }
        if (segment.length > 1) segments.push(segment);
        segment = [];
        lastPoint = null;
        segmentIndex = 0;
    };
    const step = Math.max(1, Math.ceil(points.length / 1800));
    points.forEach(point => {
        if (!Array.isArray(point) || point[0] == null || point[1] == null
            || !Number.isFinite(Number(point[0])) || !Number.isFinite(Number(point[1]))
            || Math.abs(Number(point[0])) > 90 || Math.abs(Number(point[1])) > 180) {
            finish();
            return;
        }
        if (point[5] === 1) finish();
        const coordinate = [Number(point[1]), Number(point[0])];
        lastPoint = coordinate;
        if (segmentIndex % step === 0) segment.push(coordinate);
        segmentIndex++;
    });
    finish();
    return segments;
}
function dashboardCreateTerrainMap(route, container) {
    if (!window.maplibregl || !navigator.onLine) return false;
    const segments = dashboardTerrainRouteSegments(route);
    if (!segments.length) return false;

    const coordinates = segments.flat();
    let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (let i = 0; i < coordinates.length; i++) {
        const lng = coordinates[i][0], lat = coordinates[i][1];
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
    }
    const middle = coordinates[Math.floor(coordinates.length / 2)];
    const mapElement = document.createElement('div');
    mapElement.className = 'dashboard-terrain-map';
    mapElement.setAttribute('role', 'img');
    mapElement.setAttribute('aria-label', `Mapa satélite de la ruta ${routeNameWithoutActivity(route) || 'reciente'}`);
    container.replaceChildren(mapElement);

    const style = {
        version: 8,
        sources: {
            satellite: {
                type: 'raster',
                tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
                tileSize: 256,
                maxzoom: 19,
                attribution: 'Tiles &copy; <a href="https://www.esri.com/">Esri</a>, Vantor, Earthstar Geographics, and the GIS User Community'
            },
            terrain: {
                type: 'raster-dem',
                tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
                tileSize: 512,
                encoding: 'terrarium',
                maxzoom: 17,
                attribution: '&copy; <a href="https://mapterhorn.com/attribution">Mapterhorn</a>'
            }
        },
        layers: [{ id: 'satellite-imagery', type: 'raster', source: 'satellite' }],
        terrain: { source: 'terrain', exaggeration: 1.35 }
    };

    let map;
    try {
        map = new window.maplibregl.Map({
            container: mapElement,
            style,
            center: middle,
            zoom: 13,
            pitch: 64,
            bearing: 0,
            maxPitch: 78,
            attributionControl: true,
            dragRotate: true,
            scrollZoom: false,
            doubleClickZoom: false,
            cooperativeGestures: true
        });
    } catch (error) {
        console.warn('[Última ruta] no se pudo iniciar el mapa 3D:', error);
        container.replaceChildren();
        return false;
    }
    dashboardTerrainMap = map;
    map.once('load', () => {
        if (dashboardTerrainMap !== map || !map.getContainer().isConnected) return;
        const routeGeometry = segments.length === 1
            ? { type: 'LineString', coordinates: segments[0] }
            : { type: 'MultiLineString', coordinates: segments };
        map.addSource('latest-route', {
            type: 'geojson',
            data: { type: 'Feature', properties: {}, geometry: routeGeometry }
        });
        map.addLayer({
            id: 'latest-route-outline', type: 'line', source: 'latest-route',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#14202a', 'line-width': 8, 'line-opacity': 0.85 }
        });
        map.addLayer({
            id: 'latest-route-line', type: 'line', source: 'latest-route',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#ffe84a', 'line-width': 4, 'line-opacity': 1 }
        });
        map.addSource('latest-route-points', {
            type: 'geojson',
            data: {
                type: 'FeatureCollection',
                features: [
                    { type: 'Feature', properties: { kind: 'start' }, geometry: { type: 'Point', coordinates: segments[0][0] } },
                    { type: 'Feature', properties: { kind: 'end' }, geometry: { type: 'Point', coordinates: segments[segments.length - 1].slice(-1)[0] } }
                ]
            }
        });
        map.addLayer({
            id: 'latest-route-markers', type: 'circle', source: 'latest-route-points',
            paint: {
                'circle-radius': 5,
                'circle-color': ['match', ['get', 'kind'], 'start', '#ffffff', '#ffe84a'],
                'circle-stroke-color': '#17202a',
                'circle-stroke-width': 2
            }
        });
        const lngPad = Math.max((maxLng - minLng) * 0.08, 0.00015);
        const latPad = Math.max((maxLat - minLat) * 0.08, 0.00015);
        map.fitBounds(
            new window.maplibregl.LngLatBounds([minLng - lngPad, minLat - latPad], [maxLng + lngPad, maxLat + latPad]),
            { padding: { top: 36, right: 32, bottom: 38, left: 32 }, maxZoom: 16.5, pitch: 64, duration: 0 }
        );
        map.resize();
    });
    map.on('error', event => {
        if (event && event.error) console.warn('[Última ruta] error de mapa 3D:', event.error.message || event.error);
    });
    return true;
}

function dashboardRenderMapPreview(route) {
    const container = $('home-map');
    if (!container) return;
    if (typeof currentPage !== 'undefined' && currentPage !== 5) {
        if (dashboardTerrainMap || container.firstChild) dashboardDisposeMapPreview();
        return;
    }
    container.dataset.routeAvailable = route ? 'true' : 'false';
    container.tabIndex = route ? 0 : -1;
    container.setAttribute('role', 'region');
    container.setAttribute('aria-label', route
        ? `Vista previa del recorrido: ${routeNameWithoutActivity(route) || 'última ruta'}`
        : 'Vista previa: todavía no hay recorridos guardados');
    const routeKey = route && typeof routeReliefKey === 'function'
        ? routeReliefKey(route)
        : route ? [route.id, route.points && route.points.length].join('|') : 'empty';
    const shouldLoadTerrain = Boolean(route && navigator.onLine);
    const useTerrainMap = Boolean(shouldLoadTerrain && window.maplibregl);
    const key = `${routeKey}|${useTerrainMap ? 'satellite-3d' : shouldLoadTerrain ? 'satellite-loading' : 'local-preview'}`;
    if (container.dataset.previewKey === key) return;
    dashboardCancelMapLibrePreviewLoad();
    dashboardMapPreviewGeneration++;
    container.dataset.previewKey = key;
    if (dashboardTerrainMap) {
        dashboardTerrainMap.remove();
        dashboardTerrainMap = null;
    }
    if (useTerrainMap && dashboardCreateTerrainMap(route, container)) return;
    const preview = route && typeof createRouteCardMap === 'function'
        ? createRouteCardMap(route)
        : null;
    if (preview) {
        container.replaceChildren(preview);
        if (shouldLoadTerrain) dashboardScheduleMapLibrePreview(routeKey);
        return;
    }

    const empty = document.createElement('div');
    empty.className = 'home-map-empty';
    const title = document.createElement('strong');
    title.textContent = route ? 'Recorrido no disponible' : 'Aún no hay recorridos';
    const message = document.createElement('span');
    message.textContent = route
        ? 'Esta salida no contiene un trazado que se pueda mostrar.'
        : 'Tu último recorrido aparecerá aquí cuando guardes una salida.';
    empty.append(title, message);
    container.replaceChildren(empty);
    if (shouldLoadTerrain) dashboardScheduleMapLibrePreview(routeKey);
}

function dashboardLastRideAgo(startedAt) {
    const started = new Date(startedAt || 0);
    if (!startedAt || Number.isNaN(started.getTime())) return 'Última salida';
    const today = new Date();
    const dayStart = date => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((dayStart(today) - dayStart(started)) / 86400000);
    if (days <= 0) return 'Última salida hoy';
    if (days === 1) return 'Última salida ayer';
    if (days < 30) return `Última salida hace ${days} días`;
    return `Última salida el ${started.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}`;
}

function dashboardUpdateLastRide(latest = dashboardLatestRecordedRoute()) {
    const line = $('home-last-ride');
    if (!line) return;
    if (!latest) {
        line.textContent = 'Tu primera salida aparecerá aquí.';
        return;
    }
    const distance = Number(latest.distanceKm);
    const ascent = typeof routeAscentMeters === 'function'
        ? routeAscentMeters(latest) : Number(latest.elevationGain);
    const parts = [document.createTextNode(dashboardLastRideAgo(latest.startedAt))];
    if (Number.isFinite(distance) && distance > 0) {
        const strong = document.createElement('strong');
        strong.textContent = `${distance.toLocaleString('es-ES', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} km`;
        parts.push(document.createTextNode(' · '), strong);
    }
    if (Number.isFinite(ascent) && ascent > 0) parts.push(document.createTextNode(` · +${Math.round(ascent)} m`));
    line.replaceChildren(...parts);
}

function dashboardUpdateLatestRouteMetrics(route) {
    const metrics = $('home-latest-route-metrics');
    if (!metrics) return;
    metrics.hidden = !route;
    if (!route) return;

    const analysis = typeof statsAnalyzeRoute === 'function' ? statsAnalyzeRoute(route) : null;
    const movingTimeSec = analysis && Number.isFinite(analysis.movingTimeSec)
        ? analysis.movingTimeSec
        : Number(route.movingTimeSec) || 0;
    const distanceKm = analysis && Number.isFinite(analysis.distanceKm)
        ? analysis.distanceKm
        : Number(route.distanceKm) || 0;
    const correction = typeof routeElevationCorrection === 'function'
        ? routeElevationCorrection(route) : null;
    const hasAscent = correction ? true : analysis
        ? analysis.ascentAvailable && Number.isFinite(analysis.ascentM)
        : route.elevationGain != null && Number.isFinite(Number(route.elevationGain));
    const ascent = correction ? correction.ascentM
        : hasAscent ? (analysis ? analysis.ascentM : Number(route.elevationGain)) : null;
    const recordedHeartRate = Number(route.hrAvg);
    const averageHeartRate = analysis && Number.isFinite(analysis.averageHr)
        ? analysis.averageHr
        : route.hrAvg != null && Number.isFinite(recordedHeartRate) && recordedHeartRate > 0
            ? recordedHeartRate
            : null;
    const update = (id, value) => {
        const element = $(id);
        if (element) element.textContent = value;
    };

    update('home-latest-route-distance', Number.isFinite(distanceKm) && distanceKm > 0
        ? `${distanceKm.toFixed(1)} km`
        : '— km');
    update('home-latest-route-ascent', Number.isFinite(ascent)
        ? `+${Math.round(ascent)} m`
        : '— m');
    update('home-latest-route-heart-rate', Number.isFinite(averageHeartRate)
        ? `${Math.round(averageHeartRate)} ppm`
        : '— ppm');
    update('home-latest-route-time', movingTimeSec > 0 ? fmtDur(movingTimeSec) : '—');

    const timeLabel = $('home-latest-route-time-label');
    if (timeLabel) {
        const estimated = Boolean(analysis && analysis.movingTimeEstimated && movingTimeSec > 0);
        timeLabel.textContent = estimated ? 'Tiempo (est.)' : 'Tiempo';
        timeLabel.title = estimated ? 'Tiempo en movimiento estimado' : 'Tiempo en movimiento';
    }
}

function dashboardRender() {
    dashboardUpdateGreeting();
    const latest = dashboardLatestRecordedRoute();
    dashboardUpdateLastRide(latest);
    dashboardUpdateLatestRouteMetrics(latest);
    const routeCount = Array.isArray(savedRoutes) ? savedRoutes.length : 0;
    const count = $('home-routes-count');
    if (count) count.textContent = `${routeCount} ${routeCount === 1 ? 'ruta guardada' : 'rutas guardadas'}`;
    const mapLabel = $('home-map-label');
    if (mapLabel) mapLabel.textContent = latest
        ? `Última ruta · ${routeNameWithoutActivity(latest) || 'MTB'}`
        : 'Sin recorridos realizados';
    dashboardRenderMapPreview(latest);
    dashboardUpdateGpsStatus();
    dashboardUpdateNetworkStatus();
}

async function dashboardOpenLatestRouteDetail() {
    const latest = dashboardLatestRecordedRoute();
    if (!latest) return;
    const opened = await openSavedRouteDetail(latest, {
        viewOnly: true,
        onBack: () => closeCommunityDialog()
    });
    if (opened) dashboardDisposeMapPreview();
}

const homeRoutePreview = $('home-map');
if (homeRoutePreview) {
    let previewPointerStart = null;
    let previewDragged = false;
    homeRoutePreview.addEventListener('pointerdown', event => {
        previewPointerStart = [event.clientX, event.clientY];
        previewDragged = false;
    }, { passive: true });
    homeRoutePreview.addEventListener('pointermove', event => {
        if (!previewPointerStart) return;
        if (Math.hypot(event.clientX - previewPointerStart[0], event.clientY - previewPointerStart[1]) > 8) {
            previewDragged = true;
        }
    }, { passive: true });
    homeRoutePreview.addEventListener('pointerup', () => {
        previewPointerStart = null;
        if (previewDragged) window.setTimeout(() => { previewDragged = false; }, 0);
    }, { passive: true });
    homeRoutePreview.addEventListener('click', event => {
        if (event.target.closest('.maplibregl-control-container')) return;
        if (previewDragged || event.target.closest('button,a,input,select')) return;
        const latest = dashboardLatestRecordedRoute();
        if (latest) dashboardOpenLatestRouteDetail();
    });
    homeRoutePreview.addEventListener('keydown', event => {
        if ((event.key !== 'Enter' && event.key !== ' ') || event.target !== homeRoutePreview) return;
        event.preventDefault();
        const latest = dashboardLatestRecordedRoute();
        if (latest) dashboardOpenLatestRouteDetail();
    });
}

document.addEventListener('click', event => {
    const button = event.target.closest('[data-page]');
    if (!button) return;
    event.preventDefault();
    const page = Number(button.dataset.page);
    if (!Number.isInteger(page)) return;
    goToPage(page, { resetScroll: button.classList.contains('nav-btn') });
    if (button.dataset.statsSlide !== undefined) setStatsSlide(Number(button.dataset.statsSlide));
});

document.querySelectorAll('[data-recording]').forEach(button => {
    button.addEventListener('click', () => {
        goToPage(0);
        window.setTimeout(() => $('btn-start')?.click(), 80);
    });
});

dashboardInitAvatarViewer();
dashboardUpdateNav(currentPage);
document.addEventListener('DOMContentLoaded', dashboardMaybeShowBatteryGuidance, { once: true });
document.addEventListener('DOMContentLoaded', dashboardUpdateGreeting, { once: true });
document.addEventListener('DOMContentLoaded', dashboardUpdateNetworkStatus, { once: true });
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') dashboardDisposeMapPreview();
    else if (currentPage === 5) dashboardRenderMapPreview(dashboardLatestRecordedRoute());
});
window.addEventListener('online', () => {
    dashboardUpdateNetworkStatus();
    void dashboardCheckServerStatus();
    dashboardRenderMapPreview(dashboardLatestRecordedRoute());
});
window.addEventListener('offline', () => {
    dashboardUpdateNetworkStatus();
    void dashboardCheckServerStatus();
    dashboardRenderMapPreview(dashboardLatestRecordedRoute());
});
