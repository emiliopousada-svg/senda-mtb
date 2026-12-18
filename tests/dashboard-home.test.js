'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const dashboardSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'dashboard.js'), 'utf8');

function dashboardContext(nickname, avatarUrl = '', homeRoutePreview = null, nativeOptions = {}) {
    const documentListeners = new Map();
    const windowListeners = new Map();
    const intervalCallbacks = [];
    const batteryStorage = nativeOptions.storage || new Map();
    const batteryModalCalls = [];
    const batterySettingsCalls = [];
    const batteryToasts = [];
    const batteryErrors = [];
    const greeting = { textContent: '' };
    const avatar = {
        hidden: true,
        listeners: {},
        addEventListener(name, listener) { this.listeners[name] = listener; }
    };
    const avatarImage = {
        src: '',
        removeAttribute(name) { if (name === 'src') this.src = ''; }
    };
    const avatarPlaceholder = { hidden: false };
    const avatarPreview = {
        src: '',
        listeners: {},
        addEventListener(name, listener) { this.listeners[name] = listener; },
        removeAttribute(name) { if (name === 'src') this.src = ''; }
    };
    const avatarDialog = {
        open: false,
        listeners: {},
        addEventListener(name, listener) { this.listeners[name] = listener; },
        showModal() { this.open = true; },
        close() {
            this.open = false;
            this.listeners.close();
        }
    };
    const avatarCloseButton = {
        listeners: {},
        addEventListener(name, listener) { this.listeners[name] = listener; }
    };
    const gps = {
        attributes: {},
        classList: { toggle() {} },
        setAttribute(name, value) { this.attributes[name] = value; },
        innerHTML: ''
    };
    const mapGps = {
        attributes: {},
        label: { textContent: '' },
        setAttribute(name, value) { this.attributes[name] = value; },
        querySelector(selector) { return selector === '[data-gps-status-label]' ? this.label : null; }
    };
    const network = {
        classes: {},
        classList: { toggle(name, active) { network.classes[name] = active; } },
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        innerHTML: ''
    };
    const accountIndicator = {
        classes: {},
        classList: { toggle(name, active) { accountIndicator.classes[name] = active; } },
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        label: { textContent: 'Servidor' },
        querySelector(selector) { return selector === 'span' ? this.label : null; },
        title: ''
    };
    const locationSettingsPlugin = {
        async openAppSettings() {
            batterySettingsCalls.push(true);
        }
    };
    const capacitor = nativeOptions.platform ? {
        getPlatform: () => nativeOptions.platform,
        Plugins: nativeOptions.settingsPluginAvailable === false
            ? {}
            : { LocationSettings: locationSettingsPlugin }
    } : undefined;
    const context = vm.createContext({
        Cloud: { nickname, server: 'https://server.example' },
        savedRoutes: [],
        getAccountAvatarUrl: () => avatarUrl,
        currentPage: 5,
        activeStatsSlide: 0,
        firstFix: false,
        lastAccuracy: null,
        MAX_ACC_M: 30,
        navigator: { onLine: true },
        AbortController,
        setTimeout,
        clearTimeout,
        window: { addEventListener() {}, Capacitor: capacitor },
        localStorage: {
            getItem(key) { return batteryStorage.has(key) ? batteryStorage.get(key) : null; },
            setItem(key, value) { batteryStorage.set(key, String(value)); }
        },
        modal: async options => {
            batteryModalCalls.push(options);
            if (nativeOptions.modalRejectCount > 0) {
                nativeOptions.modalRejectCount--;
                throw new Error('modal presentation failed');
            }
            return nativeOptions.modalResult === true;
        },
        toast: message => batteryToasts.push(message),
        console: { error: (...args) => batteryErrors.push(args) },
        document: {
            visibilityState: 'visible',
            addEventListener(name, listener) {
                if (!documentListeners.has(name)) documentListeners.set(name, []);
                documentListeners.get(name).push(listener);
            },
            querySelectorAll() { return []; }
        },
        $(id) {
            if (id === 'home-greeting') return greeting;
            if (id === 'home-avatar') return avatar;
            if (id === 'home-avatar-image') return avatarImage;
            if (id === 'home-avatar-placeholder') return avatarPlaceholder;
            if (id === 'home-avatar-dialog') return avatarDialog;
            if (id === 'home-avatar-dialog-image') return avatarPreview;
            if (id === 'home-avatar-dialog-close') return avatarCloseButton;
            if (id === 'dashboard-gps-status') return gps;
            if (id === 'map-live-gps') return mapGps;
            if (id === 'dashboard-network-status') return network;
            if (id === 'acc-server-status') return accountIndicator;
            if (id === 'home-map') return homeRoutePreview;
            return null;
        }
    });
    context.window.addEventListener = (name, listener) => {
        if (!windowListeners.has(name)) windowListeners.set(name, []);
        windowListeners.get(name).push(listener);
    };
    context.setInterval = (callback, delay) => {
        intervalCallbacks.push({ callback, delay });
        return intervalCallbacks.length;
    };
    vm.runInContext(dashboardSource, context);
    const domReadyResults = [];
    for (const callback of documentListeners.get('DOMContentLoaded') || []) {
        domReadyResults.push(callback());
    }
    return {
        context, greeting, avatar, avatarImage, avatarPlaceholder, avatarPreview,
        avatarDialog, avatarCloseButton, gps, mapGps, network, accountIndicator,
        documentListeners, windowListeners, intervalCallbacks, domReadyResults,
        batteryStorage, batteryModalCalls, batterySettingsCalls, batteryToasts, batteryErrors
    };
}

