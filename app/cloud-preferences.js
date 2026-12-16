'use strict';

const CLOUD_PREFERENCES_COLLECTION = 'mtb_user_preferences';
const CLOUD_PREFERENCES_OWNER_KEY = 'mtb_pro_preferences_owner';
const CLOUD_PREFERENCES_PENDING_PREFIX = 'mtb_pro_preferences_pending_';
const CLOUD_PREFERENCES_DEBOUNCE_MS = 700;
const CLOUD_PREFERENCES_RETRY_INITIAL_MS = 5000;
const CLOUD_PREFERENCES_RETRY_MAX_MS = 60000;
const CLOUD_PREFERENCE_RECORDING_METRICS = [
    'elev', 'map-distance', 'speed', 'moving', 'map-heart-rate', 'avg-speed', 'map-cadence'
];
const CLOUD_PREFERENCE_NEW_RECORDING_METRICS = [
    'elev', 'map-distance', 'speed', 'moving', 'avg-speed'
];
const CLOUD_PREFERENCE_DEFAULT_VISIBLE_METRICS = [
    ...CLOUD_PREFERENCE_RECORDING_METRICS
];
const DEFAULT_CLOUD_PREFERENCES = {
    version: 8,
    routeSound: true,
    routeVibration: true,
    routeVoice: true,
    recordingHaptics: true,
    mapRotation: true,
    largeControls: false,
    mapStyle: 'topographic',
    wheelCircumference: 2100,
    weeklyGoalKm: 100,
    ftpWatts: null,
    recordingMetricOrder: CLOUD_PREFERENCE_RECORDING_METRICS.slice(),
    recordingVisibleMetrics: CLOUD_PREFERENCE_DEFAULT_VISIBLE_METRICS.slice(),
    safetyContacts: []
};
const CLOUD_PREFERENCES_SAFETY_CONTACTS_KEY = 'mtb_pro_safety_contacts';
const CLOUD_PREFERENCES_MAX_SAFETY_CONTACTS = 5;
// Marca que hay contactos añadidos o borrados sin sesión que todavía no están en ninguna cuenta.
const CLOUD_PREFERENCES_SAFETY_UNSYNCED_KEY = 'mtb_pro_safety_contacts_unsynced';
const CLOUD_PREFERENCES_SAFETY_OFFLINE_PREFIX = 'mtb_pro_safety_contacts_offline_';

// Contactos de emergencia: nombre (1-40) y teléfono internacional, sin duplicados.
// Devuelve null si el valor no es una lista (registros antiguos sin contactos).
function cloudPreferencesSafetyContacts(value) {
    if (!Array.isArray(value)) return null;
    const seen = new Set();
    const result = [];
    value.forEach(contact => {
        if (result.length >= CLOUD_PREFERENCES_MAX_SAFETY_CONTACTS || !contact || typeof contact.name !== 'string') return;
        const name = contact.name.trim().slice(0, 40);
        const compact = String(contact.phone || '').trim().replace(/[\s()-]/g, '');
        if (!name || !/^\+?[1-9]\d{6,14}$/.test(compact)) return;
        const phone = compact.startsWith('+') ? compact : `+${compact}`;
        if (seen.has(phone)) return;
        seen.add(phone);
        result.push({ name, phone });
    });
    return result;
}
let cloudPreferencesTimer = null;
let cloudPreferencesSyncPromise = null;
let cloudPreferencesGeneration = 0;
let cloudPreferencesRetryDelayMs = CLOUD_PREFERENCES_RETRY_INITIAL_MS;
let cloudPreferencesApplyingRemote = false;
let cloudPreferencesSyncState = 'signed-out';
let cloudPreferencesFailureNotified = false;

