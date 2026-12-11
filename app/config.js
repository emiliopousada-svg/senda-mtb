'use strict';

// ============================================================
//  CONFIGURACIÓN
// ============================================================
const APP_VERSION = '0.2.126'; // prepare-web.js la reemplaza por la versión de package.json en el bundle.
const APP_BUILD = 'local'; // prepare-web.js la reemplaza por el número de ejecución de GitHub Actions.

// ------------------------------------------------------------
//  ENTORNOS
//  prepare-web.js fija APP_ENV con la variable MTB_APP_ENV y, si se
//  indica, los servidores con MTB_CLOUD_SERVER y MTB_GRAPH_SERVER. Sin
//  compilar (index.html servido tal cual) se usa producción.
// ------------------------------------------------------------
const APP_ENV = 'production'; // prepare-web.js la reemplaza por MTB_APP_ENV.
const APP_CLOUD_SERVER_OVERRIDE = ''; // prepare-web.js la reemplaza por MTB_CLOUD_SERVER.
const APP_GRAPH_SERVER_OVERRIDE = ''; // prepare-web.js la reemplaza por MTB_GRAPH_SERVER.
const APP_POI_OVERPASS_URL = '';
const APP_ENVIRONMENTS = Object.freeze({
    production: Object.freeze({
        label: 'Producción',
        cloudServer: 'https://mtbpro.ddns.net',
        allowLocalHttpServer: false,
        debug: false
    }),
    staging: Object.freeze({
        label: 'Pruebas',
        cloudServer: '', // obligatorio indicar MTB_CLOUD_SERVER al compilar.
        allowLocalHttpServer: false,
        debug: true
    }),
    development: Object.freeze({
        label: 'Desarrollo',
        cloudServer: 'http://127.0.0.1:8090', // PocketBase local (`pocketbase serve`).
        allowLocalHttpServer: true,
        debug: true
    })
});
const APP_DEFAULT_ENV = 'production';

function resolveAppConfig(envName, serverOverride, graphServerOverride) {
    const name = Object.prototype.hasOwnProperty.call(APP_ENVIRONMENTS, envName) ? envName : APP_DEFAULT_ENV;
    const base = APP_ENVIRONMENTS[name];
    const cloudServer = String(serverOverride || base.cloudServer || '').trim();
    return Object.freeze({
        env: name,
        label: base.label,
        cloudServer,
        graphServer: String(graphServerOverride || base.graphServer || cloudServer).trim(),
        allowLocalHttpServer: base.allowLocalHttpServer,
        debug: base.debug,
        isProduction: name === 'production'
    });
}

const APP_CONFIG = resolveAppConfig(APP_ENV, APP_CLOUD_SERVER_OVERRIDE, APP_GRAPH_SERVER_OVERRIDE);
const DEFAULT_CLOUD_SERVER = APP_CONFIG.cloudServer;

// ------------------------------------------------------------
//  GRABACIÓN Y MAPAS (iguales en todos los entornos)
// ------------------------------------------------------------
const MIN_STEP_M = 4;        // distancia mínima entre puntos grabados (filtra el ruido parado)
const MAX_ACC_M = 30;        // se descartan fixes con peor precisión que esto

const MAX_DOWNLOADED_IGN_BYTES = 256 * 1024 * 1024;
const OFFLINE_STORAGE_RESERVE_BYTES = 128 * 1024 * 1024;
const AUTO_PAUSE_AFTER_MS = 20000;
const AUTO_PAUSE_SIGNAL_STALE_MS = 15000;
const AUTO_PAUSE_MOVEMENT_SPEED_KMH = 1.8;
const AUTO_RESUME_CONFIRM_MS = 5000;
const ELEV_STEP = 3;         // metros mínimos para contar una subida
const OFFROUTE_M = 60;       // aviso de desvío
const BACKONROUTE_M = 30;    // se considera que has vuelto a la ruta
const ACTIVITY_TYPES = {
    mtb: { label: 'MTB', icon: '🚵' },
    hiking: { label: 'Senderismo', icon: '🥾' },
    road: { label: 'Carretera', icon: '🚴' },
    horse: { label: 'Caballo', icon: '🐎' },
    running: { label: 'Correr', icon: '🏃' }
};

// ============================================================
//  UTILIDADES
// ============================================================
const $ = id => document.getElementById(id);

function dist(a, b) { // metros entre [lat, lon] y [lat, lon]
    return MTBGeoDistance.distanceMeters(a, b);
}

function activityTypeFromName(name) {
    const value = String(name || '');
    for (const [type, activity] of Object.entries(ACTIVITY_TYPES)) {
        if (value.startsWith(`${activity.icon} ${activity.label} · `)) return type;
    }
    return null;
}

