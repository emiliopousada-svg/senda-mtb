'use strict';

// ============================================================
//  GARAJE: FOTO DE LA BICI, REVISIONES Y MANTENIMIENTO
// ============================================================
// Los kilómetros salen de salidas grabadas, no de rutas importadas.

const GARAGE_STORAGE_KEY = 'mtb_pro_garage';
const GARAGE_FLEET_STORAGE_KEY = 'mtb_pro_garage_fleet_v1';
const GARAGE_ACCOUNT_OWNER_KEY = 'mtb_pro_garage_account_owner';
const GARAGE_LEGACY_OWNER_KEY = 'mtb_pro_garage_legacy_owner';
const GARAGE_ACCOUNT_CACHE_PREFIX = 'mtb_pro_garage_account_cache_';
const GARAGE_ACCOUNT_SYNC_PREFIX = 'mtb_pro_garage_account_sync_';
const GARAGE_CONFLICT_BACKUP_PREFIX = 'mtb_pro_garage_conflict_backup_';
const GARAGE_ACCOUNT_CACHE_INDEX_KEY = 'mtb_pro_garage_account_cache_index';
const GARAGE_DB_PRIMARY_KEY = 'garage:fleet:primary';
const GARAGE_DB_ACCOUNT_CACHE_PREFIX = 'garage:fleet:account:';
const GARAGE_DB_ACCOUNT_CACHE_INDEX_KEY = 'garage:fleet:account-cache-index';
const GARAGE_DB_SYNC_PREFIX = 'garage:fleet:sync:';
const GARAGE_DB_CONFLICT_BACKUP_KEY = 'garage:fleet:conflict-backup';
const GARAGE_PHOTO_KEY = 'mtb_pro_garage_photo';
const GARAGE_PHOTO_OWNER_KEY = 'mtb_pro_garage_photo_owner';
const GARAGE_PHOTO_PENDING_PREFIX = 'mtb_pro_garage_photo_pending_';
const GARAGE_PHOTO_REMOTE_PREFIX = 'mtb_pro_garage_photo_remote_';
const GARAGE_NOTIFICATIONS_KEY = 'mtb_pro_garage_notifications';
const GARAGE_NOTIFICATIONS_CLEANUP_KEY = 'mtb_pro_garage_notifications_cleanup';
const GARAGE_DEFAULT_INTERVAL_KM = 1000;
const GARAGE_MAX_ENTRIES = 500;
const GARAGE_MAX_LOCAL_SNAPSHOT_CHARS = 10000000;
const GARAGE_MAX_SYNC_SNAPSHOT_CHARS = 10000000;
const GARAGE_MAX_ACCOUNT_CACHES = 2;
const GARAGE_MAX_CONFLICT_BACKUPS = 1;
const GARAGE_MAX_PENDING_PHOTO_ACCOUNTS = 1;
const GARAGE_USAGE_VERSION = 1;
const GARAGE_CHAIN_INTERVAL_KM = 1500;
const GARAGE_TUBELESS_WARNING_MONTHS = 3;
const GARAGE_TUBELESS_INTERVAL_MONTHS = 4;
const GARAGE_SUSPENSION_INTERVAL_SEC = 50 * 60 * 60;
const GARAGE_BRAKE_DESCENT_INTERVAL_M = 15000;
const GARAGE_PHOTO_MAX_SIDE = 1280;
const GARAGE_PHOTO_MAX_BYTES = 450 * 1024;
const GARAGE_PHOTO_MAX_INPUT_BYTES = 20 * 1024 * 1024;

const GARAGE_TYPES = {
    revision: 'Revisión general',
    chain: 'Cadena',
    brakes: 'Frenos / pastillas',
    tyres: 'Neumáticos',
    suspension: 'Suspensión',
    drivetrain: 'Transmisión',
    tubeless: 'Líquido tubeless',
    cleaning: 'Lavado y engrase',
    other: 'Otro'
};

let garageState = { bikeName: '', intervalKm: GARAGE_DEFAULT_INTERVAL_KM, entries: [], usage: null };
let garageFleet = null;
let garageFleetOwner = null;
let garagePhotoSyncQueue = Promise.resolve();
let garageNotificationQueue = Promise.resolve();
let garageNotificationTransition = false;
let garageSyncTimer = null;
let garageSyncPromise = null;
let garageSyncQueued = false;
let garageSyncConflict = null;
let garageSyncRetryDelay = 5000;
let garageConflictBackupSequence = 0;
let garageStorageReady = false;
let garageStorageWriteQueue = Promise.resolve();
let garagePrimaryFleetSnapshot = null;
let garageAccountCaches = new Map();
let garageAccountCacheOwners = [];
let garageSyncMetadata = new Map();

function garageEmptyUsage() {
    const componentKm = {};
    Object.keys(GARAGE_TYPES).filter(type => type !== 'revision').forEach(type => { componentKm[type] = 0; });
    return {
        version: GARAGE_USAGE_VERSION,
        latestRouteId: 0,
        totalKm: 0,
        kmSinceRevision: 0,
        componentKm,
        suspensionMovingSec: 0,
        brakeDescentM: 0
    };
}

function garageNormalizeUsage(value) {
    if (!value || typeof value !== 'object' || Number(value.version) !== GARAGE_USAGE_VERSION) return null;
    const usage = garageEmptyUsage();
    const latestRouteId = Number(value.latestRouteId);
    usage.latestRouteId = Number.isSafeInteger(latestRouteId) && latestRouteId > 0 ? latestRouteId : 0;
    ['totalKm', 'kmSinceRevision', 'suspensionMovingSec', 'brakeDescentM'].forEach(key => {
        const number = Number(value[key]);
        usage[key] = Number.isFinite(number) && number > 0 ? number : 0;
    });
    if (value.componentKm && typeof value.componentKm === 'object') {
        Object.keys(usage.componentKm).forEach(type => {
            const number = Number(value.componentKm[type]);
            usage.componentKm[type] = Number.isFinite(number) && number > 0 ? number : 0;
        });
    }
    return usage;
}

function garageIsoDate(value) {
    const text = String(value || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
    const [year, month, day] = text.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? text : '';
}

function garageTodayIso(now = Date.now()) {
    const date = new Date(now);
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Momento a partir del cual las salidas cuentan como posteriores al mantenimiento:
// si es de hoy, desde que se apunta; si es de otro día, desde el final de ese día.
function garageEntryTime(isoDate, now = Date.now()) {
    const date = garageIsoDate(isoDate);
    if (!date) return NaN;
    if (date === garageTodayIso(now)) return now;
    const [year, month, day] = date.split('-').map(Number);
    return new Date(year, month - 1, day, 23, 59, 59, 999).getTime();
}

function garageRandomSuffix() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(4));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function garageNormalizeEntry(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const date = garageIsoDate(entry.date);
    if (!date) return null;
    const type = Object.prototype.hasOwnProperty.call(GARAGE_TYPES, entry.type) ? entry.type : 'other';
    const at = Number(entry.at);
    const cost = Number(entry.cost);
    return {
        id: String(entry.id || `${Date.now()}-${garageRandomSuffix()}`).slice(0, 40),
        type,
        date,
        at: Number.isFinite(at) ? at : garageEntryTime(date),
        cost: Number.isFinite(cost) && cost > 0 ? Math.round(cost * 100) / 100 : 0,
        notes: String(entry.notes || '').trim().slice(0, 200)
    };
}

function garageNormalizeState(value) {
    const source = value && typeof value === 'object' ? value : {};
    const interval = Math.round(Number(source.intervalKm));
    const entries = (Array.isArray(source.entries) ? source.entries : [])
        .map(garageNormalizeEntry)
        .filter(Boolean)
        .sort((a, b) => b.at - a.at)
        .slice(0, GARAGE_MAX_ENTRIES);
    return {
        bikeName: String(source.bikeName || '').trim().slice(0, 60),
        intervalKm: Number.isFinite(interval) && interval >= 50 && interval <= 20000 ? interval : GARAGE_DEFAULT_INTERVAL_KM,
        entries,
        usage: garageNormalizeUsage(source.usage)
    };
}

function garageNormalizeFleet(value) {
    const source = value && typeof value === 'object' ? value : {};
    const bikes = [];
    const ids = new Set();
    if (Array.isArray(source.bikes)) {
        source.bikes.forEach(bike => {
            if (!bike || typeof bike !== 'object') return;
            const id = String(bike.id || '').trim().slice(0, 80);
            if (!id || ids.has(id)) return;
            ids.add(id);
            bikes.push({ id, ...garageNormalizeState(bike) });
        });
    }
    if (!bikes.length) bikes.push({ id: 'default', ...garageNormalizeState(source) });
    return {
        version: 1,
        activeBikeId: bikes.some(bike => bike.id === source.activeBikeId) ? source.activeBikeId : bikes[0].id,
        bikes
    };
}

function garageLatestEntry(entries, type) {
    return (Array.isArray(entries) ? entries : [])
        .filter(entry => entry && entry.type === type)
        .reduce((latest, entry) => !latest || entry.at > latest.at ? entry : latest, null);
}

function garageMaintenanceBaselines(entries) {
    const baselines = {};
    (Array.isArray(entries) ? entries : []).forEach(entry => {
        if (entry && (!baselines[entry.type] || entry.at > baselines[entry.type].at)) {
            baselines[entry.type] = entry;
        }
    });
    return baselines;
}

function garageRideMetrics(route, statisticsEngine) {
    if (!route || typeof route !== 'object' || route.kind === 'imported') return null;
    const started = Date.parse(route.startedAt);
    const time = Number.isFinite(started) ? started : Number(route.id);
    if (!Number.isFinite(time)) return null;

    let descentM = null;
    if (Array.isArray(route.points) && route.points.length > 1) {
        const engine = statisticsEngine
            || (typeof MTBStatisticsEngine !== 'undefined' ? MTBStatisticsEngine : null);
        if (!engine || typeof engine.analyzeRoute !== 'function') {
            throw new Error('No está disponible el análisis de desnivel para el mantenimiento preventivo.');
        }
        const analysis = engine.analyzeRoute(route);
        if (analysis.descentAvailable && Number.isFinite(analysis.descentM)) {
            descentM = Math.max(0, analysis.descentM);
        }
    }

    const km = Number(route.distanceKm);
    const movingTimeSec = Number(route.movingTimeSec);
    const id = Number(route.id);
    return {
        id: Number.isSafeInteger(id) && id > 0 ? id : 0,
        time,
        km: Number.isFinite(km) && km > 0 ? km : 0,
        movingTimeSec: Number.isFinite(movingTimeSec) && movingTimeSec > 0 ? movingTimeSec : 0,
        descentM
    };
}

function garageAccumulateRideUsage(usage, metrics, baselines) {
    usage.totalKm += metrics.km;
    usage.latestRouteId = Math.max(usage.latestRouteId, metrics.id);
    const revision = baselines.revision;
    if (revision && metrics.time > revision.at) usage.kmSinceRevision += metrics.km;

    Object.keys(usage.componentKm).forEach(type => {
        const lastEntry = baselines[type];
        if (lastEntry && metrics.time > lastEntry.at) usage.componentKm[type] += metrics.km;
    });
    const suspension = baselines.suspension;
    if (suspension && metrics.time > suspension.at) usage.suspensionMovingSec += metrics.movingTimeSec;
    const brakes = baselines.brakes;
    if (brakes && metrics.time > brakes.at && metrics.descentM !== null) {
        usage.brakeDescentM += metrics.descentM;
    }
}

function garageBuildUsage(routes, entries, statisticsEngine) {
    const usage = garageEmptyUsage();
    const baselines = garageMaintenanceBaselines(entries);
    (Array.isArray(routes) ? routes : []).forEach(route => {
        const metrics = garageRideMetrics(route, statisticsEngine);
        if (metrics) garageAccumulateRideUsage(usage, metrics, baselines);
    });
    return usage;
}

// Salidas propias con su fecha y kilómetros.
function garageRides(routes) {
    return (Array.isArray(routes) ? routes : [])
        .filter(route => route && route.kind !== 'imported')
        .map(route => {
            const started = Date.parse(route.startedAt);
            const time = Number.isFinite(started) ? started : Number(route.id);
            const km = Number(route.distanceKm);
            return { time, km: Number.isFinite(km) && km > 0 ? km : 0 };
        })
        .filter(ride => Number.isFinite(ride.time));
}

function garageKmSince(rides, time) {
    return rides.reduce((sum, ride) => (ride.time > time ? sum + ride.km : sum), 0);
}

function garageSummary(state, routes) {
    const rides = garageRides(routes);
    const usage = state.usage;
    const totalKm = usage ? usage.totalKm : rides.reduce((sum, ride) => sum + ride.km, 0);
    const costTotal = state.entries.reduce((sum, entry) => sum + entry.cost, 0);
    const lastRevision = state.entries.find(entry => entry.type === 'revision') || null;
    const kmSinceRevision = lastRevision
        ? usage ? usage.kmSinceRevision : garageKmSince(rides, lastRevision.at)
        : null;
    const remainingKm = lastRevision ? state.intervalKm - kmSinceRevision : null;
    const components = [];
    const seen = new Set();
    for (const entry of state.entries) {
        if (entry.type === 'revision' || seen.has(entry.type)) continue;
        seen.add(entry.type);
        components.push({
            type: entry.type,
            label: GARAGE_TYPES[entry.type],
            date: entry.date,
            km: usage ? usage.componentKm[entry.type] : garageKmSince(rides, entry.at)
        });
    }
    return {
        totalKm,
        costTotal: Math.round(costTotal * 100) / 100,
        lastRevision,
        kmSinceRevision,
        remainingKm,
        progress: lastRevision ? Math.min(1, Math.max(0, kmSinceRevision / state.intervalKm)) : 0,
        components
    };
}

function garageAddMonths(timestamp, months) {
    const date = new Date(timestamp);
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + months);
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, lastDay));
    return date.getTime();
}