function cloudPreferencesScrubLegacyHeartRateValues() {
    if (typeof localStorage === 'undefined' || typeof localStorage.key !== 'function') return;
    try {
        const pendingKeys = [];
        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);
            if (key && key.startsWith(CLOUD_PREFERENCES_PENDING_PREFIX)) pendingKeys.push(key);
        }
        pendingKeys.forEach(key => {
            const raw = localStorage.getItem(key);
            if (!raw) return;
            const preferences = JSON.parse(raw);
            if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return;
            const hasLegacyHeartRate = Object.prototype.hasOwnProperty.call(preferences, 'maxHeartRate')
                || Object.prototype.hasOwnProperty.call(preferences, 'maxHeartRateCustom');
            if (!hasLegacyHeartRate) return;
            delete preferences.maxHeartRate;
            delete preferences.maxHeartRateCustom;
            localStorage.setItem(key, JSON.stringify(preferences));
        });
    } catch (error) {
        console.warn('No se pudieron depurar los valores sensibles de la sincronización pendiente:', error);
    }
}

cloudPreferencesScrubLegacyHeartRateValues();

function cloudPreferencesPendingKey(uid, server) {
    return `${CLOUD_PREFERENCES_PENDING_PREFIX}${encodeURIComponent(server)}_${uid}`;
}

function cloudPreferencesOfflineSafetyContactsKey(scope) {
    return `${CLOUD_PREFERENCES_SAFETY_OFFLINE_PREFIX}${encodeURIComponent(scope)}`;
}

async function clearDeletedAccountPreferences(server, uid) {
    if (!server || !uid) throw new Error('account-delete-identity-required');
    const scope = cloudPreferencesOwnerScope(uid, server);
    const cleanupErrors = [];
    try {
        localStorage.removeItem(cloudPreferencesPendingKey(uid, server));
        localStorage.removeItem(cloudPreferencesOfflineSafetyContactsKey(scope));
        [
            'mtb_pro_stats_weight',
            'mtb_pro_stats_age',
            'mtb_pro_stats_height_cm',
            'mtb_pro_stats_hr_max',
            'mtb_pro_stats_hr_max_custom',
            'mtb_pro_stats_ftp'
        ].forEach(key => localStorage.removeItem(key));
    } catch (error) {
        cleanupErrors.push(error);
    }
    if (typeof statsClearDeletedAccountProfile === 'function') {
        try { await statsClearDeletedAccountProfile(); }
        catch (error) { cleanupErrors.push(error); }
    }
    if (localStorage.getItem(CLOUD_PREFERENCES_OWNER_KEY) === scope) {
        localStorage.removeItem(CLOUD_PREFERENCES_OWNER_KEY);
        let unsynced = [];
        try {
            const saved = JSON.parse(localStorage.getItem(CLOUD_PREFERENCES_SAFETY_UNSYNCED_KEY) || '[]');
            if (Array.isArray(saved)) unsynced = cloudPreferencesSafetyContacts(saved) || [];
        } catch (_) {}
        if (unsynced.length) {
            localStorage.setItem(CLOUD_PREFERENCES_SAFETY_CONTACTS_KEY, JSON.stringify(unsynced));
            if (typeof safetySetContacts === 'function') safetySetContacts(unsynced);
        } else {
            localStorage.removeItem(CLOUD_PREFERENCES_SAFETY_CONTACTS_KEY);
            if (typeof safetySetContacts === 'function') safetySetContacts([]);
        }
        applyCloudPreferences({ ...DEFAULT_CLOUD_PREFERENCES, safetyContacts: unsynced });
    }
    cancelCloudPreferencesSync();
    if (cleanupErrors.length) {
        console.error('La cuenta se eliminó, pero no se pudieron limpiar todos los ajustes personales:', cleanupErrors);
        throw new Error(`No se pudieron limpiar todos los ajustes personales: ${cleanupErrors.map(error => error.message).join('; ')}`);
    }
    return true;
}

function cloudPreferencesOwnerScope(uid, server) {
    return `${server}\n${uid}`;
}

function cloudPreferencesReadJson(key) {
    try {
        const value = localStorage.getItem(key);
        return value ? JSON.parse(value) : null;
    } catch (error) {
        console.warn(`No se pudo leer la preferencia local ${key}:`, error);
        return null;
    }
}