function activityTypeForRoute(route) {
    if (!route || typeof route !== 'object') return null;
    return Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, route.activityType)
        ? route.activityType
        : activityTypeFromName(route.name);
}

function routeActivityPrefix(type, indoor = false) {
    if (indoor === true) return 'Virtual · ';
    const activity = ACTIVITY_TYPES[type];
    return activity ? `${activity.icon} ${activity.label} · ` : '';
}

function routeActivityLabel(route) {
    if (route && route.indoor === true) return 'Virtual';
    const activity = ACTIVITY_TYPES[activityTypeForRoute(route)];
    return activity ? activity.label : null;
}

function routeNameWithoutActivity(route) {
    if (!route || typeof route !== 'object') return '';
    const name = String(route.name ?? '');
    const type = activityTypeForRoute(route);
    const prefix = routeActivityPrefix(type, route.indoor === true);
    if (prefix && name.startsWith(prefix)) return name.slice(prefix.length);
    if (route.indoor === true && type) {
        const legacyPrefix = routeActivityPrefix(type);
        if (name.startsWith(legacyPrefix)) return name.slice(legacyPrefix.length);
    }
    return name;
}

async function promptRequiredRouteName(suggestion) {
    while (true) {
        const value = await modal({
            message: 'Escribe un nombre para esta ruta (obligatorio):',
            input: suggestion || '',
            ok: 'Guardar'
        });
        if (value === null) return null;
        const name = value.trim().slice(0, 80);
        if (name) return name;
        toast('El nombre de la ruta no puede estar vacío.');
    }
}

function fmtClock(sec) {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = n => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}
function fmtDur(sec) {
    return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}
function fmtDate(iso) {
    return new Date(iso).toLocaleDateString('es-ES');
}
function xmlEsc(s) {
    return String(s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

let toastTimer = null;
function toast(msg, ms = 3500) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// Diálogo propio (sustituye a confirm/prompt). Con `input` devuelve texto o null.
let modalQueue = Promise.resolve();
function modal(options) {
    const run = () => new Promise(resolve => {
        const {
            message,
            title = null,
            eyebrow = null,
            input = null,
            ok = 'Aceptar',
            cancel = 'Cancelar',
            extra = null,
            variant = null,
            state = null
        } = options || {};
        const m = $('modal'), inp = $('modal-input'), bOk = $('modal-ok'), bCancel = $('modal-cancel'), bExtra = $('modal-extra');
        const eyebrowElement = $('modal-eyebrow');
        const titleElement = $('modal-title');
        eyebrowElement.textContent = eyebrow || '';
        eyebrowElement.hidden = !eyebrow;
        titleElement.textContent = title || '';
        titleElement.hidden = !title;
        $('modal-msg').textContent = message;
        m.setAttribute('aria-label', title || message);
        m.dataset.variant = variant || '';
        m.dataset.state = state || '';
        inp.style.display = input !== null ? 'block' : 'none';
        if (input !== null) inp.value = input;
        bOk.textContent = ok;
        bCancel.textContent = cancel;
        bExtra.hidden = !extra;
        bExtra.textContent = extra || '';
        m.classList.add('show');
        if (input !== null) setTimeout(() => { inp.focus(); inp.select(); }, 50);
        else if (variant === 'exit') setTimeout(() => bCancel.focus(), 50);

        const done = v => {
            m.classList.remove('show');
            m.dataset.variant = '';
            m.dataset.state = '';
            bOk.onclick = bCancel.onclick = bExtra.onclick = inp.onkeydown = null;
            resolve(v);
        };
        bOk.onclick = () => done(input !== null ? inp.value : true);
        bCancel.onclick = () => done(input !== null ? null : false);
        bExtra.onclick = () => done('extra');
        inp.onkeydown = e => { if (e.key === 'Enter') bOk.click(); };
    });
    const next = modalQueue.then(run, run);
    modalQueue = next.then(() => undefined, () => undefined);
    return next;
}

async function download(name, text, mime) {
    const nativeApp = window.MTBNativeApp;
    if (nativeApp && nativeApp.isNativePlatform && nativeApp.isNativePlatform()
        && typeof nativeApp.shareFile === 'function') {
        try {
            await nativeApp.shareFile(name, text);
            return true;
        } catch (e) {
            if (e && (e.name === 'AbortError' || /cancel/i.test(String(e.message || e)))) return false;
            console.warn('No se pudo compartir el archivo:', e);
            toast(`No se pudo compartir ${name}.`);
            return false;
        }
    }
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
}

// ============================================================