function garagePreventiveAlerts(state, now = Date.now()) {
    const hasUsage = !!state.usage;
    const usage = state.usage || garageEmptyUsage();
    const alerts = [];
    const addUsageAlert = (type, label, value, threshold, warningThreshold, unit) => {
        const lastEntry = garageLatestEntry(state.entries, type);
        if (!lastEntry) {
            alerts.push({ type, label, state: 'unknown', message: 'Registra el último mantenimiento para iniciar el contador.' });
            return;
        }
        if (!hasUsage) {
            alerts.push({ type, label, state: 'unknown', message: 'No se pudieron calcular los datos de uso de las rutas.' });
            return;
        }
        const due = type === 'brakes' ? value > threshold : value >= threshold;
        const status = due ? 'due' : value >= warningThreshold ? 'soon' : 'ok';
        const format = number => unit === 'km'
            ? garageFormatKm(number)
            : unit === 'hours'
                ? `${(number / 3600).toLocaleString('es-ES', { maximumFractionDigits: 1 })} h`
                : `${Math.round(number).toLocaleString('es-ES')} m`;
        const amount = format(value);
        const target = format(threshold);
        const message = status === 'due'
            ? `${amount} desde el último mantenimiento; toca revisar.`
            : status === 'soon'
                ? `Próxima revisión a los ${target}; llevas ${amount}.`
                : `${amount} de ${target} desde el último mantenimiento.`;
        alerts.push({ type, label, state: status, message });
    };

    addUsageAlert('chain', 'Cadena', usage.componentKm.chain, GARAGE_CHAIN_INTERVAL_KM, 1200, 'km');

    const tubeless = garageLatestEntry(state.entries, 'tubeless');
    if (!tubeless) {
        alerts.push({
            type: 'tubeless',
            label: 'Líquido tubeless',
            state: 'unknown',
            message: 'Registra la última recarga para iniciar el aviso por tiempo.'
        });
    } else {
        const warningAt = garageAddMonths(tubeless.at, GARAGE_TUBELESS_WARNING_MONTHS);
        const dueAt = garageAddMonths(tubeless.at, GARAGE_TUBELESS_INTERVAL_MONTHS);
        const stateName = now >= dueAt ? 'due' : now >= warningAt ? 'soon' : 'ok';
        const dateText = garageFormatDate(garageTodayIso(dueAt));
        const message = stateName === 'due'
            ? `Han pasado 4 meses desde la recarga; renueva el líquido.`
            : stateName === 'soon'
                ? `Revisa la recarga; toca renovarla antes del ${dateText}.`
                : `Próxima revisión antes del ${dateText}.`;
        alerts.push({ type: 'tubeless', label: 'Líquido tubeless', state: stateName, message });
    }

    addUsageAlert(
        'suspension',
        'Horquilla / amortiguador',
        usage.suspensionMovingSec,
        GARAGE_SUSPENSION_INTERVAL_SEC,
        40 * 60 * 60,
        'hours'
    );
    addUsageAlert(
        'brakes',
        'Pastillas de freno',
        usage.brakeDescentM,
        GARAGE_BRAKE_DESCENT_INTERVAL_M,
        12000,
        'meters'
    );
    return alerts;
}

function garageFormatKm(km) {
    const value = Math.max(0, Number(km) || 0);
    return `${value.toLocaleString('es-ES', { maximumFractionDigits: value < 100 ? 1 : 0 })} km`;
}

function garageFormatDate(isoDate) {
    const [year, month, day] = String(isoDate).split('-');
    return year && month && day ? `${day}/${month}/${year}` : '';
}

function garageFormatCost(cost) {
    return `${(Number(cost) || 0).toLocaleString('es-ES', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} €`;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        GARAGE_TYPES, garageIsoDate, garageEntryTime, garageNormalizeEntry, garageNormalizeState, garageNormalizeFleet,
        garageRides, garageKmSince, garageSummary, garageFormatKm, garageBuildUsage,
        garagePreventiveAlerts, garageAddMonths, garageRoutesForBike, syncPendingGaragePhoto
    };
}

// ------------------------------------------------------------
//  Interfaz
// ------------------------------------------------------------
function garageElement(id) {
    return document.getElementById(id);
}

function garageDbAccountCacheKey(owner) {
    return GARAGE_DB_ACCOUNT_CACHE_PREFIX + encodeURIComponent(owner);
}

function garageDbSyncKey(identity) {
    return GARAGE_DB_SYNC_PREFIX + encodeURIComponent(identity);
}

function garageQueueIndexedDbWrite(key, value, remove = false) {
    const write = garageStorageWriteQueue.then(() => {
        if (!garageStorageReady || typeof DB === 'undefined' || !DB.db) {
            throw new Error('garage-storage-not-ready');
        }
        return remove ? DB.kvDel(key) : DB.kvSet(key, value);
    });
    garageStorageWriteQueue = write.catch(error => {
        console.warn('No se pudo persistir el garaje en IndexedDB:', error);
        if (typeof document !== 'undefined') garageShowStatus('No se pudo guardar el garaje localmente. Comprueba el espacio disponible.', 'error');
        return false;
    });
    return garageStorageWriteQueue;
}

async function garageInitializeStorage() {
    if (typeof DB === 'undefined' || !DB.db) {
        garageLoadState();
        return false;
    }
    try {
        const accountOwners = garageAccountCacheOrder();
        const legacySyncOwners = [];
        if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
            for (let index = 0; index < localStorage.length; index++) {
                const key = localStorage.key(index);
                if (!key || !key.startsWith(GARAGE_ACCOUNT_SYNC_PREFIX)) continue;
                try { legacySyncOwners.push(decodeURIComponent(key.slice(GARAGE_ACCOUNT_SYNC_PREFIX.length))); }
                catch (error) {}
            }
        }

        const legacyPrimary = localStorage.getItem(GARAGE_FLEET_STORAGE_KEY)
            || localStorage.getItem(GARAGE_STORAGE_KEY) || '';
        let primary = legacyPrimary || await DB.kvGet(GARAGE_DB_PRIMARY_KEY) || '';
        if (legacyPrimary) await DB.kvSet(GARAGE_DB_PRIMARY_KEY, legacyPrimary);

        const accountCaches = new Map();
        const accountOrder = [];
        const storedOrder = await DB.kvGet(GARAGE_DB_ACCOUNT_CACHE_INDEX_KEY);
        const candidateOwners = [...new Set([
            ...(Array.isArray(storedOrder) ? storedOrder : []),
            ...accountOwners
        ])].slice(-GARAGE_MAX_ACCOUNT_CACHES);
        for (const owner of candidateOwners) {
            const legacySnapshot = localStorage.getItem(GARAGE_ACCOUNT_CACHE_PREFIX + encodeURIComponent(owner));
            const snapshot = legacySnapshot || await DB.kvGet(garageDbAccountCacheKey(owner));
            if (legacySnapshot) await DB.kvSet(garageDbAccountCacheKey(owner), legacySnapshot);
            if (typeof snapshot === 'string') {
                accountCaches.set(owner, snapshot);
                accountOrder.push(owner);
            }
        }

        const syncMetadata = new Map();
        const activeOwner = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '';
        const retainedSyncOwners = [...new Set([...accountOrder, activeOwner].filter(Boolean))];
        for (const owner of retainedSyncOwners) {
            const key = garageDbSyncKey(owner);
            const legacy = localStorage.getItem(garageSyncMetaKey(owner));
            const metadata = legacy !== null ? legacy : await DB.kvGet(key);
            if (legacy !== null) await DB.kvSet(key, legacy);
            if (typeof metadata === 'string') syncMetadata.set(owner, metadata);
        }

        await DB.kvSet(GARAGE_DB_ACCOUNT_CACHE_INDEX_KEY, accountOrder);
        garagePrimaryFleetSnapshot = primary || '';
        garageAccountCaches = accountCaches;
        garageAccountCacheOwners = accountOrder;
        garageSyncMetadata = syncMetadata;
        garageStorageReady = true;

        localStorage.removeItem(GARAGE_FLEET_STORAGE_KEY);
        localStorage.removeItem(GARAGE_STORAGE_KEY);
        localStorage.removeItem(GARAGE_ACCOUNT_CACHE_INDEX_KEY);
        accountOwners.forEach(owner => localStorage.removeItem(GARAGE_ACCOUNT_CACHE_PREFIX + encodeURIComponent(owner)));
        legacySyncOwners.forEach(owner => localStorage.removeItem(garageSyncMetaKey(owner)));
        garageLoadState();
        if (typeof document !== 'undefined' && garageFleet) garageRender();
        return true;
    } catch (error) {
        console.warn('No se pudo migrar el almacenamiento del garaje a IndexedDB:', error);
        garageStorageReady = false;
        garageLoadState();
        return false;
    }
}

function garageLoadState() {
    try {
        const serialized = garageStorageReady ? garagePrimaryFleetSnapshot
            : localStorage.getItem(GARAGE_FLEET_STORAGE_KEY) || localStorage.getItem(GARAGE_STORAGE_KEY);
        const stored = JSON.parse(serialized || '{}');
        garageFleet = garageNormalizeFleet(stored);
        garageFleetOwner = typeof stored.ownerIdentity === 'string' ? stored.ownerIdentity : (localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '');
    } catch (error) { garageFleet = garageNormalizeFleet({}); garageFleetOwner = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || ''; }
    garageState = garageFleet.bikes.find(bike => bike.id === garageFleet.activeBikeId);
}

function garageSerializeFleet(fleet, owner) {
    return JSON.stringify({ ...fleet, ownerIdentity: owner || '' });
}