function cloudPreferencesOrderedIds(value, allowed, fallback) {
    const source = Array.isArray(value) ? value : [];
    const result = source.filter((id, index) => allowed.includes(id) && source.indexOf(id) === index);
    allowed.forEach(id => {
        if (!result.includes(id)) result.push(id);
    });
    return result.length ? result : fallback.slice();
}

function cloudPreferencesMigrateDefaultRecordingOrder(order, version) {
    if (version >= 6) return order;
    const previousPanelOrder = ['map-heart-rate', 'map-cadence', 'avg-speed'];
    const panelMetrics = new Set(previousPanelOrder);
    const positions = order
        .map((id, index) => panelMetrics.has(id) ? index : -1)
        .filter(index => index >= 0);
    const currentPanelOrder = positions.map(index => order[index]);
    if (currentPanelOrder.join('|') !== previousPanelOrder.join('|')) return order;
    const nextPanelOrder = ['map-heart-rate', 'avg-speed', 'map-cadence'];
    positions.forEach((position, index) => {
        order[position] = nextPanelOrder[index];
    });
    return order;
}

function cloudPreferencesOptionalNumber(value, min, max, integer = false) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
        return null;
    }
    return number;
}

function normalizeCloudPreferences(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const style = ['ign', 'topographic', 'cyclosm', 'osm', 'satellite'].includes(source.mapStyle)
        ? source.mapStyle
        : DEFAULT_CLOUD_PREFERENCES.mapStyle;
    let visible = Array.isArray(source.recordingVisibleMetrics)
        ? source.recordingVisibleMetrics.filter((id, index) =>
            CLOUD_PREFERENCE_RECORDING_METRICS.includes(id)
            && source.recordingVisibleMetrics.indexOf(id) === index)
        : DEFAULT_CLOUD_PREFERENCES.recordingVisibleMetrics.slice();
    const version = Number(source.version) || 1;
    if (!visible.length) visible = CLOUD_PREFERENCE_DEFAULT_VISIBLE_METRICS.slice();
    else {
        if (version < 2) {
            // Version 1 showed distance in the lower panel; preserve it in the summary and add cadence.
            visible.push('map-cadence');
        }
        if (version < 3) visible.push(...CLOUD_PREFERENCE_NEW_RECORDING_METRICS);
        if (version === 4) visible.push('map-heart-rate', 'map-cadence');
        if (version < 6) visible.push('map-heart-rate', 'map-cadence');
        visible = visible.filter((id, index) => visible.indexOf(id) === index);
    }

    return {
        version: 8,
        routeSound: typeof source.routeSound === 'boolean' ? source.routeSound : true,
        routeVibration: typeof source.routeVibration === 'boolean' ? source.routeVibration : true,
        routeVoice: typeof source.routeVoice === 'boolean' ? source.routeVoice : true,
        recordingHaptics: typeof source.recordingHaptics === 'boolean' ? source.recordingHaptics : true,
        mapRotation: typeof source.mapRotation === 'boolean' ? source.mapRotation : true,
        largeControls: typeof source.largeControls === 'boolean' ? source.largeControls : false,
        mapStyle: style,
        wheelCircumference: cloudPreferencesOptionalNumber(source.wheelCircumference, 500, 3000)
            ?? DEFAULT_CLOUD_PREFERENCES.wheelCircumference,
        weeklyGoalKm: cloudPreferencesOptionalNumber(source.weeklyGoalKm, 5, 1000)
            ?? DEFAULT_CLOUD_PREFERENCES.weeklyGoalKm,
        ftpWatts: cloudPreferencesOptionalNumber(source.ftpWatts, 50, 800),
        recordingMetricOrder: cloudPreferencesMigrateDefaultRecordingOrder(
            cloudPreferencesOrderedIds(
                source.recordingMetricOrder,
                CLOUD_PREFERENCE_RECORDING_METRICS,
                CLOUD_PREFERENCE_RECORDING_METRICS
            ),
            version
        ),
        recordingVisibleMetrics: visible.length ? visible : CLOUD_PREFERENCE_DEFAULT_VISIBLE_METRICS.slice(),
        safetyContacts: cloudPreferencesSafetyContacts(source.safetyContacts) || []
    };
}