test('Android first launch explains background battery settings and opens app settings on request', async () => {
    const {
        context, domReadyResults, batteryStorage, batteryModalCalls, batterySettingsCalls
    } = dashboardContext('TrailRider', '', null, { platform: 'android', modalResult: true });
    await Promise.all(domReadyResults);

    assert.equal(batteryModalCalls.length, 1);
    assert.equal(batteryModalCalls[0].title, 'Grabación con pantalla apagada');
    assert.match(batteryModalCalls[0].message, /Permitir actividad en segundo plano/);
    assert.match(batteryModalCalls[0].message, /no garantiza/);
    assert.equal(batteryModalCalls[0].ok, 'Abrir ajustes de SENDA MTB');
    assert.equal(batteryStorage.get('senda-mtb-battery-guidance-v1'), 'shown');
    assert.equal(batterySettingsCalls.length, 1);

    await context.dashboardMaybeShowBatteryGuidance();
    assert.equal(batteryModalCalls.length, 1);
    assert.equal(batterySettingsCalls.length, 1);
});

test('Android first-launch battery guidance can be dismissed without opening settings', async () => {
    const { domReadyResults, batteryStorage, batteryModalCalls, batterySettingsCalls } =
        dashboardContext('TrailRider', '', null, { platform: 'android' });
    await Promise.all(domReadyResults);

    assert.equal(batteryModalCalls.length, 1);
    assert.equal(batteryStorage.get('senda-mtb-battery-guidance-v1'), 'shown');
    assert.equal(batterySettingsCalls.length, 0);
});

test('Android battery guidance can be retried when its dialog fails to display', async () => {
    const {
        context, domReadyResults, batteryStorage, batteryModalCalls, batterySettingsCalls, batteryErrors
    } = dashboardContext('TrailRider', '', null, { platform: 'android', modalRejectCount: 1 });
    await Promise.all(domReadyResults);

    assert.equal(batteryModalCalls.length, 1);
    assert.equal(batteryStorage.has('senda-mtb-battery-guidance-v1'), false);
    assert.equal(batteryErrors.length, 1);

    await context.dashboardMaybeShowBatteryGuidance();

    assert.equal(batteryModalCalls.length, 2);
    assert.equal(batteryStorage.get('senda-mtb-battery-guidance-v1'), 'shown');
    assert.equal(batterySettingsCalls.length, 0);
});

test('battery guidance is not shown in the web preview or after it was already shown', async () => {
    const web = dashboardContext('TrailRider', '', null, { platform: 'web', modalResult: true });
    await Promise.all(web.domReadyResults);
    assert.equal(web.batteryModalCalls.length, 0);
    assert.equal(web.batterySettingsCalls.length, 0);

    const storage = new Map([['senda-mtb-battery-guidance-v1', 'shown']]);
    const android = dashboardContext('TrailRider', '', null, {
        platform: 'android',
        modalResult: true,
        storage
    });
    await Promise.all(android.domReadyResults);
    assert.equal(android.batteryModalCalls.length, 0);
    assert.equal(android.batterySettingsCalls.length, 0);
});

test('battery guidance reports when Android app settings cannot be opened', async () => {
    const { domReadyResults, batteryErrors, batterySettingsCalls, batteryToasts } =
        dashboardContext('TrailRider', '', null, {
            platform: 'android',
            modalResult: true,
            settingsPluginAvailable: false
        });
    await Promise.all(domReadyResults);

    assert.equal(batterySettingsCalls.length, 0);
    assert.equal(batteryErrors.length, 1);
    assert.match(batteryToasts[0], /Ajustes > Aplicaciones > SENDA MTB > Batería/);
});

test('home greeting uses the account nickname and falls back when signed out', () => {
    const { context, greeting } = dashboardContext('TrailRider');
    assert.equal(greeting.textContent, '¡Hola, TrailRider!');
    context.Cloud.nickname = '';
    context.dashboardUpdateGreeting();
    assert.equal(greeting.textContent, '¡Hola, Biker!');
});

test('home shows the cached account avatar beside the greeting or the placeholder', () => {
    const { context, avatar, avatarPlaceholder, avatarPreview } = dashboardContext('TrailRider', 'data:image/jpeg;base64,avatar');
    assert.equal(avatar.hidden, false);
    assert.equal(avatarPlaceholder.hidden, true);
    avatar.listeners.click();
    assert.equal(context.$('home-avatar-dialog').open, true);
    assert.equal(context.$('home-avatar-dialog-image').src, 'data:image/jpeg;base64,avatar');
    avatarPreview.listeners.click();
    assert.equal(context.$('home-avatar-dialog').open, false);
    assert.equal(context.$('home-avatar-dialog-image').src, '');

    avatar.listeners.click();
    context.$('home-avatar-dialog-close').listeners.click();
    assert.equal(context.$('home-avatar-dialog').open, false);
    assert.equal(context.$('home-avatar-dialog-image').src, '');

    context.getAccountAvatarUrl = () => '';
    context.dashboardUpdateGreeting();
    assert.equal(avatar.hidden, true);
    assert.equal(context.$('home-avatar-image').src, '');
    assert.equal(avatarPlaceholder.hidden, false);
});