function garageSetPrimaryFleet(serialized) {
    if (serialized.length > GARAGE_MAX_LOCAL_SNAPSHOT_CHARS) {
        throw new Error('garage-storage-limit');
    }
    if (garageStorageReady) {
        garagePrimaryFleetSnapshot = serialized;
        void garageQueueIndexedDbWrite(GARAGE_DB_PRIMARY_KEY, serialized);
        return;
    }
    localStorage.setItem(GARAGE_FLEET_STORAGE_KEY, serialized);
}

function garageAccountCacheOrder() {
    if (garageStorageReady) return garageAccountCacheOwners.slice();
    let order = [];
    try {
        const parsed = JSON.parse(localStorage.getItem(GARAGE_ACCOUNT_CACHE_INDEX_KEY) || 'null');
        if (Array.isArray(parsed)) order = parsed.filter(owner => typeof owner === 'string');
    } catch (error) {}
    if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
        const known = new Set(order);
        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);
            if (!key || key === GARAGE_ACCOUNT_CACHE_INDEX_KEY || !key.startsWith(GARAGE_ACCOUNT_CACHE_PREFIX)) continue;
            try {
                const owner = decodeURIComponent(key.slice(GARAGE_ACCOUNT_CACHE_PREFIX.length));
                if (!known.has(owner)) {
                    known.add(owner);
                    order.push(owner);
                }
            } catch (error) {}
        }
    }
    return [...new Set(order)];
}

function garageWriteAccountCache(owner, serialized, required = false) {
    if (typeof Cloud !== 'undefined' && Cloud.accountDeletionInProgress) return false;
    if (serialized.length > GARAGE_MAX_LOCAL_SNAPSHOT_CHARS) return false;
    const order = garageAccountCacheOrder().filter(cachedOwner => cachedOwner !== owner);
    if (garageStorageReady) {
        try {
            garageAccountCaches.set(owner, serialized);
            order.push(owner);
            while (order.length > GARAGE_MAX_ACCOUNT_CACHES) {
                const evictedOwner = order.shift();
                garageAccountCaches.delete(evictedOwner);
                garageSyncMetadata.delete(evictedOwner);
                void garageQueueIndexedDbWrite(garageDbAccountCacheKey(evictedOwner), null, true);
                void garageQueueIndexedDbWrite(garageDbSyncKey(evictedOwner), null, true);
            }
            garageAccountCacheOwners = order;
            void garageQueueIndexedDbWrite(garageDbAccountCacheKey(owner), serialized);
            void garageQueueIndexedDbWrite(GARAGE_DB_ACCOUNT_CACHE_INDEX_KEY, order);
            return true;
        } catch (error) {
            console.warn('No se pudo actualizar la copia del garaje:', error);
            if (required) throw error;
            return false;
        }
    }
    try {
        localStorage.setItem(GARAGE_ACCOUNT_CACHE_PREFIX + encodeURIComponent(owner), serialized);
        order.push(owner);
        while (order.length > GARAGE_MAX_ACCOUNT_CACHES) {
            const evictedOwner = order.shift();
            localStorage.removeItem(GARAGE_ACCOUNT_CACHE_PREFIX + encodeURIComponent(evictedOwner));
            localStorage.removeItem(garageSyncMetaKey(evictedOwner));
        }
        localStorage.setItem(GARAGE_ACCOUNT_CACHE_INDEX_KEY, JSON.stringify(order));
        return true;
    } catch (error) {
        console.warn('No se pudo actualizar la copia del garaje:', error);
        if (required) throw error;
        return false;
    }
}

function garagePersist() {
    if (typeof Cloud !== 'undefined' && Cloud.accountDeletionInProgress) return false;
    try {
        const owner = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '';
        if (owner !== garageFleetOwner) return false;
        const serialized = garageSerializeFleet(garageFleet, owner);
        garageSetPrimaryFleet(serialized);
        if (owner) garageWriteAccountCache(owner, serialized);
        garageQueueSync();
        garageQueueNotifications();
        return true;
    } catch (error) {
        console.warn('No se pudo guardar el garaje:', error);
        if (error.message === 'garage-storage-limit' && typeof document !== 'undefined') {
            garageShowStatus('El garaje supera el límite local de almacenamiento. Sincrónizalo o reduce datos antes de seguir editando.', 'error');
        }
        return false;
    }
}

function garageSyncSnapshot(value) {
    const fleet = garageNormalizeFleet(value);
    return JSON.stringify({
        version: 1,
        activeBikeId: fleet.activeBikeId,
        bikes: fleet.bikes.map(bike => ({
            id: bike.id, bikeName: bike.bikeName, intervalKm: bike.intervalKm, entries: bike.entries
        }))
    });
}