function readLocalCloudPreferences() {
    const visibleStored = cloudPreferencesReadJson('mtb_pro_recording_panel_visible_v1');
    let visibleMetrics = visibleStored;
    if (!Array.isArray(visibleMetrics)) {
        visibleMetrics = [...document.querySelectorAll('.m-box[data-metric]')]
            .filter(box => box.dataset.metricVisible !== 'false')
            .map(box => box.dataset.metric);
        if (!visibleMetrics.length) visibleMetrics = CLOUD_PREFERENCE_DEFAULT_VISIBLE_METRICS;
    }
    return normalizeCloudPreferences({
        version: Number(localStorage.getItem('mtb_pro_recording_panel_schema')) || 1,
        routeSound: localStorage.getItem('mtb_pro_route_sound') !== '0',
        routeVibration: localStorage.getItem('mtb_pro_route_vibration') !== '0',
        routeVoice: localStorage.getItem('mtb_pro_route_voice') !== '0',
        recordingHaptics: localStorage.getItem('mtb_pro_recording_haptics') !== '0',
        mapRotation: localStorage.getItem('mtb_pro_map_rotation') !== '0',
        largeControls: localStorage.getItem('mtb_pro_large_controls') === '1',
        mapStyle: localStorage.getItem('mtb_pro_map_style') || DEFAULT_CLOUD_PREFERENCES.mapStyle,
        wheelCircumference: localStorage.getItem('mtb_pro_wheel_circumference'),
        weeklyGoalKm: localStorage.getItem('mtb_pro_weekly_goal_km'),
        ftpWatts: localStorage.getItem('mtb_pro_stats_ftp'),
        recordingMetricOrder: cloudPreferencesReadJson('mtb_pro_recording_panel_v1'),
        recordingVisibleMetrics: visibleMetrics,
        safetyContacts: cloudPreferencesReadJson(CLOUD_PREFERENCES_SAFETY_CONTACTS_KEY)
    });
}

function setCloudPreferencesSyncState(state) {
    cloudPreferencesSyncState = state;
    renderCloudPreferencesStatus();
}

function renderCloudPreferencesStatus() {
    const status = $('acc-preferences-status');
    if (!status) return;
    if (typeof Cloud === 'undefined' || !Cloud.loggedIn()) {
        status.textContent = 'Inicia sesión para sincronizar tus ajustes entre dispositivos.';
        return;
    }
    const messages = {
        syncing: 'Sincronizando ajustes con PocketBase…',
        synced: 'Ajustes sincronizados con PocketBase.',
        pending: 'Ajustes guardados en este dispositivo; la sincronización está pendiente.',
        'signed-out': 'Inicia sesión para sincronizar tus ajustes entre dispositivos.'
    };
    status.textContent = messages[cloudPreferencesSyncState] || messages.pending;
}