test('home omits the recording CTA and adventure tagline but keeps its shortcuts and status', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(html, /class="dashboard-greeting"[\s\S]*id="home-greeting"[\s\S]*id="home-avatar"/);
    const actions = html.match(/<div class="hero-actions">([\s\S]*?)<\/div>\s*<\/div>/);
    assert.ok(actions);
    assert.match(actions[1], /data-page="7"[^>]*>Centro de control<\/button>[\s\S]*data-page="6"[^>]*>Cockpit<\/button>/);
    const home = html.slice(html.indexOf('<div class="page dashboard-page" id="page-home">'),
        html.indexOf('<div class="page cockpit-page" id="page-cockpit">'));
    assert.doesNotMatch(home, /data-recording|Grabar salida|Tu próxima aventura empieza aquí/);
    assert.match(html, /class="sidebar-link sidebar-record"[^>]*data-recording/);
    assert.doesNotMatch(html, /tools-menu-button|>☷<\/button>/);
    assert.doesNotMatch(actions[1], /hero-connectivity-status/);
    assert.match(html, /class="hero-topline"[\s\S]*class="eyebrow"[\s\S]*class="hero-connectivity-status"[\s\S]*id="dashboard-gps-status"[\s\S]*class="dashboard-greeting"/);
    assert.doesNotMatch(html, /id="dashboard-network-status"/);
    assert.match(html, /id="home-greeting"[\s\S]*id="home-last-ride"/);
    const latestRoutePanel = html.match(/<article class="dashboard-panel dashboard-map-panel"[\s\S]*?<\/article>/);
    assert.ok(latestRoutePanel);
    assert.match(latestRoutePanel[0], /id="home-latest-route-metrics"[\s\S]*id="home-latest-route-distance"[\s\S]*id="home-latest-route-ascent"[\s\S]*id="home-latest-route-heart-rate"[\s\S]*id="home-latest-route-time"[\s\S]*id="home-map"/);
    assert.match(latestRoutePanel[0], /id="home-latest-route-distance">— km<\/strong><span>Distancia recorrida<\/span>/);
    assert.match(latestRoutePanel[0], /id="home-map" role="region" aria-label="Vista previa: todavía no hay recorridos guardados"/);
    assert.doesNotMatch(latestRoutePanel[0], /home-relief|route-relief|Relieve 3D/);
    assert.doesNotMatch(latestRoutePanel[0], /home-open-route|Ver ficha/);
    assert.doesNotMatch(dashboardSource, /home-open-route/);
    assert.doesNotMatch(home, /latest-ride-panel|dashboard-latest-panel|home-last-route-path|home-last-route-name|ACTIVIDAD RECIENTE|dashboard-explore-panel|explore-panel|home-route-prompt|Explora tus rutas|Ver mis rutas/);
    const performancePanel = html.match(/<article class="dashboard-panel dashboard-performance-panel"[\s\S]*?<\/article>/);
    assert.ok(performancePanel);
    assert.match(performancePanel[0], /id="home-performance-title">Rendimiento semanal/);
    assert.match(performancePanel[0], /data-dashboard-period="weekly" aria-pressed="true">Semanal/);
    assert.match(performancePanel[0], /data-dashboard-period="monthly" aria-pressed="false">Mensual/);
    assert.match(performancePanel[0], /id="home-performance-foot-label">Salidas en los últimos 7 días/);
    assert.doesNotMatch(performancePanel[0], /Tu rendimiento|period-pill/);
    assert.match(html, /id="home-avatar" class="dashboard-avatar" type="button"[^>]*aria-haspopup="dialog"/);
    assert.match(html, /<dialog id="home-avatar-dialog"[\s\S]*id="home-avatar-dialog-image"/);
    assert.doesNotMatch(html, /class="hero-status"/);
    assert.doesNotMatch(html, /dashboard-arrange-toggle|screen-fullscreen-toggle|fullscreen-exit/);
    assert.doesNotMatch(dashboardSource, /dashboardInitCardArrangement|dashboard-arrange-toggle/);
});

test('tapping the latest route preview opens its informational detail', async () => {
    const preview = {
        listeners: {},
        addEventListener(name, listener) { this.listeners[name] = listener; }
    };
    const { context } = dashboardContext('TrailRider', '', preview);
    let disposed = 0;
    context.dashboardDisposeMapPreview = () => { disposed++; };
    const route = { id: 'latest-route' };
    let opened = null;
    context.dashboardLatestRecordedRoute = () => route;
    context.openSavedRouteDetail = (selectedRoute, options) => {
        opened = { route: selectedRoute, options };
        return true;
    };

    preview.listeners.click({
        target: {
            closest() { return null; }
        }
    });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(opened.route, route);
    assert.equal(opened.options.viewOnly, true);
    assert.equal(disposed, 1);
});