function garageStableJson(value) {
    if (Array.isArray(value)) return `[${value.map(garageStableJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${garageStableJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function garageSnapshotHasData(value) {
    const fleet = garageNormalizeFleet(value);
    return fleet.bikes.length > 1 || fleet.bikes.some(bike => bike.bikeName || bike.entries.length
        || bike.intervalKm !== GARAGE_DEFAULT_INTERVAL_KM);
}

function garageMergeSnapshots(baseText, localText, remoteText) {
    try {
        const base = JSON.parse(baseText);
        const local = JSON.parse(localText);
        const remote = JSON.parse(remoteText);
        const equal = (first, second) => JSON.stringify(first) === JSON.stringify(second);
        const mergeValue = (previous, current, other) => {
            if (equal(current, other)) return { value: current };
            if (equal(current, previous)) return { value: other };
            if (equal(other, previous)) return { value: current };
            return { conflict: true };
        };
        const indexById = values => {
            if (!Array.isArray(values)) return null;
            const result = new Map();
            for (const value of values) {
                if (!value || typeof value.id !== 'string' || !value.id || result.has(value.id)) return null;
                result.set(value.id, value);
            }
            return result;
        };
        const baseBikes = indexById(base.bikes);
        const localBikes = indexById(local.bikes);
        const remoteBikes = indexById(remote.bikes);
        if (!baseBikes || !localBikes || !remoteBikes) return null;
        const ids = new Set([...baseBikes.keys(), ...localBikes.keys(), ...remoteBikes.keys()]);
        const bikes = [];
        for (const id of ids) {
            const previous = baseBikes.get(id) || null;
            const current = localBikes.get(id) || null;
            const other = remoteBikes.get(id) || null;
            if (!previous || !current || !other) {
                const result = mergeValue(previous, current, other);
                if (result.conflict) return null;
                if (result.value) bikes.push(result.value);
                continue;
            }
            const bikeName = mergeValue(previous.bikeName, current.bikeName, other.bikeName);
            const intervalKm = mergeValue(previous.intervalKm, current.intervalKm, other.intervalKm);
            if (bikeName.conflict || intervalKm.conflict) return null;
            const baseEntries = indexById(previous.entries);
            const localEntries = indexById(current.entries);
            const remoteEntries = indexById(other.entries);
            if (!baseEntries || !localEntries || !remoteEntries) return null;
            const entries = [];
            for (const entryId of new Set([...baseEntries.keys(), ...localEntries.keys(), ...remoteEntries.keys()])) {
                const entry = mergeValue(baseEntries.get(entryId) || null, localEntries.get(entryId) || null, remoteEntries.get(entryId) || null);
                if (entry.conflict) return null;
                if (entry.value) entries.push(entry.value);
            }
            if (entries.length > 500) return null;
            bikes.push({ id, bikeName: bikeName.value, intervalKm: intervalKm.value, entries });
        }
        if (!bikes.length || bikes.length > 100) return null;
        const selected = mergeValue(base.activeBikeId, local.activeBikeId, remote.activeBikeId);
        const preferred = selected.conflict ? local.activeBikeId : selected.value;
        const activeBikeId = bikes.some(bike => bike.id === preferred) ? preferred : bikes[0].id;
        const merged = garageSyncSnapshot({ bikes, activeBikeId });
        return merged.length <= GARAGE_MAX_SYNC_SNAPSHOT_CHARS ? merged : null;
    } catch (error) { return null; }
}

function garageSyncIdentity(uid, server) {
    return JSON.stringify([server, uid]);
}

function garageSyncMetaKey(identity) {
    return GARAGE_ACCOUNT_SYNC_PREFIX + encodeURIComponent(identity);
}

function garageReadSyncMeta(identity) {
    try {
        const serialized = garageStorageReady
            ? garageSyncMetadata.get(identity) || '{}'
            : localStorage.getItem(garageSyncMetaKey(identity)) || '{}';
        const value = JSON.parse(serialized);
        return { revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
            baseline: typeof value.baseline === 'string' ? value.baseline : null };
    } catch (error) { return { revision: 0, baseline: null }; }
}

function garageWriteSyncMeta(identity, value) {
    const serialized = JSON.stringify(value);
    if (garageStorageReady) {
        garageSyncMetadata.set(identity, serialized);
        void garageQueueIndexedDbWrite(garageDbSyncKey(identity), serialized);
        return;
    }
    localStorage.setItem(garageSyncMetaKey(identity), serialized);
}

function garageSetSyncStatus(message, conflict = null) {
    garageSyncConflict = conflict;
    if (typeof document === 'undefined') return;
    const status = garageElement('garage-sync-status');
    if (status) status.textContent = message;
    const actions = garageElement('garage-sync-actions');
    if (actions) actions.hidden = !conflict;
}

function garageSwitchAccount(uid, server) {
    if (!garageFleet) garageLoadState();
    const identity = garageSyncIdentity(uid, server);
    const storedOwner = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY);
    if (storedOwner === identity && garageFleetOwner === identity) return;
    let previous = garageFleetOwner || storedOwner;
    if (!previous) {
        const previousPreferencesOwner = localStorage.getItem('mtb_pro_preferences_owner');
        const separator = previousPreferencesOwner ? previousPreferencesOwner.lastIndexOf('\n') : -1;
        if (separator > 0) {
            previous = garageSyncIdentity(previousPreferencesOwner.slice(separator + 1), previousPreferencesOwner.slice(0, separator));
        }
    }
    if (!localStorage.getItem(GARAGE_LEGACY_OWNER_KEY)) {
        localStorage.setItem(GARAGE_LEGACY_OWNER_KEY, previous || identity);
    }
    if (previous && previous !== identity) {
        const storedFleetText = garageStorageReady ? garagePrimaryFleetSnapshot : localStorage.getItem(GARAGE_FLEET_STORAGE_KEY);
        let storedFleetOwner = '';
        try { storedFleetOwner = JSON.parse(storedFleetText || '{}').ownerIdentity || ''; }
        catch (error) { console.warn('No se pudo leer el propietario del garaje:', error); }
        const oldBikes = garageFleet.bikes.map(bike => bike.id);
        garageNotificationQueue = garageNotificationQueue.then(async () => {
            const plugin = garageNotificationPlugin();
            if (plugin && typeof plugin.cancel === 'function') {
                await plugin.cancel({ notifications: oldBikes.flatMap(id => [
                    { id: garageNotificationId(id, 0) }, { id: garageNotificationId(id, 1) }
                ]) });
            }
        }).catch(error => console.warn('No se pudieron cancelar los avisos de la cuenta anterior:', error));
        if (storedFleetOwner ? storedFleetOwner === previous : !storedOwner || storedOwner === previous) {
            if (!garageWriteAccountCache(previous, garageSerializeFleet(garageFleet, previous), true)) {
                throw new Error('No se pudo guardar la copia del garaje antes de cambiar de cuenta.');
            }
        }
        const cached = storedFleetOwner === identity ? storedFleetText
            : garageStorageReady ? garageAccountCaches.get(identity) || null
                : localStorage.getItem(GARAGE_ACCOUNT_CACHE_PREFIX + encodeURIComponent(identity));
        const nextFleet = garageNormalizeFleet(cached ? JSON.parse(cached) : {});
        nextFleet.bikes.forEach(bike => { bike.usage = null; });
        garageSetPrimaryFleet(garageSerializeFleet(nextFleet, identity));
        localStorage.setItem(GARAGE_ACCOUNT_OWNER_KEY, identity);
        garageFleet = nextFleet;
        garageFleetOwner = identity;
        garageState = garageFleet.bikes.find(bike => bike.id === garageFleet.activeBikeId);
        garageSyncPromise = null;
        if (typeof document !== 'undefined') garageRender();
        garageQueueNotifications();
    } else {
        garageFleet.bikes.forEach(bike => { bike.usage = null; });
        garageSetPrimaryFleet(garageSerializeFleet(garageFleet, identity));
    }
    localStorage.setItem(GARAGE_ACCOUNT_OWNER_KEY, identity);
    garageFleetOwner = identity;
    garageWriteAccountCache(identity, garageSerializeFleet(garageFleet, identity));
    garageSetSyncStatus('Sincronización del garaje pendiente.');
}

function garageQueueSync(delay = 700) {
    if (!garageFleet || typeof Cloud === 'undefined' || !Cloud.loggedIn() || !navigator.onLine) return;
    const identity = garageSyncIdentity(Cloud.uid, Cloud.server);
    if (localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) !== identity) return;
    if (garageSyncTimer !== null) clearTimeout(garageSyncTimer);
    garageSyncTimer = setTimeout(() => {
        garageSyncTimer = null;
        void syncGarageMaintenance();
    }, delay);
}

function garageCancelSync() {
    if (garageSyncTimer !== null) clearTimeout(garageSyncTimer);
    garageSyncTimer = null;
    garageSyncPromise = null;
    garageSyncQueued = false;
    garageSyncRetryDelay = 5000;
    garageSetSyncStatus('El garaje se guarda en este móvil; inicia sesión para sincronizarlo.');
}

async function syncGarageMaintenance() {
    if (typeof Cloud === 'undefined' || !Cloud.loggedIn()) {
        garageSetSyncStatus('El garaje se guarda en este móvil; inicia sesión para sincronizarlo.');
        return false;
    }
    if (!navigator.onLine) {
        garageSetSyncStatus('Sin conexión: el garaje sigue guardado en este móvil.');
        return false;
    }
    if (garageSyncPromise) {
        garageSyncQueued = true;
        return garageSyncPromise;
    }
    const uid = Cloud.uid;
    const server = Cloud.server;
    const generation = Cloud.authGeneration;
    const identity = garageSyncIdentity(uid, server);
    if (localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) !== identity) return false;
    const isCurrent = () => Cloud.loggedIn() && Cloud.uid === uid && Cloud.server === server
        && Cloud.authGeneration === generation && localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) === identity;
    const task = (async () => {
        try {
            const localSnapshot = garageSyncSnapshot(garageFleet);
            if (garageFleet.bikes.length > 100 || localSnapshot.length > GARAGE_MAX_SYNC_SNAPSHOT_CHARS) {
                garageSetSyncStatus('El garaje supera el límite de sincronización. Elimina registros de mantenimiento para reducir su tamaño; tus datos siguen en este dispositivo.');
                return false;
            }
            const meta = garageReadSyncMeta(identity);
            const authorization = await Cloud.getSessionToken();
            if (!isCurrent()) return false;
            if (!authorization) throw new Error('No hay una sesión disponible.');
            const remote = await cloudApi('/api/mtb/garage', 'GET', null, { server, authorization });
            if (!isCurrent()) return false;
            if (garageSyncSnapshot(garageFleet) !== localSnapshot) { garageQueueSync(); return false; }
            if (!remote || !Number.isSafeInteger(remote.revision) || remote.revision < 0
                || (remote.snapshot !== null && typeof remote.snapshot !== 'string')) throw new Error('Respuesta de garaje no válida.');
            let remoteFleet = null;
            let remoteSnapshot = null;
            if (remote.snapshot !== null) {
                const parsed = JSON.parse(remote.snapshot);
                if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.bikes) || !parsed.bikes.length) throw new Error('El garaje de la cuenta no es válido.');
                remoteFleet = garageNormalizeFleet(parsed);
                if (remoteFleet.bikes.length !== parsed.bikes.length
                    || remoteFleet.bikes.some((bike, index) => !Array.isArray(parsed.bikes[index].entries)
                        || bike.entries.length !== parsed.bikes[index].entries.length
                        || new Set(bike.entries.map(entry => entry.id)).size !== bike.entries.length)
                    || garageStableJson(JSON.parse(garageSyncSnapshot(parsed))) !== garageStableJson(parsed)) {
                    throw new Error('El garaje de la cuenta contiene datos no válidos.');
                }
                remoteSnapshot = garageSyncSnapshot(remoteFleet);
            }
            const localChanged = meta.baseline !== null && localSnapshot !== meta.baseline;
            const remoteChanged = meta.baseline !== null && remoteSnapshot !== meta.baseline;
            const conflict = remoteSnapshot !== null && localSnapshot !== remoteSnapshot
                && (meta.baseline !== null ? localChanged && remoteChanged : garageSnapshotHasData(garageFleet));
            let uploadSnapshot = localSnapshot;
            let mergedSnapshot = null;
            if (conflict) {
                mergedSnapshot = meta.baseline === null ? null : garageMergeSnapshots(meta.baseline, localSnapshot, remoteSnapshot);
                if (!mergedSnapshot) {
                    garageSetSyncStatus('Hay versiones diferentes de tu garaje. Elige cuál conservar; se guardará una copia de la otra.',
                        { identity, localSnapshot, remoteSnapshot, revision: remote.revision });
                    return false;
                }
                uploadSnapshot = mergedSnapshot;
            }
            if (remoteSnapshot === null && meta.revision > 0) {
                garageSetSyncStatus('El garaje ya no aparece en la cuenta. Tus datos siguen en este dispositivo.');
                return false;
            }
            if (remoteSnapshot !== null && localSnapshot !== remoteSnapshot && !localChanged) {
                const restored = garageNormalizeFleet(remoteFleet);
                garageQueueRemovedBikeNotifications(garageFleet, restored);
                garageSetPrimaryFleet(garageSerializeFleet(restored, identity));
                garageWriteAccountCache(identity, garageSerializeFleet(restored, identity));
                garageFleet = restored;
                garageState = restored.bikes.find(bike => bike.id === restored.activeBikeId);
                garageWriteSyncMeta(identity, { revision: remote.revision, baseline: remoteSnapshot });
                if (typeof document !== 'undefined') garageRender();
                garageQueueNotifications();
                garageSyncRetryDelay = 5000;
                garageSetSyncStatus('Garaje sincronizado con tu cuenta.');
                return true;
            }
            if (remoteSnapshot === localSnapshot) {
                garageWriteSyncMeta(identity, { revision: remote.revision, baseline: remoteSnapshot });
                garageSyncRetryDelay = 5000;
                garageSetSyncStatus('Garaje sincronizado con tu cuenta.');
                return true;
            }
            const saved = await cloudApi('/api/mtb/garage', 'POST', { revision: remote.revision, snapshot: uploadSnapshot }, { server, authorization });
            if (!isCurrent()) return false;
            if (!saved || !Number.isSafeInteger(saved.revision) || saved.revision !== remote.revision + 1) throw new Error('Respuesta de garaje no válida.');
            const changedDuringUpload = garageSyncSnapshot(garageFleet) !== localSnapshot;
            if (mergedSnapshot && !changedDuringUpload) {
                const restored = garageNormalizeFleet(JSON.parse(mergedSnapshot));
                garageQueueRemovedBikeNotifications(garageFleet, restored);
                garageSetPrimaryFleet(garageSerializeFleet(restored, identity));
                garageWriteAccountCache(identity, garageSerializeFleet(restored, identity));
                garageFleet = restored;
                garageState = restored.bikes.find(bike => bike.id === restored.activeBikeId);
            }
            garageWriteSyncMeta(identity, {
                revision: saved.revision, baseline: mergedSnapshot && changedDuringUpload ? localSnapshot : uploadSnapshot
            });
            if (mergedSnapshot && !changedDuringUpload && typeof document !== 'undefined') garageRender();
            if (mergedSnapshot && !changedDuringUpload) garageQueueNotifications();
            garageSyncRetryDelay = 5000;
            if (changedDuringUpload) garageQueueSync();
            else garageSetSyncStatus('Garaje sincronizado con tu cuenta.');
            return true;
        } catch (error) {
            if (!isCurrent()) return false;
            console.warn('No se pudo sincronizar el garaje:', error);
            garageSetSyncStatus(error.status === 409
                ? 'El garaje cambió en otro dispositivo. Se conservan las dos versiones.'
                : error.status === 404
                    ? 'El servidor necesita la actualización del garaje. Tus datos siguen en este dispositivo.'
                : 'No se pudo sincronizar el garaje; tus datos siguen en este dispositivo.');
            if (error.status === 409 || error.retryable) {
                const delay = error.status === 409 ? 700 : garageSyncRetryDelay;
                if (error.status !== 409) garageSyncRetryDelay = Math.min(60000, garageSyncRetryDelay * 2);
                garageQueueSync(delay);
            }
            return false;
        }
    })();
    garageSyncPromise = task;
    try { return await task; }
    finally {
        if (garageSyncPromise === task) {
            garageSyncPromise = null;
            if (garageSyncQueued && isCurrent()) garageQueueSync();
            garageSyncQueued = false;
        }
    }
}

async function garageResolveSyncConflict(choice) {
    const conflict = garageSyncConflict;
    if (!conflict || (choice !== 'local' && choice !== 'remote') || typeof Cloud === 'undefined' || !Cloud.loggedIn()) return false;
    const uid = Cloud.uid;
    const server = Cloud.server;
    const generation = Cloud.authGeneration;
    const isCurrent = () => Cloud.loggedIn() && Cloud.uid === uid && Cloud.server === server
        && Cloud.authGeneration === generation && localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) === conflict.identity;
    if (!isCurrent()) return false;
    const message = choice === 'local'
        ? 'Se reemplazará el garaje de la cuenta por el de este móvil. Se guardará una copia de la versión de la cuenta en este móvil. ¿Continuar?'
        : 'Se reemplazará el garaje de este móvil por el de la cuenta. Se guardará una copia de la versión local en este móvil. ¿Continuar?';
    const confirmed = typeof modal === 'function'
        ? await modal({ title: 'Resolver diferencias del garaje', message, ok: 'Continuar', cancel: 'Cancelar' })
        : false;
    if (!confirmed || !isCurrent()) return false;
    try {
        const authorization = await Cloud.getSessionToken();
        if (!isCurrent() || !authorization) return false;
        const remote = await cloudApi('/api/mtb/garage', 'GET', null, { server, authorization });
        if (!isCurrent()) return false;
        if (!remote || remote.revision !== conflict.revision || typeof remote.snapshot !== 'string'
            || garageSyncSnapshot(JSON.parse(remote.snapshot)) !== conflict.remoteSnapshot
            || garageSyncSnapshot(garageFleet) !== conflict.localSnapshot) {
            garageSetSyncStatus('El garaje volvió a cambiar. Sincroniza de nuevo antes de elegir.');
            garageQueueSync();
            return false;
        }
        await garageStoreConflictBackup(conflict.identity, choice === 'local' ? remote.snapshot : conflict.localSnapshot);
        if (!isCurrent()) return false;
        if (garageSyncSnapshot(garageFleet) !== conflict.localSnapshot) {
            garageSetSyncStatus('El garaje volvió a cambiar. Sincroniza de nuevo antes de elegir.');
            garageQueueSync();
            return false;
        }
        if (choice === 'local') {
            const saved = await cloudApi('/api/mtb/garage', 'POST', {
                revision: remote.revision, snapshot: conflict.localSnapshot
            }, { server, authorization });
            if (!isCurrent()) return false;
            if (!saved || saved.revision !== remote.revision + 1) throw new Error('Respuesta de garaje no válida.');
            garageWriteSyncMeta(conflict.identity, {
                revision: saved.revision, baseline: conflict.localSnapshot
            });
            if (garageSyncSnapshot(garageFleet) !== conflict.localSnapshot) {
                garageSetSyncStatus('Hay cambios locales pendientes de sincronizar.');
                garageQueueSync();
                return true;
            }
        } else {
            const restored = garageNormalizeFleet(JSON.parse(remote.snapshot));
            garageQueueRemovedBikeNotifications(garageFleet, restored);
            garageSetPrimaryFleet(garageSerializeFleet(restored, conflict.identity));
            garageWriteAccountCache(conflict.identity, garageSerializeFleet(restored, conflict.identity));
            garageFleet = restored;
            garageState = restored.bikes.find(bike => bike.id === restored.activeBikeId);
            garageWriteSyncMeta(conflict.identity, {
                revision: remote.revision, baseline: conflict.remoteSnapshot
            });
            if (typeof document !== 'undefined') garageRender();
            garageQueueNotifications();
        }
        garageSetSyncStatus('Garaje sincronizado con tu cuenta.');
        return true;
    } catch (error) {
        if (!isCurrent()) return false;
        console.warn('No se pudo resolver el conflicto del garaje:', error);
        garageSetSyncStatus('No se pudo resolver el conflicto. Se conservan las dos versiones.', conflict);
        return false;
    }
}

function garageNotificationId(bikeId, slot) {
    let hash = 0;
    for (const character of String(bikeId)) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
    return 1000000000 + (hash % 400000000) * 2 + slot;
}

function garageNotificationPlugin() {
    const capacitor = typeof window !== 'undefined' ? window.Capacitor : null;
    if (!capacitor || typeof capacitor.isNativePlatform !== 'function' || !capacitor.isNativePlatform()) return null;
    return capacitor.Plugins && capacitor.Plugins.LocalNotifications || null;
}

function garageQueueRemovedBikeNotifications(previous, next) {
    const retained = new Set(next.bikes.map(bike => bike.id));
    const removed = previous.bikes.filter(bike => !retained.has(bike.id));
    if (!removed.length) return;
    garageNotificationQueue = garageNotificationQueue.then(async () => {
        const plugin = garageNotificationPlugin();
        if (plugin && typeof plugin.cancel === 'function') {
            await plugin.cancel({ notifications: removed.flatMap(bike => [
                { id: garageNotificationId(bike.id, 0) }, { id: garageNotificationId(bike.id, 1) }
            ]) });
        }
    }).catch(error => console.warn('No se pudieron cancelar los avisos de bicicletas retiradas:', error));
}

function garageQueueNotifications() {
    if (localStorage.getItem(GARAGE_NOTIFICATIONS_KEY) !== '1' || !garageFleet) return;
    const identity = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '';
    const snapshot = garageNotificationFleet(identity);
    garageNotificationQueue = garageNotificationQueue.then(() => garageScheduleNotifications(snapshot, identity))
        .catch(error => console.warn('No se pudieron programar los avisos del garaje:', error));
}

function garageNotificationFleet(identity) {
    const snapshot = garageNormalizeFleet(garageFleet);
    if (typeof savedRoutes !== 'undefined' && Array.isArray(savedRoutes)) {
        const legacyOwner = localStorage.getItem(GARAGE_LEGACY_OWNER_KEY);
        snapshot.bikes.forEach(bike => {
            if (!bike.usage) bike.usage = garageBuildUsage(garageRoutesForBike(savedRoutes, bike.id, identity, legacyOwner), bike.entries);
        });
    }
    return snapshot;
}

async function garageScheduleNotifications(fleet, identity = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '') {
    const plugin = garageNotificationPlugin();
    if (!plugin || typeof plugin.schedule !== 'function' || typeof plugin.cancel !== 'function') return false;
    const permission = await plugin.checkPermissions();
    if (!permission || permission.display !== 'granted') return false;
    for (const bike of fleet.bikes) {
        const label = bike.bikeName || 'Tu bicicleta';
        const tubelessId = garageNotificationId(bike.id, 0);
        const dueId = garageNotificationId(bike.id, 1);
        const tubeless = garageLatestEntry(bike.entries, 'tubeless');
        const dueAt = tubeless ? garageAddMonths(tubeless.at, GARAGE_TUBELESS_INTERVAL_MONTHS) : 0;
        await plugin.cancel({ notifications: [{ id: tubelessId }] });
        if (dueAt > Date.now()) {
            await plugin.schedule({ notifications: [{
                id: tubelessId,
                title: 'Mantenimiento de la bicicleta',
                body: `${label}: toca renovar el líquido tubeless.`,
                schedule: { at: new Date(dueAt) }
            }] });
        }
        const due = garagePreventiveAlerts(bike).filter(alert => alert.state === 'due');
        const markerKey = `${GARAGE_NOTIFICATIONS_KEY}_sent_${encodeURIComponent(identity)}_${bike.id}`;
        const marker = due.map(alert => `${alert.type}:${garageLatestEntry(bike.entries, alert.type)?.id || ''}`).join('|');
        if (!marker) {
            await plugin.cancel({ notifications: [{ id: dueId }] });
            localStorage.removeItem(markerKey);
        }
        else if (localStorage.getItem(markerKey) !== marker) {
            await plugin.schedule({ notifications: [{
                id: dueId,
                title: 'Mantenimiento de la bicicleta',
                body: `${label}: revisa ${due.map(alert => alert.label.toLowerCase()).join(', ')}.`,
                schedule: { at: new Date(Date.now() + 1000) }
            }] });
            localStorage.setItem(markerKey, marker);
        }
    }
    return true;
}

async function garageEnableNotifications() {
    const plugin = garageNotificationPlugin();
    if (!plugin || typeof plugin.requestPermissions !== 'function') {
        garageShowStatus('Los avisos del sistema están disponibles en la aplicación móvil compatible.', 'error');
        return;
    }
    const identity = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '';
    let fleet = null;
    try {
        const permission = await plugin.requestPermissions();
        if (!permission || permission.display !== 'granted') {
            garageShowStatus('No se ha concedido permiso para los avisos.', 'error');
            return;
        }
        if ((localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '') !== identity) return;
        const pending = JSON.parse(localStorage.getItem(GARAGE_NOTIFICATIONS_CLEANUP_KEY) || '[]');
        if (pending.length) {
            await plugin.cancel({ notifications: pending.map(id => ({ id })) });
            localStorage.removeItem(GARAGE_NOTIFICATIONS_CLEANUP_KEY);
        }
        localStorage.setItem(GARAGE_NOTIFICATIONS_KEY, '1');
        fleet = garageNotificationFleet(identity);
        const scheduled = garageNotificationQueue.then(() => {
            if ((localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '') !== identity) return false;
            return garageScheduleNotifications(fleet, identity);
        });
        garageNotificationQueue = scheduled.catch(error => console.warn('No se pudieron programar los avisos del garaje:', error));
        if (!await scheduled) {
            if ((localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '') !== identity) return;
            localStorage.removeItem(GARAGE_NOTIFICATIONS_KEY);
            throw new Error('No se pudieron programar los avisos.');
        }
        garageRenderNotificationControl();
        garageShowStatus('Avisos de mantenimiento activados.', 'success');
    } catch (error) {
        if ((localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '') !== identity) return;
        console.warn('No se pudieron activar los avisos de mantenimiento:', error);
        localStorage.removeItem(GARAGE_NOTIFICATIONS_KEY);
        try {
            const previous = JSON.parse(localStorage.getItem(GARAGE_NOTIFICATIONS_CLEANUP_KEY) || '[]');
            const ids = [...new Set([...previous, ...(fleet || garageFleet).bikes.flatMap(bike => [
                garageNotificationId(bike.id, 0), garageNotificationId(bike.id, 1)
            ])])];
            localStorage.setItem(GARAGE_NOTIFICATIONS_CLEANUP_KEY, JSON.stringify(ids));
            await plugin.cancel({ notifications: ids.map(id => ({ id })) });
            localStorage.removeItem(GARAGE_NOTIFICATIONS_CLEANUP_KEY);
        } catch (cancelError) {
            console.warn('No se pudieron cancelar los avisos parcialmente programados:', cancelError);
        }
        garageRenderNotificationControl();
        garageShowStatus('No se pudieron activar los avisos de mantenimiento.', 'error');
    }
}

function garageRenderNotificationControl() {
    const button = garageElement('garage-notifications-enable');
    if (!button) return;
    const enabled = localStorage.getItem(GARAGE_NOTIFICATIONS_KEY) === '1';
    button.textContent = enabled ? 'Desactivar notificaciones' : 'Activar notificaciones';
    button.setAttribute('aria-pressed', String(enabled));
}

async function garageToggleNotifications() {
    if (garageNotificationTransition) return;
    garageNotificationTransition = true;
    try { await garageToggleNotificationsOnce(); }
    finally { garageNotificationTransition = false; }
}

async function garageToggleNotificationsOnce() {
    if (localStorage.getItem(GARAGE_NOTIFICATIONS_KEY) !== '1') return garageEnableNotifications();
    const plugin = garageNotificationPlugin();
    if (!plugin || typeof plugin.cancel !== 'function') {
        garageShowStatus('No se pudieron cancelar los avisos de mantenimiento.', 'error');
        return;
    }
    try {
        localStorage.removeItem(GARAGE_NOTIFICATIONS_KEY);
        await garageNotificationQueue;
        await plugin.cancel({ notifications: garageFleet.bikes.flatMap(bike => [
            { id: garageNotificationId(bike.id, 0) },
            { id: garageNotificationId(bike.id, 1) }
        ]) });
        const identity = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) || '';
        garageFleet.bikes.forEach(bike => localStorage.removeItem(`${GARAGE_NOTIFICATIONS_KEY}_sent_${encodeURIComponent(identity)}_${bike.id}`));
        garageRenderNotificationControl();
        garageShowStatus('Avisos de mantenimiento desactivados.', 'success');
    } catch (error) {
        localStorage.setItem(GARAGE_NOTIFICATIONS_KEY, '1');
        console.warn('No se pudieron cancelar los avisos de mantenimiento:', error);
        garageShowStatus('No se pudieron cancelar los avisos de mantenimiento.', 'error');
    }
}

function garageCurrentRoutes() {
    return garageRoutesForCurrentBike(typeof savedRoutes !== 'undefined' && Array.isArray(savedRoutes) ? savedRoutes : []);
}

function garageRoutesForBike(routes, bikeId, identity, legacyOwner) {
    return (Array.isArray(routes) ? routes : []).filter(route => {
        if (!route || (route.garageBikeId || 'default') !== bikeId) return false;
        if (identity === undefined) return true;
        let owner = route.garageOwnerIdentity || '';
        if (!owner && route.remoteOwnerId && route.remoteServer) owner = garageSyncIdentity(route.remoteOwnerId, route.remoteServer);
        if (!owner) owner = legacyOwner || '';
        return owner === (identity || '');
    });
}

function garageRoutesForCurrentBike(routes) {
    return garageRoutesForBike(routes, garageState.id, localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY),
        localStorage.getItem(GARAGE_LEGACY_OWNER_KEY));
}

function garageStoreUsage(usage) {
    const previous = garageState.usage;
    garageState.usage = usage;
    if (garagePersist()) return true;
    garageState.usage = previous;
    return false;
}

function garageRebuildUsageCache(routes = garageCurrentRoutes()) {
    return garageStoreUsage(garageBuildUsage(routes, garageState.entries));
}

function garageEnsureUsageCache(routes = garageCurrentRoutes()) {
    if (garageState.usage) return true;
    try {
        if (garageRebuildUsageCache(routes)) return true;
        garageShowStatus('No se pudo guardar el cálculo de mantenimiento en este dispositivo.', 'error');
    } catch (error) {
        console.warn('No se pudieron calcular los avisos preventivos:', error);
        garageShowStatus('No se pudieron calcular los avisos de mantenimiento.', 'error');
    }
    return false;
}

function garageRoutesChanged(routes = garageCurrentRoutes()) {
    garageFleet.bikes.forEach(bike => { if (bike !== garageState) bike.usage = null; });
    if (!garageState.usage) return garagePersist();
    try {
        return garageRebuildUsageCache(garageRoutesForCurrentBike(routes));
    } catch (error) {
        console.warn('No se pudo actualizar el uso de mantenimiento tras cambiar las rutas:', error);
        return false;
    }
}

function garageRouteSaved(route) {
    if (!route || route.kind === 'imported') return true;
    const owner = localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY);
    if (!garageRoutesForBike([route], route.garageBikeId || 'default', owner,
        localStorage.getItem(GARAGE_LEGACY_OWNER_KEY)).length) return true;
    if ((route.garageBikeId || 'default') !== garageState.id) {
        const bike = garageFleet.bikes.find(item => item.id === (route.garageBikeId || 'default'));
        if (!bike) return true;
        bike.usage = null;
        return garagePersist();
    }
    const routes = garageCurrentRoutes();
    if (!garageState.usage) return garageEnsureUsageCache(routes);
    const routeId = Number(route.id);
    if (!Number.isSafeInteger(routeId) || routeId <= garageState.usage.latestRouteId) {
        return garageRoutesChanged(routes);
    }
    try {
        const metrics = garageRideMetrics(route);
        if (!metrics) return true;
        const usage = {
            ...garageState.usage,
            componentKm: { ...garageState.usage.componentKm }
        };
        garageAccumulateRideUsage(usage, metrics, garageMaintenanceBaselines(garageState.entries));
        return garageStoreUsage(usage);
    } catch (error) {
        console.warn('No se pudo actualizar el uso de mantenimiento tras guardar la ruta:', error);
        return false;
    }
}

function garageSaveEntries(entries) {
    const previousEntries = garageState.entries;
    const previousUsage = garageState.usage;
    let nextUsage = previousUsage;
    if (previousUsage) nextUsage = garageBuildUsage(garageCurrentRoutes(), entries);
    garageState.entries = entries;
    garageState.usage = nextUsage;
    if (garagePersist()) return true;
    garageState.entries = previousEntries;
    garageState.usage = previousUsage;
    return false;
}

function garageShowStatus(message, state = '') {
    const status = garageElement('garage-status');
    if (!status) return;
    status.textContent = message;
    if (state) status.dataset.state = state;
    else delete status.dataset.state;
}

function garageRenderPhoto() {
    if (typeof document === 'undefined') return;
    const image = garageElement('garage-photo');
    const placeholder = garageElement('garage-photo-placeholder');
    const remove = garageElement('garage-photo-remove');
    const change = garageElement('garage-photo-change');
    let src = '';
    try { src = localStorage.getItem(GARAGE_PHOTO_KEY) || ''; } catch (error) {}
    if (image) {
        if (src) image.src = src; else image.removeAttribute('src');
        image.hidden = !src;
    }
    if (placeholder) placeholder.hidden = !!src;
    if (remove) remove.hidden = !src;
    if (change) change.textContent = src ? 'Cambiar foto' : 'Añadir foto';
}

function garagePhotoAccountIdentity(uid, server) {
    return uid && server ? JSON.stringify([server, uid]) : '';
}

function garagePhotoPendingKey(identity) {
    return `${GARAGE_PHOTO_PENDING_PREFIX}${encodeURIComponent(identity)}`;
}

function garageLocalStorageKeys(prefix) {
    const keys = [];
    if (typeof localStorage.length !== 'number' || typeof localStorage.key !== 'function') return keys;
    for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (typeof key === 'string' && key.startsWith(prefix)) keys.push(key);
    }
    return keys;
}

function garageStorePendingPhoto(identity, pending) {
    const key = garagePhotoPendingKey(identity);
    const existing = localStorage.getItem(key);
    if (existing === null && garageLocalStorageKeys(GARAGE_PHOTO_PENDING_PREFIX).length >= GARAGE_MAX_PENDING_PHOTO_ACCOUNTS) {
        throw new Error('Hay una foto de bici pendiente de sincronizar para otra cuenta. Conéctate y sincronízala antes de guardar otra foto offline.');
    }
    const serialized = JSON.stringify(pending);
    const maximumChars = Math.ceil(GARAGE_PHOTO_MAX_BYTES * 4 / 3) + 128;
    if (serialized.length > maximumChars) throw new Error('La foto pendiente supera el límite local permitido.');
    localStorage.setItem(key, serialized);
    if (typeof syncOutboxEnqueue === 'function') {
        syncOutboxEnqueue({ type: 'garage-photo', key: identity, priority: 15 });
    }
    return true;
}

async function garageStoreConflictBackup(identity, snapshot) {
    if (typeof snapshot !== 'string' || snapshot.length > GARAGE_MAX_SYNC_SNAPSHOT_CHARS) {
        throw new Error('La copia de conflicto del garaje supera el límite local permitido.');
    }
    if (garageStorageReady) {
        await garageStorageWriteQueue;
        await DB.kvSet(GARAGE_DB_CONFLICT_BACKUP_KEY, { identity, snapshot, savedAt: Date.now() });
        return;
    }
    const key = `${GARAGE_CONFLICT_BACKUP_PREFIX}${Date.now()}-${garageConflictBackupSequence++}_${encodeURIComponent(identity)}`;
    localStorage.setItem(key, snapshot);
    const backups = garageLocalStorageKeys(GARAGE_CONFLICT_BACKUP_PREFIX).sort((left, right) => {
        const leftTime = Number(left.slice(GARAGE_CONFLICT_BACKUP_PREFIX.length).split('-')[0]) || 0;
        const rightTime = Number(right.slice(GARAGE_CONFLICT_BACKUP_PREFIX.length).split('-')[0]) || 0;
        return leftTime - rightTime;
    });
    while (backups.length > GARAGE_MAX_CONFLICT_BACKUPS) {
        localStorage.removeItem(backups.shift());
    }
}

function garagePhotoRemoteKey(identity) {
    return `${GARAGE_PHOTO_REMOTE_PREFIX}${encodeURIComponent(identity)}`;
}

async function clearDeletedAccountGarageData(server, uid) {
    if (!server || !uid) throw new Error('account-delete-identity-required');
    const identity = garageSyncIdentity(uid, server);
    const encoded = encodeURIComponent(identity);
    if (typeof DB === 'undefined' || !DB) throw new Error('garage-storage-unavailable');
    if (!DB.db) {
        if (typeof DB.open !== 'function') throw new Error('garage-storage-unavailable');
        await DB.open();
    }
    if (!garageStorageReady) {
        if (typeof garageInitializeStorage !== 'function') throw new Error('garage-storage-not-initialized');
        const initialized = await garageInitializeStorage();
        if (!initialized || !garageStorageReady) throw new Error('garage-storage-not-initialized');
    }
    if (!DB.db) throw new Error('garage-storage-unavailable');

    await garageStorageWriteQueue;
    await DB.kvDel(garageDbAccountCacheKey(identity));
    await DB.kvDel(garageDbSyncKey(identity));
    const owners = await DB.kvGet(GARAGE_DB_ACCOUNT_CACHE_INDEX_KEY);
    if (Array.isArray(owners)) {
        const next = owners.filter(owner => owner !== identity);
        if (next.length) await DB.kvSet(GARAGE_DB_ACCOUNT_CACHE_INDEX_KEY, next);
        else await DB.kvDel(GARAGE_DB_ACCOUNT_CACHE_INDEX_KEY);
    }
    const backup = await DB.kvGet(GARAGE_DB_CONFLICT_BACKUP_KEY);
    if (backup && backup.identity === identity) await DB.kvDel(GARAGE_DB_CONFLICT_BACKUP_KEY);
    [
        GARAGE_ACCOUNT_CACHE_PREFIX + encoded,
        garageSyncMetaKey(identity),
        GARAGE_PHOTO_PENDING_PREFIX + encoded,
        GARAGE_PHOTO_REMOTE_PREFIX + encoded
    ].forEach(key => localStorage.removeItem(key));
    garageLocalStorageKeys(GARAGE_CONFLICT_BACKUP_PREFIX).forEach(key => {
        if (key.endsWith('_' + encoded)) localStorage.removeItem(key);
    });
    try {
        const legacyOrder = JSON.parse(localStorage.getItem(GARAGE_ACCOUNT_CACHE_INDEX_KEY) || '[]');
        if (Array.isArray(legacyOrder)) {
            const nextOrder = legacyOrder.filter(owner => owner !== identity);
            if (nextOrder.length) localStorage.setItem(GARAGE_ACCOUNT_CACHE_INDEX_KEY, JSON.stringify(nextOrder));
            else localStorage.removeItem(GARAGE_ACCOUNT_CACHE_INDEX_KEY);
        }
    } catch (_) { localStorage.removeItem(GARAGE_ACCOUNT_CACHE_INDEX_KEY); }
    if (localStorage.getItem(GARAGE_ACCOUNT_OWNER_KEY) === identity || garageFleetOwner === identity) {
        localStorage.removeItem(GARAGE_ACCOUNT_OWNER_KEY);
        localStorage.removeItem(GARAGE_FLEET_STORAGE_KEY);
        localStorage.removeItem(GARAGE_STORAGE_KEY);
        if (garageStorageReady) {
            await DB.kvDel(GARAGE_DB_PRIMARY_KEY);
            garagePrimaryFleetSnapshot = '';
        }
        garageFleetOwner = '';
        garageFleet = garageNormalizeFleet({});
        garageState = garageFleet.bikes[0];
    }
    if (localStorage.getItem(GARAGE_PHOTO_OWNER_KEY) === identity) {
        localStorage.removeItem(GARAGE_PHOTO_KEY);
        localStorage.removeItem(GARAGE_PHOTO_OWNER_KEY);
    }
    garageAccountCaches.delete(identity);
    garageAccountCacheOwners = garageAccountCacheOwners.filter(owner => owner !== identity);
    garageSyncMetadata.delete(identity);
    if (typeof garageRender === 'function') garageRender();
    return true;
}

function garageCurrentPhotoIdentity() {
    if (typeof Cloud !== 'undefined' && Cloud.loggedIn()) {
        return garagePhotoAccountIdentity(Cloud.uid, Cloud.server);
    }
    const owner = localStorage.getItem(GARAGE_PHOTO_OWNER_KEY);
    if (owner) return owner;
    const lastUid = localStorage.getItem('mtb_pro_avatar_last_uid');
    return lastUid && typeof Cloud !== 'undefined'
        ? garagePhotoAccountIdentity(lastUid, Cloud.server)
        : '';
}

function garageRefreshPhotoViews() {
    garageRenderPhoto();
    if (typeof profileRender === 'function') profileRender();
}

function garageReportPhotoSyncFailure(error) {
    console.warn('No se pudo sincronizar la foto de la bici:', error);
    garageShowStatus(
        `Foto guardada localmente; no se pudo sincronizar: ${error && error.message ? error.message : 'error del servidor.'}`,
        'error'
    );
}

function garageHandleAccountSession(uid, server) {
    const identity = garagePhotoAccountIdentity(uid, server);
    const owner = localStorage.getItem(GARAGE_PHOTO_OWNER_KEY);
    if (owner && owner !== identity) {
        localStorage.removeItem(GARAGE_PHOTO_KEY);
        localStorage.removeItem(GARAGE_PHOTO_OWNER_KEY);
        garageRefreshPhotoViews();
    }
    try {
        garageSwitchAccount(uid, server);
    } catch (error) {
        let cached = null;
        try {
            const primary = JSON.parse((garageStorageReady ? garagePrimaryFleetSnapshot : localStorage.getItem(GARAGE_FLEET_STORAGE_KEY)) || 'null');
            cached = primary && primary.ownerIdentity === identity ? primary
                : garageStorageReady ? JSON.parse(garageAccountCaches.get(identity) || 'null')
                    : JSON.parse(localStorage.getItem(GARAGE_ACCOUNT_CACHE_PREFIX + encodeURIComponent(identity)) || 'null');
        }
        catch (cacheError) { console.warn('No se pudo leer la copia del garaje:', cacheError); }
        garageFleet = garageNormalizeFleet(cached || {});
        garageFleet.bikes.forEach(bike => { bike.usage = null; });
        garageFleetOwner = identity;
        garageState = garageFleet.bikes.find(bike => bike.id === garageFleet.activeBikeId);
        if (typeof document !== 'undefined') garageRender();
        throw error;
    }
}

function garagePhotoSyncIsCurrent(uid, server, generation) {
    return typeof Cloud !== 'undefined'
        && Cloud.loggedIn()
        && Cloud.uid === uid
        && Cloud.server === server
        && Cloud.authGeneration === generation;
}

function garagePhotoBlobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('No se pudo guardar la foto de la bici.'));
        reader.readAsDataURL(blob);
    });
}

async function garageCacheRemotePhoto(record, uid, server, generation, identity) {
    const rawName = record.bikePhoto;
    if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') {
        throw new Error('El servidor devolvió un nombre de foto no válido.');
    }
    const remoteName = rawName || '';
    const photoKey = garagePhotoRemoteKey(identity);
    const pendingKey = garagePhotoPendingKey(identity);
    if (!remoteName) {
        localStorage.removeItem(GARAGE_PHOTO_KEY);
        localStorage.removeItem(GARAGE_PHOTO_OWNER_KEY);
        localStorage.removeItem(photoKey);
        garageRefreshPhotoViews();
        return true;
    }
    if (localStorage.getItem(GARAGE_PHOTO_OWNER_KEY) === identity
        && localStorage.getItem(photoKey) === remoteName
        && localStorage.getItem(GARAGE_PHOTO_KEY)) return true;

    const tokenResult = await cloudApi('/api/files/token', 'POST', null, { server });
    if (!garagePhotoSyncIsCurrent(uid, server, generation) || localStorage.getItem(pendingKey)) return false;
    if (!tokenResult || typeof tokenResult.token !== 'string' || !tokenResult.token) {
        throw new Error('El servidor no devolvió un token para descargar la foto de la bici.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
        const url = `${server}/api/files/users/${encodeURIComponent(uid)}/${encodeURIComponent(remoteName)}?token=${encodeURIComponent(tokenResult.token)}`;
        response = await fetch(url, {
            signal: controller.signal,
            credentials: 'omit',
            cache: 'no-store',
            redirect: 'error'
        });
    } catch (error) {
        if (error && (error.status === undefined || error.name === 'AbortError')) error.retryable = true;
        throw error;
    } finally {
        clearTimeout(timer);
    }
    if (!response.ok) {
        const error = new Error('No se pudo descargar la foto de la bici de la cuenta.');
        error.status = response.status;
        error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw error;
    }
    const blob = await response.blob();
    if (blob.type.toLowerCase() !== 'image/jpeg' || blob.size > GARAGE_PHOTO_MAX_BYTES) {
        throw new Error('El servidor devolvió una foto de la bici no válida.');
    }
    const dataUrl = await garagePhotoBlobToDataUrl(blob);
    if (!garagePhotoSyncIsCurrent(uid, server, generation) || localStorage.getItem(pendingKey)) return false;
    localStorage.setItem(GARAGE_PHOTO_KEY, dataUrl);
    localStorage.setItem(GARAGE_PHOTO_OWNER_KEY, identity);
    localStorage.setItem(photoKey, remoteName);
    garageRefreshPhotoViews();
    return true;
}

function syncPendingGaragePhoto() {
    if (typeof Cloud === 'undefined' || !Cloud.loggedIn()) return Promise.resolve(false);
    const uid = Cloud.uid;
    const server = Cloud.server;
    const generation = Cloud.authGeneration;
    const identity = garagePhotoAccountIdentity(uid, server);
    const sync = garagePhotoSyncQueue.then(() =>
        garageSyncPendingPhotoNow(uid, server, generation, identity));
    garagePhotoSyncQueue = sync.catch(() => {});
    return sync;
}

async function garageSyncPendingPhotoNow(uid, server, generation, identity) {
    if (!identity || !navigator.onLine || !garagePhotoSyncIsCurrent(uid, server, generation)) return false;
    const record = await Cloud.refreshSession();
    if (!record || record.id !== uid || !garagePhotoSyncIsCurrent(uid, server, generation)) return false;
    if (record.bikePhoto !== undefined && record.bikePhoto !== null
        && typeof record.bikePhoto !== 'string') {
        throw new Error('El servidor devolvió un nombre de foto no válido.');
    }

    const pendingKey = garagePhotoPendingKey(identity);
    const remoteKey = garagePhotoRemoteKey(identity);
    let pendingValue = localStorage.getItem(pendingKey);
    if (!pendingValue) {
        const localPhoto = localStorage.getItem(GARAGE_PHOTO_KEY) || '';
        const owner = localStorage.getItem(GARAGE_PHOTO_OWNER_KEY) || '';
        const remoteName = record.bikePhoto || '';
        if (!remoteName && localPhoto && (!owner || owner === identity) && !localStorage.getItem(remoteKey)) {
            garageStorePendingPhoto(identity, { photo: localPhoto });
            pendingValue = localStorage.getItem(pendingKey);
            localStorage.setItem(GARAGE_PHOTO_OWNER_KEY, identity);
        } else {
            return garageCacheRemotePhoto(record, uid, server, generation, identity);
        }
    }

    let pending;
    try { pending = JSON.parse(pendingValue); }
    catch (error) { throw new Error('La foto pendiente del Garaje está dañada y no se ha sincronizado.'); }
    if (!pending || typeof pending !== 'object' || Array.isArray(pending)
        || (pending.remove === true && Object.prototype.hasOwnProperty.call(pending, 'photo'))
        || (pending.remove !== true && typeof pending.photo !== 'string')) {
        throw new Error('La foto pendiente del Garaje tiene un formato no válido.');
    }
    if (pending.photo && !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(pending.photo)) {
        throw new Error('La foto pendiente del Garaje no es una imagen JPEG válida.');
    }
    if (pending.remove === true && !record.bikePhoto) {
        localStorage.removeItem(pendingKey);
        localStorage.removeItem(remoteKey);
        localStorage.removeItem(GARAGE_PHOTO_KEY);
        localStorage.removeItem(GARAGE_PHOTO_OWNER_KEY);
        garageRefreshPhotoViews();
        return true;
    }

    const form = new FormData();
    if (pending.remove === true) {
        form.append('bikePhoto', '');
    } else {
        const base64 = pending.photo.slice('data:image/jpeg;base64,'.length);
        let binary;
        try {
            binary = atob(base64);
        } catch (error) {
            throw new Error('La foto pendiente del Garaje no es una imagen JPEG válida.');
        }
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) {
            bytes[index] = binary.charCodeAt(index);
        }
        const blob = new Blob([bytes], { type: 'image/jpeg' });
        if (blob.type.toLowerCase() !== 'image/jpeg' || blob.size > GARAGE_PHOTO_MAX_BYTES) {
            throw new Error('La foto preparada no cumple el límite de tamaño del servidor.');
        }
        form.append('bikePhoto', blob, 'bike-photo.jpg');
    }
    if (!garagePhotoSyncIsCurrent(uid, server, generation)) return false;
    const updated = await cloudApi(
        `/api/collections/users/records/${encodeURIComponent(uid)}`,
        'PATCH',
        form,
        { server, timeoutMs: 60000 }
    );
    if (!garagePhotoSyncIsCurrent(uid, server, generation)
        || localStorage.getItem(pendingKey) !== pendingValue) return false;
    if (!updated || updated.id !== uid || !Object.prototype.hasOwnProperty.call(updated, 'bikePhoto')
        || typeof updated.bikePhoto !== 'string'
        || (pending.remove === true ? updated.bikePhoto !== '' : !updated.bikePhoto)) {
        throw new Error('El servidor no confirmó el cambio de la foto de la bici.');
    }

    if (pending.remove === true) {
        localStorage.removeItem(GARAGE_PHOTO_KEY);
        localStorage.removeItem(GARAGE_PHOTO_OWNER_KEY);
        localStorage.removeItem(remoteKey);
    } else {
        localStorage.setItem(GARAGE_PHOTO_KEY, pending.photo);
        localStorage.setItem(GARAGE_PHOTO_OWNER_KEY, identity);
        localStorage.setItem(remoteKey, updated.bikePhoto);
    }
    localStorage.removeItem(pendingKey);
    garageRefreshPhotoViews();
    return true;
}

function garageRenderSummary() {
    const routes = garageCurrentRoutes();
    garageEnsureUsageCache(routes);
    const summary = garageSummary(garageState, routes);
    const text = garageElement('garage-summary-text');
    const bar = garageElement('garage-progress-bar');
    const card = document.querySelector('.garage-summary-card');
    let state = 'empty';
    if (text) {
        if (!summary.lastRevision) {
            text.textContent = 'Aún no has registrado ninguna revisión general. Añade una para empezar a contar los kilómetros.';
        } else if (summary.remainingKm > 0) {
            state = summary.progress >= 0.9 ? 'soon' : 'ok';
            text.textContent = `Te quedan ${garageFormatKm(summary.remainingKm)}. Última revisión el ${garageFormatDate(summary.lastRevision.date)}.`;
        } else {
            state = 'due';
            text.textContent = `Toca revisión: llevas ${garageFormatKm(summary.kmSinceRevision)} desde el ${garageFormatDate(summary.lastRevision.date)}.`;
        }
    }
    if (card) card.dataset.state = state;
    if (bar) bar.style.width = `${Math.round(summary.progress * 100)}%`;
    const kmSince = garageElement('garage-km-since');
    if (kmSince) kmSince.textContent = summary.lastRevision ? garageFormatKm(summary.kmSinceRevision) : '—';
    const kmTotal = garageElement('garage-km-total');
    if (kmTotal) kmTotal.textContent = garageFormatKm(summary.totalKm);
    const costTotal = garageElement('garage-cost-total');
    if (costTotal) costTotal.textContent = garageFormatCost(summary.costTotal);
    const interval = garageElement('garage-interval');
    if (interval && document.activeElement !== interval) interval.value = String(garageState.intervalKm);

    const list = garageElement('garage-components');
    if (list) {
        list.replaceChildren(...summary.components.map(component => {
            const item = document.createElement('li');
            const name = document.createElement('strong');
            name.textContent = component.label;
            const detail = document.createElement('span');
            detail.textContent = `${garageFormatKm(component.km)} desde el ${garageFormatDate(component.date)}`;
            item.append(name, detail);
            return item;
        }));
        list.hidden = !summary.components.length;
    }
    const preventiveList = garageElement('garage-preventive-alerts');
    if (preventiveList) {
        preventiveList.replaceChildren(...garagePreventiveAlerts(garageState).map(alert => {
            const item = document.createElement('li');
            item.dataset.state = alert.state;
            const title = document.createElement('strong');
            title.textContent = alert.label;
            const detail = document.createElement('span');
            detail.textContent = alert.message;
            item.append(title, detail);
            return item;
        }));
    }
}

function garageRenderHistory() {
    const list = garageElement('garage-history');
    const empty = garageElement('garage-history-empty');
    if (!list) return;
    const routes = garageCurrentRoutes();
    const rides = garageRides(routes);
    list.replaceChildren(...garageState.entries.map(entry => {
        const item = document.createElement('li');
        item.className = 'garage-history-item';
        const body = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = GARAGE_TYPES[entry.type];
        const meta = document.createElement('span');
        const parts = [garageFormatDate(entry.date), `hace ${garageFormatKm(garageKmSince(rides, entry.at))}`];
        if (entry.cost) parts.push(garageFormatCost(entry.cost));
        meta.textContent = parts.join(' · ');
        body.append(title, meta);
        if (entry.notes) {
            const notes = document.createElement('small');
            notes.textContent = entry.notes;
            body.append(notes);
        }
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.dataset.garageEntry = entry.id;
        remove.textContent = 'Eliminar';
        remove.setAttribute('aria-label', `Eliminar ${GARAGE_TYPES[entry.type]} del ${garageFormatDate(entry.date)}`);
        item.append(body, remove);
        return item;
    }));
    if (empty) empty.hidden = garageState.entries.length > 0;
}

function garageRender() {
    const selector = garageElement('garage-bike-select');
    if (selector) {
        selector.replaceChildren(...garageFleet.bikes.map((bike, index) => {
            const option = document.createElement('option');
            option.value = bike.id;
            option.textContent = bike.bikeName || `Bicicleta ${index + 1}`;
            return option;
        }));
        selector.value = garageFleet.activeBikeId;
    }
    const name = garageElement('garage-bike-name');
    if (name && document.activeElement !== name) name.value = garageState.bikeName;
    const photoSection = garageElement('garage-bike-photo-section');
    if (photoSection) photoSection.hidden = garageState.id !== 'default';
    garageRenderNotificationControl();
    garageRenderPhoto();
    garageRenderSummary();
    garageRenderHistory();
}

function garageOpenWorkspace() {
    toolsOpenWorkspace('garage-workspace');
    const date = garageElement('garage-date');
    if (date && !date.value) date.value = garageTodayIso();
    if (date) date.max = garageTodayIso();
    garageRender();
}

function garageCloseWorkspace() {
    toolsCloseWorkspaces();
    if (typeof toolsScrollToTop === 'function') toolsScrollToTop();
}

function garagePhotoToDataUrl(file) {
    if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > GARAGE_PHOTO_MAX_INPUT_BYTES) {
        return Promise.reject(new Error('Elige una imagen JPEG, PNG o WebP de hasta 20 MB.'));
    }
    return createImageBitmap(file).then(async image => {
        try {
            const scale = Math.min(1, GARAGE_PHOTO_MAX_SIDE / Math.max(image.width, image.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.width * scale));
            canvas.height = Math.max(1, Math.round(image.height * scale));
            const context = canvas.getContext('2d');
            if (!context) throw new Error('No se pudo preparar la foto.');
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            for (const quality of [0.82, 0.7, 0.58, 0.46]) {
                const dataUrl = canvas.toDataURL('image/jpeg', quality);
                if (dataUrl.length * 0.75 <= GARAGE_PHOTO_MAX_BYTES) return dataUrl;
            }
            throw new Error('La foto no se pudo comprimir lo suficiente.');
        } finally {
            image.close();
        }
    });
}

function garageBindUI() {
    garageElement('garage-back')?.addEventListener('click', garageCloseWorkspace);
    garageElement('garage-notifications-enable')?.addEventListener('click', garageToggleNotifications);
    garageElement('garage-sync-retry')?.addEventListener('click', () => { void syncGarageMaintenance(); });
    garageElement('garage-sync-use-local')?.addEventListener('click', () => { void garageResolveSyncConflict('local'); });
    garageElement('garage-sync-use-account')?.addEventListener('click', () => { void garageResolveSyncConflict('remote'); });

    garageElement('garage-bike-select')?.addEventListener('change', event => {
        const bike = garageFleet.bikes.find(item => item.id === event.target.value);
        if (!bike) return;
        const previous = garageState;
        garageFleet.activeBikeId = bike.id;
        garageState = bike;
        if (!garagePersist()) {
            garageFleet.activeBikeId = previous.id;
            garageState = previous;
            garageShowStatus('No se pudo seleccionar la bicicleta.', 'error');
        }
        garageRender();
    });

    garageElement('garage-bike-add')?.addEventListener('click', () => {
        if (garageFleet.bikes.length >= 100) {
            garageShowStatus('Se admiten como máximo 100 bicicletas.', 'error');
            return;
        }
        if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
            garageShowStatus('No se puede crear una bicicleta en este dispositivo.', 'error');
            return;
        }
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        const previous = garageState;
        const bike = { id, ...garageNormalizeState({}) };
        garageFleet.bikes.push(bike);
        garageFleet.activeBikeId = id;
        garageState = bike;
        if (!garagePersist()) {
            garageFleet.bikes.pop();
            garageFleet.activeBikeId = previous.id;
            garageState = previous;
            garageShowStatus('No se pudo guardar la bicicleta.', 'error');
            return;
        }
        garageRender();
        garageElement('garage-bike-name')?.focus();
    });

    const type = garageElement('garage-type');
    if (type) {
        type.replaceChildren(...Object.entries(GARAGE_TYPES).map(([value, label]) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            return option;
        }));
    }

    garageElement('garage-bike-name')?.addEventListener('change', event => {
        garageState.bikeName = String(event.target.value || '').trim().slice(0, 60);
        event.target.value = garageState.bikeName;
        garagePersist();
        garageRender();
    });

    garageElement('garage-interval')?.addEventListener('change', event => {
        const value = Math.round(Number(event.target.value));
        if (Number.isFinite(value) && value >= 50 && value <= 20000) {
            garageState.intervalKm = value;
            garagePersist();
        }
        event.target.value = String(garageState.intervalKm);
        garageRenderSummary();
    });

    garageElement('garage-form')?.addEventListener('submit', event => {
        event.preventDefault();
        if (garageState.entries.length >= GARAGE_MAX_ENTRIES) {
            garageShowStatus('Esta bicicleta ya tiene 500 mantenimientos. Elimina alguno antes de añadir otro.', 'error');
            return;
        }
        const dateInput = garageElement('garage-date');
        const costInput = garageElement('garage-cost');
        const notesInput = garageElement('garage-notes');
        const date = garageIsoDate(dateInput?.value);
        if (!date) { garageShowStatus('Elige una fecha válida.', 'error'); return; }
        if (date > garageTodayIso()) { garageShowStatus('La fecha no puede ser futura.', 'error'); return; }
        const entry = garageNormalizeEntry({
            type: type?.value,
            date,
            at: garageEntryTime(date),
            cost: costInput?.value,
            notes: notesInput?.value
        });
        let saved;
        try {
            saved = garageSaveEntries([entry, ...garageState.entries].sort((a, b) => b.at - a.at));
        } catch (error) {
            console.warn('No se pudieron actualizar los contadores de mantenimiento:', error);
            garageShowStatus('No se pudo actualizar el uso de mantenimiento.', 'error');
            return;
        }
        if (!saved) {
            garageShowStatus('No se pudo guardar en este dispositivo (¿almacenamiento lleno?).', 'error');
            return;
        }
        if (costInput) costInput.value = '';
        if (notesInput) notesInput.value = '';
        garageShowStatus(`${GARAGE_TYPES[entry.type]} guardado.`, 'success');
        garageRender();
    });

    garageElement('garage-history')?.addEventListener('click', async event => {
        const button = event.target.closest('[data-garage-entry]');
        if (!button) return;
        const entry = garageState.entries.find(item => item.id === button.dataset.garageEntry);
        if (!entry) return;
        const message = `¿Eliminar «${GARAGE_TYPES[entry.type]}» del ${garageFormatDate(entry.date)}?`;
        const ok = typeof modal === 'function' ? await modal({ message, ok: 'Eliminar' }) : window.confirm(message);
        if (!ok) return;
        let saved;
        try {
            saved = garageSaveEntries(garageState.entries.filter(item => item.id !== entry.id));
        } catch (error) {
            console.warn('No se pudieron actualizar los contadores de mantenimiento:', error);
            garageShowStatus('No se pudo actualizar el uso de mantenimiento.', 'error');
            return;
        }
        if (!saved) {
            garageShowStatus('No se pudo guardar en este dispositivo (¿almacenamiento lleno?).', 'error');
            return;
        }
        garageShowStatus('Registro eliminado.');
        garageRender();
    });

    const photoInput = garageElement('garage-photo-input');
    photoInput?.addEventListener('change', async () => {
        const file = photoInput.files && photoInput.files[0];
        photoInput.value = '';
        if (!file) return;
        let photoStoredLocally = false;
        try {
            const dataUrl = await garagePhotoToDataUrl(file);
            const identity = garageCurrentPhotoIdentity();
            localStorage.setItem(GARAGE_PHOTO_KEY, dataUrl);
            photoStoredLocally = true;
            if (identity) {
                localStorage.setItem(GARAGE_PHOTO_OWNER_KEY, identity);
                garageStorePendingPhoto(identity, { photo: dataUrl });
            }
            garageRefreshPhotoViews();
            if (typeof Cloud !== 'undefined' && Cloud.loggedIn()) {
                const synced = await syncPendingGaragePhoto();
                garageShowStatus(synced
                    ? 'Foto de la bici guardada y sincronizada con tu cuenta.'
                    : 'Foto guardada en este dispositivo; la sincronización queda pendiente.');
            } else {
                garageShowStatus(identity
                    ? 'Foto guardada en este dispositivo; se sincronizará cuando vuelvas a iniciar sesión.'
                    : 'Foto guardada solo en este dispositivo. Inicia sesión para guardarla en tu cuenta.');
            }
        } catch (error) {
            console.warn('No se pudo guardar la foto de la bici:', error);
            const full = error && (error.name === 'QuotaExceededError' || error.code === 22);
            garageShowStatus(full
                ? photoStoredLocally
                    ? 'Foto guardada en el dispositivo, pero no queda espacio para guardar la sincronización pendiente.'
                    : 'No queda espacio en el dispositivo para la foto.'
                : photoStoredLocally
                    ? `Foto guardada localmente, pero no se pudo sincronizar: ${error.message}`
                    : error.message,
                'error');
        }
    });

    garageElement('garage-photo-remove')?.addEventListener('click', async () => {
        const ok = typeof modal === 'function'
            ? await modal({ message: '¿Quitar la foto de la bici?', ok: 'Quitar' })
            : window.confirm('¿Quitar la foto de la bici?');
        if (!ok) return;
        try {
            const identity = garageCurrentPhotoIdentity();
            if (identity) {
                garageStorePendingPhoto(identity, { remove: true });
                localStorage.setItem(GARAGE_PHOTO_OWNER_KEY, identity);
            }
            localStorage.removeItem(GARAGE_PHOTO_KEY);
            garageRefreshPhotoViews();
            if (identity && typeof Cloud !== 'undefined' && Cloud.loggedIn()) {
                const synced = await syncPendingGaragePhoto();
                garageShowStatus(synced
                    ? 'Foto quitada de este dispositivo y de tu cuenta.'
                    : 'Foto quitada de este dispositivo; se borrará de tu cuenta cuando haya conexión.');
            } else if (identity) {
                garageShowStatus('Foto quitada de este dispositivo; se borrará de tu cuenta al volver a iniciar sesión.');
            } else {
                garageShowStatus('Foto quitada de este dispositivo.');
            }
        } catch (error) {
            console.warn('No se pudo quitar la foto de la bici:', error);
            garageShowStatus(`No se pudo completar la eliminación de la foto: ${error.message}`, 'error');
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !garageElement('garage-workspace')?.hidden) garageRender();
    });
}

if (typeof document !== 'undefined') {
    garageLoadState();
    garageBindUI();
}