function applyCloudPreferences(value) {
    const preferences = normalizeCloudPreferences(value);
    // Un registro anterior a los contactos en la cuenta no los trae: se conservan los del móvil.
    const remoteHasContacts = Array.isArray(value && value.safetyContacts);
    cloudPreferencesApplyingRemote = true;
    try {
        const localValues = {
            mtb_pro_route_sound: preferences.routeSound ? '1' : '0',
            mtb_pro_route_vibration: preferences.routeVibration ? '1' : '0',
            mtb_pro_route_voice: preferences.routeVoice ? '1' : '0',
            mtb_pro_recording_haptics: preferences.recordingHaptics ? '1' : '0',
            mtb_pro_map_rotation: preferences.mapRotation ? '1' : '0',
            mtb_pro_large_controls: preferences.largeControls ? '1' : '0',
            mtb_pro_map_style: preferences.mapStyle,
            mtb_pro_wheel_circumference: String(preferences.wheelCircumference),
            mtb_pro_weekly_goal_km: String(preferences.weeklyGoalKm),
            mtb_pro_recording_panel_v1: JSON.stringify(preferences.recordingMetricOrder),
            mtb_pro_recording_panel_visible_v1: JSON.stringify(preferences.recordingVisibleMetrics),
            mtb_pro_recording_panel_schema: '6'
        };
        Object.entries(localValues).forEach(([key, localValue]) => localStorage.setItem(key, localValue));
        if (preferences.ftpWatts === null) localStorage.removeItem('mtb_pro_stats_ftp');
        else localStorage.setItem('mtb_pro_stats_ftp', String(preferences.ftpWatts));
        if (remoteHasContacts) {
            localStorage.setItem(CLOUD_PREFERENCES_SAFETY_CONTACTS_KEY, JSON.stringify(preferences.safetyContacts));
            if (typeof safetySetContacts === 'function') safetySetContacts(preferences.safetyContacts);
        }

        const controls = [
            ['setting-route-sound', preferences.routeSound],
            ['setting-route-vibration', preferences.routeVibration],
            ['setting-route-voice', preferences.routeVoice],
            ['setting-recording-haptics', preferences.recordingHaptics],
            ['setting-map-rotation', preferences.mapRotation],
            ['setting-large-controls', preferences.largeControls]
        ];
        controls.forEach(([id, checked]) => {
            const input = $(id);
            if (input) input.checked = checked;
        });
        const mapStyleSelect = $('map-style-select');
        if (mapStyleSelect) mapStyleSelect.value = preferences.mapStyle;
        const circumference = $('sensor-wheel-circumference');
        if (circumference) circumference.value = String(preferences.wheelCircumference);

        document.documentElement.classList.toggle('large-controls', preferences.largeControls);
        if (typeof setMapRotationMode === 'function') setMapRotationMode(preferences.mapRotation);
        if (typeof applyMapStyle === 'function') applyMapStyle();
        if (typeof updateQuickMapStyleButton === 'function') updateQuickMapStyleButton();
        if (typeof applyRecordingPanelCloudPreferences === 'function') {
            applyRecordingPanelCloudPreferences(preferences.recordingMetricOrder, preferences.recordingVisibleMetrics);
        } else {
            if (typeof applyRecordingPanelPreferences === 'function') applyRecordingPanelPreferences();
            if (typeof renderRecordingPanelSettings === 'function') renderRecordingPanelSettings();
        }
        if (typeof dashboardApplySavedCardOrder === 'function') dashboardApplySavedCardOrder();
        if (typeof dashboardRefreshOrderControls === 'function') dashboardRefreshOrderControls();
        if (typeof statsLoadPreferences === 'function') statsLoadPreferences();
        if (typeof statsRenderDashboard === 'function') statsRenderDashboard();
        if (typeof refreshStats === 'function') refreshStats();
    } finally {
        cloudPreferencesApplyingRemote = false;
    }
}

function clearCloudPreferencesTimer() {
    if (cloudPreferencesTimer !== null) clearTimeout(cloudPreferencesTimer);
    cloudPreferencesTimer = null;
}

function cancelCloudPreferencesSync() {
    clearCloudPreferencesTimer();
    cloudPreferencesGeneration++;
    cloudPreferencesSyncPromise = null;
    cloudPreferencesRetryDelayMs = CLOUD_PREFERENCES_RETRY_INITIAL_MS;
    setCloudPreferencesSyncState('signed-out');
}