test('latest route preview remains mounted when its detail cannot open', async () => {
    const preview = {
        listeners: {},
        addEventListener(name, listener) { this.listeners[name] = listener; }
    };
    const { context } = dashboardContext('TrailRider', '', preview);
    let disposed = 0;
    context.dashboardDisposeMapPreview = () => { disposed++; };
    context.dashboardLatestRecordedRoute = () => ({ id: 'route-without-track' });
    context.openSavedRouteDetail = async () => false;

    await context.dashboardOpenLatestRouteDetail();

    assert.equal(disposed, 0);
});

test('latest route metrics use route analysis and hide when no route exists', () => {
    const { context } = dashboardContext('TrailRider');
    const elements = {
        'home-latest-route-metrics': { hidden: true },
        'home-latest-route-distance': { textContent: '' },
        'home-latest-route-ascent': { textContent: '' },
        'home-latest-route-heart-rate': { textContent: '' },
        'home-latest-route-time': { textContent: '' },
        'home-latest-route-time-label': { textContent: '', title: '' }
    };
    context.$ = id => elements[id] || null;
    context.statsAnalyzeRoute = () => ({
        distanceKm: 26.4,
        averageSpeed: 18.6,
        movingTimeSec: 5100,
        movingTimeEstimated: true,
        ascentAvailable: true,
        ascentM: 640,
        averageHr: 152
    });
    context.fmtDur = seconds => `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;

    context.dashboardUpdateLatestRouteMetrics({ distanceKm: 26.4 });

    assert.equal(elements['home-latest-route-metrics'].hidden, false);
    assert.equal(elements['home-latest-route-distance'].textContent, '26.4 km');
    assert.equal(elements['home-latest-route-ascent'].textContent, '+640 m');
    assert.equal(elements['home-latest-route-heart-rate'].textContent, '152 ppm');
    assert.equal(elements['home-latest-route-time'].textContent, '1h 25m');
    assert.equal(elements['home-latest-route-time-label'].textContent, 'Tiempo (est.)');
    assert.equal(elements['home-latest-route-time-label'].title, 'Tiempo en movimiento estimado');

    context.statsAnalyzeRoute = () => ({
        distanceKm: 0,
        averageSpeed: null,
        movingTimeSec: 0,
        movingTimeEstimated: false,
        ascentAvailable: false,
        ascentM: 0,
        averageHr: null
    });
    context.dashboardUpdateLatestRouteMetrics({ distanceKm: 0 });
    assert.equal(elements['home-latest-route-distance'].textContent, '— km');
    assert.equal(elements['home-latest-route-ascent'].textContent, '— m');
    assert.equal(elements['home-latest-route-heart-rate'].textContent, '— ppm');
    assert.equal(elements['home-latest-route-time'].textContent, '—');

    context.dashboardUpdateLatestRouteMetrics(null);
    assert.equal(elements['home-latest-route-metrics'].hidden, true);
});

test('home GPS status shows signal quality and actionable location state', () => {
    const { context, gps, mapGps } = dashboardContext('TrailRider');
    context.firstFix = true;
    context.lastAccuracy = 4;
    context.dashboardUpdateGpsStatus();
    assert.equal(gps.attributes['data-gps-quality'], '4');
    assert.equal(mapGps.attributes['data-gps-quality'], '4');
    assert.equal(mapGps.attributes['aria-label'], 'Calidad GPS: Excelente. Toca para actualizar.');
    assert.match(gps.innerHTML.replace(/<[^>]+>/g, ''), /GPS · Excelente/);
    assert.match(gps.innerHTML, /class="gps-status-detail"/);
    assert.equal((gps.innerHTML.match(/class="active"/g) || []).length, 4);

    context.lastAccuracy = 25;
    context.dashboardUpdateGpsStatus();
    assert.equal(gps.attributes['data-gps-quality'], '1');
    assert.equal(mapGps.attributes['data-gps-quality'], '1');
    assert.equal((gps.innerHTML.match(/class="active"/g) || []).length, 1);

    context.lastAccuracy = 15;
    context.dashboardUpdateGpsStatus();
    assert.equal(mapGps.attributes['data-gps-quality'], '2');

    context.lastAccuracy = 35;
    context.dashboardUpdateGpsStatus();
    assert.equal(mapGps.attributes['data-gps-quality'], '1');

    context.firstFix = false;
    context.dashboardUpdateGpsStatus();
    assert.equal(mapGps.attributes['data-gps-quality'], '0');

    context.gpsLocationServiceDisabled = true;
    context.gpsLocationSettingsResolutionAvailable = false;
    context.dashboardUpdateGpsStatus();
    assert.equal(mapGps.attributes['data-location-disabled'], 'true');
    assert.equal(mapGps.label.textContent, 'Ajustes GPS');
    assert.equal(mapGps.attributes['aria-label'], 'GPS desactivado. Toca para activarlo.');
});

test('home GPS status marks an old fix as unavailable', () => {
    const { context, gps, mapGps } = dashboardContext('TrailRider');
    context.firstFix = true;
    context.lastAccuracy = 4;
    context.lastPositionAt = Date.now() - 20000;
    context.GPS_SIGNAL_STALE_MS = 15000;
    context.dashboardUpdateGpsStatus();

    assert.equal(gps.attributes['data-gps-quality'], '0');
    assert.equal(mapGps.attributes['data-gps-quality'], '0');
    assert.equal(mapGps.attributes['data-location-unavailable'], 'true');
    assert.match(mapGps.attributes['aria-label'], /Sin señal GPS/);
});

test('map banner exposes every top metric as an accessible expand control', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const bannerMetrics = html.match(/<div class="map-live-metrics">([\s\S]*?)<\/section>/);
    assert.ok(bannerMetrics);
    for (const [key, label] of [
        ['elev', 'Desnivel positivo'],
        ['map-distance', 'Distancia recorrida'],
        ['speed', 'Velocidad'],
        ['moving', 'Tiempo en movimiento']
    ]) {
        assert.match(bannerMetrics[1], new RegExp(`data-metric="${key}" role="button" tabindex="0" aria-label="${label}"`));
    }
});

test('map GPS indicator uses a distinct color for each signal quality group', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const styles = fs.readFileSync(path.join(__dirname, '..', 'app', 'dashboard.css'), 'utf8');
    assert.match(html, /id="map-live-gps" class="map-live-gps"[^>]*aria-label="Calidad GPS: Buscando"/);
    assert.match(styles, /\.map-live-gps\[data-gps-quality="0"\]\s*\{[^}]*color:#7f8993/);
    assert.match(styles, /\.map-live-gps\[data-gps-quality="1"\]\s*\{[^}]*color:#ff554d/);
    assert.match(styles, /\.map-live-gps\[data-gps-quality="2"\]\s*\{[^}]*color:#ffc247/);
    assert.match(styles, /\.map-live-gps\[data-gps-quality="3"\],\.map-live-gps\[data-gps-quality="4"\]\s*\{[^}]*color:#28d17c/);
});

test('control center contains recording, sensor, map and miscellaneous settings panels', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const toolsSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'tools.js'), 'utf8');
    const settingsStart = html.indexOf('<div class="page content-panel" id="page-settings">');
    const settingsEnd = html.indexOf('<!-- INICIO / DASHBOARD senda-mtb -->', settingsStart);
    const toolsStart = html.indexOf('<div class="page tools-page" id="page-tools">');
    const toolsEnd = html.indexOf('<!-- NAVEGACIÓN DE PESTAÑAS INFERIOR -->', toolsStart);
    const settingsPage = html.slice(settingsStart, settingsEnd);
    const toolsPage = html.slice(toolsStart, toolsEnd);

    assert.match(toolsPage, /data-tool="recording"[\s\S]*Panel de grabación/);
    assert.match(toolsPage, /data-tool="sensors"[\s\S]*Sensores Bluetooth/);
    assert.match(toolsPage, /data-tool="maps"[\s\S]*<strong>Mapas<\/strong>/);
    assert.doesNotMatch(toolsPage, /data-tool="offline-maps"|data-tool="map-style"/);
    const mapsWorkspace = toolsPage.slice(
        toolsPage.indexOf('<section id="maps-workspace"'),
        toolsPage.indexOf('<section id="misc-settings-workspace"')
    );
    assert.match(mapsWorkspace, /Cartografía del mapa[\s\S]*id="map-style-select"/);
    assert.match(mapsWorkspace, /id="offline-panel"[\s\S]*Mapas sin conexión/);
    assert.match(mapsWorkspace, /teselas descargadas guardan la cartografía[\s\S]*instala o actualiza automáticamente el grafo de caminos/);
    assert.match(mapsWorkspace, /guía geométrica[\s\S]*avisos de desvío continúan/);
    assert.match(mapsWorkspace, /origen y el punto de reincorporación[\s\S]*misma región descargada/);
    assert.match(mapsWorkspace, /El grafo se descarga junto con el mapa de cada región[\s\S]*no se calcula un nuevo camino sin conexión/);
    assert.doesNotMatch(toolsPage, /data-tool="social"|social-workspace|Facebook|Instagram|TikTok/);
    assert.match(toolsPage, /data-tool="misc-settings"[\s\S]*Ajustes varios/);
    for (const id of ['recording-metric-config', 'settings-sensors', 'offline-panel', 'map-style-select', 'setting-route-sound', 'app-version']) {
        assert.ok(toolsPage.includes(`id="${id}"`), `${id} must be in the control center`);
        assert.ok(!settingsPage.includes(`id="${id}"`), `${id} must not remain in Profile`);
    }
    assert.match(toolsPage, /tools-app-version[\s\S]*Aplicación[\s\S]*Versión instalada/);
    assert.match(toolsSource, /case 'maps'[\s\S]*toolsOpenWorkspace\('maps-workspace'\)[\s\S]*openOfflineMaps\(\)/);
    assert.doesNotMatch(toolsSource, /offline-maps-workspace|map-style-workspace|case 'map-style'/);
    assert.doesNotMatch(toolsSource, /case 'social'|social-workspace/);
});

test('profile status follows server health rather than the device network alone', () => {
    const { context, accountIndicator } = dashboardContext('TrailRider');
    assert.equal(accountIndicator.classes.connected, undefined);

    context.dashboardSetServerStatus('connected');
    assert.equal(accountIndicator.classes.connected, true);
    context.dashboardSetServerStatus('offline');
    assert.equal(accountIndicator.classes.offline, true);
    context.dashboardSetServerStatus('connected');
    context.navigator.onLine = false;
    context.dashboardUpdateNetworkStatus();
    assert.equal(accountIndicator.classes.connected, false);
    assert.equal(accountIndicator.classes.offline, true);
    assert.equal(accountIndicator.attributes['aria-label'], 'Estado del servidor: sin conexión');
});

test('server indicator reflects the PocketBase health endpoint response', async () => {
    const { context, accountIndicator } = dashboardContext('TrailRider');
    let requestedUrl = '';
    context.fetch = async (url, options) => {
        requestedUrl = url;
        assert.equal(options.cache, 'no-store');
        return { ok: true };
    };

    assert.equal(await context.dashboardCheckServerStatus(), true);
    assert.equal(requestedUrl, 'https://server.example/api/health');
    assert.equal(accountIndicator.classes.connected, true);
    assert.equal(accountIndicator.label.textContent, 'Conectado');

    context.fetch = async () => { throw new Error('server unavailable'); };
    assert.equal(await context.dashboardCheckServerStatus(), false);
    assert.equal(accountIndicator.classes.offline, true);
    assert.equal(accountIndicator.attributes['aria-label'], 'Estado del servidor: sin conexión');
});

test('overlapping health checks for the same server share one request', async () => {
    const { context } = dashboardContext('TrailRider');
    let resolveHealth;
    let requestCount = 0;
    context.fetch = () => {
        requestCount++;
        return new Promise(resolve => { resolveHealth = resolve; });
    };

    const first = context.dashboardCheckServerStatus();
    const second = context.dashboardCheckServerStatus();
    assert.equal(requestCount, 1);
    resolveHealth({ ok: true });
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
});

test('going offline cancels the health check and ignores a late successful response', async () => {
    const { context, accountIndicator } = dashboardContext('TrailRider');
    let resolveHealth;
    context.fetch = () => new Promise(resolve => { resolveHealth = resolve; });
    const pending = context.dashboardCheckServerStatus();
    context.navigator.onLine = false;
    context.dashboardUpdateNetworkStatus();
    resolveHealth({ ok: true });
    assert.equal(await pending, false);
    assert.equal(accountIndicator.classes.connected, false);
    assert.equal(accountIndicator.classes.offline, true);
});

test('changing servers aborts the old health request and ignores its late response', async () => {
    const { context, accountIndicator } = dashboardContext('TrailRider');
    const requests = [];
    context.fetch = (url, options) => new Promise(resolve => {
        requests.push({ url, options, resolve });
    });

    const oldCheck = context.dashboardCheckServerStatus();
    context.Cloud.server = 'https://other.example';
    const newCheck = context.dashboardCheckServerStatus();
    assert.equal(requests.length, 2);
    assert.equal(requests[0].options.signal.aborted, true);
    assert.equal(requests[1].url, 'https://other.example/api/health');

    requests[1].resolve({ ok: true });
    assert.equal(await newCheck, true);
    requests[0].resolve({ ok: false });
    assert.equal(await oldCheck, false);
    assert.equal(accountIndicator.label.textContent, 'Conectado');
});

test('visibility, online and periodic health checks share the in-flight request', async () => {
    const { context, documentListeners, windowListeners, intervalCallbacks } = dashboardContext('TrailRider');
    let requestCount = 0;
    let resolveHealth;
    context.fetch = () => {
        requestCount++;
        return new Promise(resolve => { resolveHealth = resolve; });
    };

    context.dashboardStartServerStatusUpdates();
    const healthRequest = context.dashboardCheckServerStatus();
    documentListeners.get('visibilitychange')[0]();
    windowListeners.get('online')[0]();
    intervalCallbacks[0].callback();

    assert.equal(requestCount, 1);
    assert.equal(intervalCallbacks[0].delay, 120000);
    resolveHealth({ ok: true });
    assert.equal(await healthRequest, true);
});

test('home navigation renders the dashboard only through page navigation', () => {
    const { context, documentListeners } = dashboardContext('TrailRider');
    let renderCount = 0;
    context.dashboardRender = () => { renderCount++; };
    context.goToPage = page => {
        if (page === 5) context.dashboardRender();
    };

    documentListeners.get('click')[0]({
        target: { closest: () => ({ dataset: { page: '5' }, classList: { contains: () => false } }) },
        preventDefault() {}
    });

    assert.equal(renderCount, 1);
});

test('only bottom navigation asks to reset the destination scroll', () => {
    const { context, documentListeners } = dashboardContext('TrailRider');
    const calls = [];
    context.goToPage = (page, options) => calls.push({ page, resetScroll: options.resetScroll });
    for (const isNavButton of [true, false]) {
        documentListeners.get('click')[0]({
            target: { closest: () => ({ dataset: { page: '3' }, classList: { contains: () => isNavButton } }) },
            preventDefault() {}
        });
    }
    assert.deepEqual(calls, [{ page: 3, resetScroll: true }, { page: 3, resetScroll: false }]);
});

test('profile hides the synchronization server URL and shows the illuminated server status', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const cloud = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud.js'), 'utf8');
    assert.doesNotMatch(html, /id="acc-server"|Servidor de sincronización:/);
    assert.doesNotMatch(cloud, /\$\(?'acc-server'|acc-server|renderAccountServer/);
    assert.match(html, /id="acc-server-status" class="account-server-status profile-server-status"[^>]*role="status"[^>]*aria-label="Estado del servidor"[\s\S]*<span>Servidor<\/span>/);
});

test('startup renders the dashboard once before the deferred statistics refresh', () => {
    const cloud = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud.js'), 'utf8');
    const start = cloud.indexOf('async function init()');
    const end = cloud.indexOf("\ndocument.addEventListener('DOMContentLoaded'", start);
    const initSource = cloud.slice(start, end);
    assert.equal((initSource.match(/dashboardRender\(\)/g) || []).length, 1);
});

test('dashboard loads before cloud.js without errors and keeps network listeners', () => {
    const listeners = [];
    const documentListeners = [];
    const greeting = { textContent: '' };
    const network = {
        classList: { toggle() {} },
        setAttribute() {},
        innerHTML: ''
    };
    const context = vm.createContext({
        currentPage: 5,
        activeStatsSlide: 0,
        navigator: { onLine: true },
        localStorage: { getItem: () => null },
        window: { addEventListener(type) { listeners.push(type); } },
        document: {
            addEventListener(name, listener) {
                if (name === 'DOMContentLoaded') documentListeners.push(listener);
            },
            querySelectorAll() { return []; }
        },
        $(id) {
            if (id === 'home-greeting') return greeting;
            if (id === 'dashboard-network-status') return network;
            return null;
        }
    });
    assert.doesNotThrow(() => vm.runInContext(dashboardSource, context));
    documentListeners.forEach(listener => listener());
    assert.equal(greeting.textContent, '¡Hola, Biker!');
    assert.ok(listeners.includes('online'), 'falta el listener online');
    assert.ok(listeners.includes('offline'), 'falta el listener offline');
});

test('home hero summarizes how long ago the latest ride was', () => {
    const { context } = dashboardContext('TrailRider');
    const daysAgo = days => {
        const date = new Date();
        date.setDate(date.getDate() - days);
        return date.toISOString();
    };
    assert.equal(context.dashboardLastRideAgo(daysAgo(0)), 'Última salida hoy');
    assert.equal(context.dashboardLastRideAgo(daysAgo(1)), 'Última salida ayer');
    assert.equal(context.dashboardLastRideAgo(daysAgo(3)), 'Última salida hace 3 días');
    assert.match(context.dashboardLastRideAgo(daysAgo(45)), /^Última salida el /);
    assert.equal(context.dashboardLastRideAgo(null), 'Última salida');
});

test('home route preview labels describe the content without assuming satellite imagery', () => {
    const container = {
        dataset: {},
        attributes: {},
        children: [],
        setAttribute(name, value) { this.attributes[name] = value; },
        replaceChildren(...children) { this.children = children; }
    };
    const { context } = dashboardContext('TrailRider');
    context.$ = id => id === 'home-map' ? container : null;
    context.navigator.onLine = false;
    context.routeNameWithoutActivity = () => 'Ruta de prueba';
    context.routeReliefKey = () => 'latest-route';
    context.createRouteCardMap = () => ({ className: 'route-card-map' });

    context.dashboardRenderMapPreview({ id: 1, points: [[40, -3], [40.001, -3.001]] });
    assert.equal(container.attributes['aria-label'], 'Vista previa del recorrido: Ruta de prueba');

    context.document.createElement = () => ({ className: '', append() {} });
    context.dashboardRenderMapPreview(null);
    assert.equal(container.attributes['aria-label'], 'Vista previa: todavía no hay recorridos guardados');
});

test('dashboard terrain preview preserves the final point of every route segment', () => {
    const { context } = dashboardContext('TrailRider');
    const firstSegment = Array.from({ length: 1802 }, (_, index) => [
        40 + index * 0.00001,
        -3 - index * 0.00001
    ]);
    const secondSegment = [
        [41, -4, null, null, null, 1],
        [41.0001, -4.0001]
    ];
    const thirdSegment = [
        [42, -5],
        [42.0001, -5.0001]
    ];
    const points = [...firstSegment, ...secondSegment, [null, -4], ...thirdSegment];
    const segments = JSON.parse(JSON.stringify(context.dashboardTerrainRouteSegments({ points })));

    assert.equal(segments.length, 3);
    assert.deepEqual(segments[0][segments[0].length - 1], [
        firstSegment[firstSegment.length - 1][1],
        firstSegment[firstSegment.length - 1][0]
    ]);
    assert.deepEqual(segments[1][segments[1].length - 1], [-4.0001, 41.0001]);
    assert.deepEqual(segments[2][segments[2].length - 1], [-5.0001, 42.0001]);
});

test('home shows a local route preview until the satellite map loads', () => {
    const { context } = dashboardContext('TrailRider');
    const container = {
        attributes: {},
        children: [],
        dataset: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        replaceChildren(...children) { this.children = children; },
        get firstChild() { return this.children[0] || null; }
    };
    const routeCardPreview = { className: 'route-card-map' };
    const mapElement = {
        attributes: {},
        isConnected: true,
        setAttribute(name, value) { this.attributes[name] = value; }
    };
    let mapLoad;
    let routeSource;
    const map = {
        once(event, listener) { if (event === 'load') mapLoad = listener; },
        on() {},
        getContainer() { return mapElement; },
        addSource(id, source) { if (id === 'latest-route') routeSource = source; },
        addLayer() {},
        fitBounds() {},
        resize() {},
        remove() {}
    };
    context.$ = id => id === 'home-map' ? container : null;
    context.routeNameWithoutActivity = () => 'Ruta de prueba';
    context.createRouteCardMap = () => routeCardPreview;
    context.routeReliefKey = () => 'route-1';

    const route = {
        id: 1,
        points: [
            [40, -3],
            [40.001, -3.001]
        ]
    };
    context.navigator.onLine = false;
    context.dashboardRenderMapPreview(route);
    assert.equal(container.children[0], routeCardPreview);

    context.navigator.onLine = true;
    context.document.createElement = () => mapElement;
    context.window.maplibregl = {
        Map: function () { return map; },
        LngLatBounds: function () {}
    };
    context.dashboardRenderMapPreview(route);
    assert.equal(container.children[0], mapElement);

    mapLoad();

    assert.deepEqual(
        JSON.parse(JSON.stringify(routeSource.data.geometry.coordinates)),
        [[-3, 40], [-3.001, 40.001]]
    );
});

test('leaving the home map cancels a pending MapLibre preview load', async () => {
    const { context } = dashboardContext('TrailRider');
    let idleCallback;
    let cancelledIdleHandle = null;
    let resolveLibrary;
    let mapCreations = 0;
    const container = {
        dataset: {},
        attributes: {},
        children: [],
        setAttribute(name, value) { this.attributes[name] = value; },
        replaceChildren(...children) { this.children = children; },
        get firstElementChild() { return this.children[0] || null; }
    };
    context.$ = id => id === 'home-map' ? container : null;
    context.createRouteCardMap = () => ({});
    context.window.requestIdleCallback = callback => {
        idleCallback = callback;
        return 17;
    };
    context.window.cancelIdleCallback = handle => { cancelledIdleHandle = handle; };
    context.loadAppLibrary = () => new Promise(resolve => {
        resolveLibrary = () => {
            context.window.maplibregl = {
                Map() { mapCreations++; },
                LngLatBounds() {}
            };
            resolve();
        };
    });
    context.dashboardLatestRecordedRoute = () => route;
    context.routeReliefKey = () => 'route-1';
    context.routeNameWithoutActivity = () => 'Ruta de prueba';
    const route = { id: 1, points: [[40, -3], [40.001, -3.001]] };

    context.dashboardRenderMapPreview(route);
    idleCallback();
    context.dashboardDisposeMapPreview();
    resolveLibrary();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(cancelledIdleHandle, null, 'el trabajo idle ya había empezado antes del cierre');
    assert.equal(mapCreations, 0);
    assert.equal(container.children.length, 0);
});

test('switching a local route preview to MapLibre replaces it with the satellite map', () => {
    const { context } = dashboardContext('TrailRider');
    let mapLoad;
    const mapElement = {
        isConnected: true,
        setAttribute() {},
        className: ''
    };
    const container = {
        dataset: { previewKey: 'route-1|local-preview' },
        attributes: {},
        children: [{ className: 'route-card-map' }],
        setAttribute(name, value) { this.attributes[name] = value; },
        replaceChildren(...children) { this.children = children; },
        get firstElementChild() { return this.children[0] || null; }
    };
    const map = {
        once(event, listener) { if (event === 'load') mapLoad = listener; },
        on() {},
        getContainer() { return mapElement; },
        remove() {},
        addSource() {},
        addLayer() {},
        fitBounds() {},
        resize() {}
    };
    context.$ = id => id === 'home-map' ? container : null;
    context.document.createElement = () => mapElement;
    context.routeNameWithoutActivity = () => 'Ruta de prueba';
    context.routeReliefKey = () => 'route-1';
    context.createRouteCardMap = () => ({});
    context.window.maplibregl = {
        Map: function () { return map; },
        LngLatBounds: function () {}
    };

    context.dashboardRenderMapPreview({ id: 1, points: [[40, -3], [40.001, -3.001]] });

    assert.equal(container.children[0], mapElement);
    assert.equal(typeof mapLoad, 'function');
});