function queueCloudPreferencesSync() {
    if (cloudPreferencesApplyingRemote || typeof Cloud === 'undefined' || !Cloud.loggedIn()) return;
    const uid = Cloud.uid;
    const server = Cloud.server;
    try {
        localStorage.setItem(
            cloudPreferencesPendingKey(uid, server),
            JSON.stringify(readLocalCloudPreferences())
        );
    } catch (error) {
        console.warn('No se pudo preparar la sincronización de ajustes:', error);
        toast('No se pudieron preparar tus ajustes para sincronizarlos.', 6000);
        return;
    }
    clearCloudPreferencesTimer();
    setCloudPreferencesSyncState('pending');
    if (typeof syncOutboxEnqueue === 'function') {
        syncOutboxEnqueue({ type: 'preferences', key: `${server}_${uid}`, priority: 20 });
    }
    cloudPreferencesTimer = setTimeout(() => {
        cloudPreferencesTimer = null;
        syncCloudPreferences();
    }, CLOUD_PREFERENCES_DEBOUNCE_MS);
}

function scheduleCloudPreferencesRetry(uid, server, generation) {
    if (cloudPreferencesTimer !== null) return;
    const delay = cloudPreferencesRetryDelayMs;
    cloudPreferencesRetryDelayMs = Math.min(CLOUD_PREFERENCES_RETRY_MAX_MS, delay * 2);
    cloudPreferencesTimer = setTimeout(() => {
        cloudPreferencesTimer = null;
        if (generation !== cloudPreferencesGeneration || !navigator.onLine
            || !Cloud.loggedIn() || Cloud.uid !== uid || Cloud.server !== server) return;
        syncCloudPreferences();
    }, delay);
}

async function syncCloudPreferences() {
    if (typeof Cloud === 'undefined' || !Cloud.loggedIn()) {
        setCloudPreferencesSyncState('signed-out');
        return false;
    }
    if (!navigator.onLine) {
        setCloudPreferencesSyncState('pending');
        return false;
    }
    if (cloudPreferencesSyncPromise) return cloudPreferencesSyncPromise;

    clearCloudPreferencesTimer();
    const uid = Cloud.uid;
    const server = Cloud.server;
    const generation = cloudPreferencesGeneration;
    const scope = cloudPreferencesOwnerScope(uid, server);
    const pendingKey = cloudPreferencesPendingKey(uid, server);
    const offlineContactsKey = cloudPreferencesOfflineSafetyContactsKey(scope);
    let submittedPending = null;
    let succeeded = false;
    setCloudPreferencesSyncState('syncing');

    const task = (async () => {
        try {
            let pendingRaw = localStorage.getItem(pendingKey);
            let pending = null;
            if (pendingRaw) {
                try { pending = normalizeCloudPreferences(JSON.parse(pendingRaw)); }
                catch (error) {
                    console.warn('Se descartó una preferencia pendiente no válida:', error);
                    localStorage.removeItem(pendingKey);
                }
            }
            if (pending && pendingRaw !== JSON.stringify(pending)) {
                pendingRaw = JSON.stringify(pending);
                localStorage.setItem(pendingKey, pendingRaw);
            }
            let offlineContactsRaw = localStorage.getItem(offlineContactsKey);
            let offlineContacts = null;
            if (offlineContactsRaw !== null) {
                try {
                    const parsedContacts = JSON.parse(offlineContactsRaw);
                    if (!Array.isArray(parsedContacts)) throw new Error('offline-safety-contacts-not-a-list');
                    offlineContacts = cloudPreferencesSafetyContacts(parsedContacts);
                    if (offlineContacts === null) throw new Error('offline-safety-contacts-invalid');
                    if (offlineContactsRaw !== JSON.stringify(offlineContacts)) {
                        offlineContactsRaw = JSON.stringify(offlineContacts);
                        localStorage.setItem(offlineContactsKey, offlineContactsRaw);
                    }
                } catch (error) {
                    console.warn('Se descartó una modificación offline de contactos no válida:', error);
                    localStorage.removeItem(offlineContactsKey);
                    offlineContactsRaw = null;
                    offlineContacts = null;
                }
            }
            submittedPending = pending ? pendingRaw : null;
            let pendingHasContacts = false;
            try { pendingHasContacts = Boolean(pending) && Array.isArray(JSON.parse(pendingRaw).safetyContacts); }
            catch (error) { pendingHasContacts = false; }

            const filter = encodeURIComponent(`owner = "${uid}"`);
            const result = await cloudApi(
                `/api/collections/${CLOUD_PREFERENCES_COLLECTION}/records?filter=${filter}&perPage=1`
            );
            if (generation !== cloudPreferencesGeneration || !Cloud.loggedIn()
                || Cloud.uid !== uid || Cloud.server !== server) return false;

            const record = Array.isArray(result.items) ? result.items[0] : null;
            const remoteContacts = record && record.preferences
                ? cloudPreferencesSafetyContacts(record.preferences.safetyContacts)
                : null;
            const localContacts = () => cloudPreferencesSafetyContacts(
                cloudPreferencesReadJson(CLOUD_PREFERENCES_SAFETY_CONTACTS_KEY)
            ) || [];
            const setLocalContacts = contacts => {
                localStorage.setItem(CLOUD_PREFERENCES_SAFETY_CONTACTS_KEY, JSON.stringify(contacts));
                if (typeof safetySetContacts === 'function') safetySetContacts(contacts);
            };
            // Solo los contactos añadidos sin sesión se suman a esta cuenta.
            const signedOutRaw = localStorage.getItem(CLOUD_PREFERENCES_SAFETY_UNSYNCED_KEY);
            const signedOutAdded = cloudPreferencesSafetyContacts(cloudPreferencesReadJson(CLOUD_PREFERENCES_SAFETY_UNSYNCED_KEY)) || [];
            const unsyncedContacts = signedOutAdded.length > 0;
            const withSignedOut = base => cloudPreferencesSafetyContacts([...(base || []), ...signedOutAdded]) || [];
            const previousOwner = localStorage.getItem(CLOUD_PREFERENCES_OWNER_KEY);
            const ownerChanged = Boolean(previousOwner && previousOwner !== scope);

            // Un cambio local durante la consulta manda: no se pisa con lo de la cuenta ni con un
            // pendiente más antiguo; la siguiente pasada sube el cambio nuevo.
            if (localStorage.getItem(pendingKey) !== submittedPending
                || localStorage.getItem(offlineContactsKey) !== offlineContactsRaw) {
                setCloudPreferencesSyncState('pending');
                succeeded = true;
                return true;
            }

            if (!pending && record && !offlineContacts) {
                // Contactos de otra cuenta no se heredan, salvo los añadidos sin sesión en este móvil.
                if (remoteContacts === null && ownerChanged && !unsyncedContacts) setLocalContacts([]);
                applyCloudPreferences(record.preferences);
                localStorage.setItem(CLOUD_PREFERENCES_OWNER_KEY, scope);
                cloudPreferencesRetryDelayMs = CLOUD_PREFERENCES_RETRY_INITIAL_MS;
                cloudPreferencesFailureNotified = false;
                setCloudPreferencesSyncState('synced');
                succeeded = true;
                let upload = false;
                if (unsyncedContacts) {
                    // Se juntan los de la cuenta y los añadidos sin sesión (sin duplicados, máximo 5).
                    const base = remoteContacts !== null ? remoteContacts : (ownerChanged ? [] : localContacts());
                    setLocalContacts(withSignedOut(base));
                    upload = true;
                } else if (remoteContacts === null && localContacts().length) {
                    upload = true;
                }
                if (upload || (record.preferences
                    && (Object.prototype.hasOwnProperty.call(record.preferences, 'maxHeartRate')
                        || Object.prototype.hasOwnProperty.call(record.preferences, 'maxHeartRateCustom')))) {
                    setTimeout(queueCloudPreferencesSync, 0);
                }
                return true;
            }

            let preferences = pending;
            if (offlineContacts) {
                const base = preferences || (record
                    ? normalizeCloudPreferences(record.preferences)
                    : ownerChanged
                        ? normalizeCloudPreferences(DEFAULT_CLOUD_PREFERENCES)
                        : readLocalCloudPreferences());
                preferences = { ...base, safetyContacts: offlineContacts };
                pendingHasContacts = true;
                setLocalContacts(offlineContacts);
            }
            if (preferences && (!pendingHasContacts || unsyncedContacts)) {
                // Un pendiente antiguo sin contactos no borra los de la cuenta, y los añadidos sin sesión
                // se incluyen en la subida.
                const base = pendingHasContacts
                    ? preferences.safetyContacts
                    : (remoteContacts || (ownerChanged ? [] : localContacts()));
                preferences.safetyContacts = withSignedOut(base);
                setLocalContacts(preferences.safetyContacts);
            }
            if (!preferences) {
                if (ownerChanged) {
                    const defaults = {
                        ...DEFAULT_CLOUD_PREFERENCES,
                        safetyContacts: withSignedOut([])
                    };
                    applyCloudPreferences(defaults);
                    preferences = normalizeCloudPreferences(defaults);
                } else preferences = readLocalCloudPreferences();
            }

            const payload = { preferences };
            const saved = record
                ? await cloudApi(`/api/collections/${CLOUD_PREFERENCES_COLLECTION}/records/${encodeURIComponent(record.id)}`, 'PATCH', payload)
                : await cloudApi(`/api/collections/${CLOUD_PREFERENCES_COLLECTION}/records`, 'POST', { owner: uid, ...payload });
            if (generation !== cloudPreferencesGeneration || !Cloud.loggedIn()
                || Cloud.uid !== uid || Cloud.server !== server) return false;

            localStorage.setItem(CLOUD_PREFERENCES_OWNER_KEY, scope);
            if (signedOutRaw !== null && localStorage.getItem(CLOUD_PREFERENCES_SAFETY_UNSYNCED_KEY) === signedOutRaw) {
                localStorage.removeItem(CLOUD_PREFERENCES_SAFETY_UNSYNCED_KEY);
            }
            if (submittedPending && localStorage.getItem(pendingKey) === submittedPending) {
                localStorage.removeItem(pendingKey);
            }
            if (offlineContactsRaw !== null
                && localStorage.getItem(offlineContactsKey) === offlineContactsRaw) {
                localStorage.removeItem(offlineContactsKey);
            }
            cloudPreferencesRetryDelayMs = CLOUD_PREFERENCES_RETRY_INITIAL_MS;
            cloudPreferencesFailureNotified = false;
            setCloudPreferencesSyncState('synced');
            succeeded = true;
            return Boolean(saved);
        } catch (error) {
            if (generation !== cloudPreferencesGeneration || !Cloud.loggedIn()
                || Cloud.uid !== uid || Cloud.server !== server) return false;
            console.warn('No se pudieron sincronizar las preferencias con PocketBase:', error);
            setCloudPreferencesSyncState('pending');
            if (error.retryable) scheduleCloudPreferencesRetry(uid, server, generation);
            if (!cloudPreferencesFailureNotified) {
                cloudPreferencesFailureNotified = true;
                toast(error.status === 404
                    ? 'Falta instalar en PocketBase la colección de preferencias. Los ajustes siguen guardados localmente.'
                    : 'No se pudieron sincronizar los ajustes; siguen guardados localmente.', 7000);
            }
            return false;
        }
    })();

    cloudPreferencesSyncPromise = task;
    try {
        return await task;
    } finally {
        if (cloudPreferencesSyncPromise === task) cloudPreferencesSyncPromise = null;
        if (succeeded && generation === cloudPreferencesGeneration
            && Cloud.loggedIn() && Cloud.uid === uid && Cloud.server === server) {
            const currentPending = localStorage.getItem(pendingKey);
            const currentOfflineContacts = localStorage.getItem(offlineContactsKey);
            const hasNewPending = Boolean(currentPending && currentPending !== submittedPending);
            if ((hasNewPending || currentOfflineContacts) && cloudPreferencesTimer === null) {
                cloudPreferencesTimer = setTimeout(() => {
                    cloudPreferencesTimer = null;
                    syncCloudPreferences();
                }, 0);
            }
        }
    }
}
