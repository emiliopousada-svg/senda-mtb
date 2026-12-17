'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function normalizePreferences(value) {
    const context = vm.createContext({ console: { warn() {} } });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-preferences.js'), 'utf8'),
        context
    );
    return JSON.parse(JSON.stringify(context.normalizeCloudPreferences(value)));
}

function preferencesSyncContext({ api, initialStorage = {}, online = true, uid = 'user-1' }) {
    const values = new Map(Object.entries(initialStorage));
    const calls = [];
    const status = { textContent: '' };
    const warnings = [];
    const timers = [];
    const context = vm.createContext({
        localStorage: {
            get length() { return values.size; },
            key(index) { return Array.from(values.keys())[index] || null; },
            getItem(key) { return values.has(key) ? values.get(key) : null; },
            setItem(key, value) { values.set(key, String(value)); },
            removeItem(key) { values.delete(key); }
        },
        navigator: { onLine: online },
        Cloud: { loggedIn: () => true, uid, server: 'https://pb.example' },
        document: {
            documentElement: { classList: { toggle() {} } },
            getElementById() { return null; },
            querySelectorAll() { return []; }
        },
        $: id => id === 'acc-preferences-status' ? status : null,
        cloudApi: async (...args) => {
            calls.push(args);
            return api(...args);
        },
        console: { warn(...args) { warnings.push(args.map(value => String(value))); } },
        toast() {},
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimeout() {}
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-preferences.js'), 'utf8'),
        context
    );
    return { context, values, calls, status, warnings, timers };
}

function preferencesCleanupContext({ initialStorage = {}, onSetItem } = {}) {
    const values = new Map(Object.entries(initialStorage));
    const contactsApplied = [];
    let syncCancelled = false;
    const context = vm.createContext({
        localStorage: {
            get length() { return values.size; },
            key(index) { return Array.from(values.keys())[index] || null; },
            getItem(key) { return values.has(key) ? values.get(key) : null; },
            setItem(key, value) {
                if (typeof onSetItem === 'function') onSetItem(key, value);
                values.set(key, String(value));
            },
            removeItem(key) { values.delete(key); }
        },
        document: {
            documentElement: { classList: { toggle() {} } },
            getElementById() { return null; },
            querySelectorAll() { return []; }
        },
        $: () => null,
        safetySetContacts(contacts) {
            contactsApplied.push(JSON.parse(JSON.stringify(contacts)));
            values.set('mtb_pro_safety_contacts', JSON.stringify(contacts));
        },
        console: { warn() {}, error() {} },
        cancelCloudSyncRetry() {},
        toast() {}
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-preferences.js'), 'utf8'),
        context
    );
    context.cancelCloudPreferencesSync = () => { syncCancelled = true; };
    return { context, values, contactsApplied, wasSyncCancelled: () => syncCancelled };
}

test('cloud preferences reject invalid values and fill safe defaults', () => {
    const preferences = normalizePreferences({
        routeSound: 'false',
        mapStyle: 'javascript:alert(1)',
        wheelCircumference: 4000,
        weeklyGoalKm: 1001,
        maxHeartRate: 99,
        ftpWatts: 900,
        version: 3,
        recordingVisibleMetrics: [],
        adminToken: 'must not be kept'
    });

    assert.equal(preferences.routeSound, true);
    assert.equal(preferences.version, 8);
    assert.equal(preferences.mapStyle, 'topographic');
    assert.equal(preferences.wheelCircumference, 2100);
    assert.equal(preferences.weeklyGoalKm, 100);
    assert.equal(Object.hasOwn(preferences, 'maxHeartRate'), false);
    assert.equal(Object.hasOwn(preferences, 'maxHeartRateCustom'), false);
    assert.equal(preferences.ftpWatts, null);
    assert.deepEqual(preferences.recordingVisibleMetrics, [
        'elev', 'map-distance', 'speed', 'moving', 'map-heart-rate', 'avg-speed', 'map-cadence'
    ]);
    assert.equal(Object.hasOwn(preferences, 'dashboardCardOrder'), false);
    assert.equal(Object.hasOwn(preferences, 'adminToken'), false);
});

test('cloud preferences preserve valid false values and normalize ordered lists', () => {
    const preferences = normalizePreferences({
        version: 3,
        routeSound: false,
        mapStyle: 'osm',
        wheelCircumference: 2200,
        weeklyGoalKm: 50,
        maxHeartRate: 190,
        ftpWatts: 250,
        recordingMetricOrder: ['map-altitude', 'map-cadence', 'map-altitude', 'unknown'],
        recordingVisibleMetrics: ['map-altitude', 'map-cadence', 'unknown', 'map-altitude']
    });

    assert.equal(preferences.routeSound, false);
    assert.equal(preferences.mapStyle, 'osm');
    assert.equal(preferences.wheelCircumference, 2200);
    assert.equal(preferences.weeklyGoalKm, 50);
    assert.equal(Object.hasOwn(preferences, 'maxHeartRate'), false);
    assert.equal(Object.hasOwn(preferences, 'maxHeartRateCustom'), false);
    assert.equal(preferences.ftpWatts, 250);
    assert.deepEqual(preferences.recordingMetricOrder, [
        'map-cadence', 'elev', 'map-distance', 'speed', 'moving', 'map-heart-rate', 'avg-speed'
    ]);
    assert.deepEqual(preferences.recordingVisibleMetrics, ['map-cadence', 'map-heart-rate']);
});

test('cloud preferences retain only supported recording metrics', () => {
    const preferences = normalizePreferences({
        version: 3,
        recordingMetricOrder: ['map-total-time', 'map-altitude', 'map-total-time', 'unknown'],
        recordingVisibleMetrics: ['map-altitude', 'map-cadence', 'unknown', 'map-altitude']
    });
    assert.deepEqual(preferences.recordingMetricOrder, [
        'elev', 'map-distance', 'speed', 'moving', 'map-heart-rate', 'avg-speed', 'map-cadence'
    ]);
    assert.deepEqual(preferences.recordingVisibleMetrics, ['map-cadence', 'map-heart-rate']);
    assert.equal(preferences.recordingMetricOrder.includes('speed'), true);
});

test('cloud preferences migrate the previous panel selection and add new measurements', () => {
    const preferences = normalizePreferences({
        version: 2,
        recordingMetricOrder: ['map-total-time', 'map-heart-rate', 'map-cadence'],
        recordingVisibleMetrics: ['map-total-time', 'map-heart-rate']
    });
    assert.deepEqual(preferences.recordingVisibleMetrics, [
        'map-heart-rate', 'elev', 'map-distance', 'speed', 'moving', 'avg-speed', 'map-cadence'
    ]);
});

test('version 4 cloud preferences restore heart-rate and cadence panel metrics', () => {
    const preferences = normalizePreferences({
        version: 4,
        recordingMetricOrder: ['map-heart-rate', 'avg-speed'],
        recordingVisibleMetrics: ['avg-speed']
    });

    assert.equal(preferences.version, 8);
    assert.deepEqual(preferences.recordingVisibleMetrics, ['avg-speed', 'map-heart-rate', 'map-cadence']);
});

test('personal heart-rate values are excluded from cloud preferences', async () => {
    const preferences = normalizePreferences({ maxHeartRate: 203, maxHeartRateCustom: true });
    assert.equal(Object.hasOwn(preferences, 'maxHeartRate'), false);
    assert.equal(Object.hasOwn(preferences, 'maxHeartRateCustom'), false);

    const { context, values, calls } = preferencesSyncContext({
        api: async () => ({
            items: [{ id: 'preferences-1', preferences: { maxHeartRate: 203, maxHeartRateCustom: true } }]
        })
    });
    values.set('mtb_pro_stats_hr_max', '203');
    values.set('mtb_pro_stats_hr_max_custom', '1');
    context.queueCloudPreferencesSync();
    const pendingKey = 'mtb_pro_preferences_pending_https%3A%2F%2Fpb.example_user-1';
    const pending = JSON.parse(values.get(pendingKey));
    assert.equal(Object.hasOwn(pending, 'maxHeartRate'), false);
    assert.equal(Object.hasOwn(pending, 'maxHeartRateCustom'), false);

    assert.equal(await context.syncCloudPreferences(), true);
    const uploaded = calls[calls.length - 1][2].preferences;
    assert.equal(Object.hasOwn(uploaded, 'maxHeartRate'), false);
    assert.equal(Object.hasOwn(uploaded, 'maxHeartRateCustom'), false);
});

test('legacy pending preferences are scrubbed of personal heart-rate values', () => {
    const pendingKey = 'mtb_pro_preferences_pending_https%3A%2F%2Fpb.example_user-1';
    const { values } = preferencesSyncContext({
        initialStorage: {
            [pendingKey]: JSON.stringify({
                version: 7,
                weeklyGoalKm: 50,
                maxHeartRate: 203,
                maxHeartRateCustom: true
            })
        },
        api: async () => ({ items: [] })
    });

    const pending = JSON.parse(values.get(pendingKey));
    assert.equal(pending.weeklyGoalKm, 50);
    assert.equal(Object.hasOwn(pending, 'maxHeartRate'), false);
    assert.equal(Object.hasOwn(pending, 'maxHeartRateCustom'), false);
});

test('version 5 cloud preferences migrate the default lower-panel order and visibility', () => {
    const preferences = normalizePreferences({
        version: 5,
        recordingMetricOrder: [
            'elev', 'map-distance', 'speed', 'moving',
            'map-heart-rate', 'map-cadence', 'avg-speed'
        ],
        recordingVisibleMetrics: ['elev', 'avg-speed']
    });

    assert.deepEqual(preferences.recordingMetricOrder, [
        'elev', 'map-distance', 'speed', 'moving',
        'map-heart-rate', 'avg-speed', 'map-cadence'
    ]);
    assert.deepEqual(preferences.recordingVisibleMetrics, [
        'elev', 'avg-speed', 'map-heart-rate', 'map-cadence'
    ]);
});

test('signed-in sync applies the owner preferences returned by PocketBase', async () => {
    const { context, values, calls, status } = preferencesSyncContext({
        api: async () => ({
            items: [{ id: 'preferences-1', preferences: { routeSound: false, mapStyle: 'osm', weeklyGoalKm: 45 } }]
        })
    });

    assert.equal(await context.syncCloudPreferences(), true);
    assert.match(calls[0][0], /api\/collections\/mtb_user_preferences\/records/);
    assert.equal(values.get('mtb_pro_route_sound'), '0');
    assert.equal(values.get('mtb_pro_map_style'), 'osm');
    assert.equal(values.get('mtb_pro_weekly_goal_km'), '45');
    assert.equal(values.get('mtb_pro_preferences_owner'), 'https://pb.example\nuser-1');
    assert.equal(status.textContent, 'Ajustes sincronizados con PocketBase.');
});

test('first sync creates a private preference record without device location data', async () => {
    let createdRecord = null;
    const { context, calls, warnings } = preferencesSyncContext({
        initialStorage: {
            mtb_pro_route_sound: '0',
            mtb_pro_map_style: 'satellite',
            mtb_pro_last_pos: '[12.5,103.9]'
        },
        api: async (path, method, body) => {
            if (method === 'POST') createdRecord = { path, body };
            return method === 'POST' ? { id: 'created' } : { items: [] };
        }
    });

    assert.equal(await context.syncCloudPreferences(), true, JSON.stringify(warnings));
    assert.equal(calls.length, 2);
    assert.equal(createdRecord.body.owner, 'user-1');
    assert.equal(createdRecord.body.preferences.routeSound, false);
    assert.equal(createdRecord.body.preferences.mapStyle, 'satellite');
    assert.equal(Object.hasOwn(createdRecord.body.preferences, 'mtb_pro_last_pos'), false);
});

test('offline preference sync makes no PocketBase request', async () => {
    const { context, calls, status } = preferencesSyncContext({
        online: false,
        api: async () => { throw new Error('should not be called'); }
    });

    assert.equal(await context.syncCloudPreferences(), false);
    assert.equal(calls.length, 0);
    assert.equal(status.textContent, 'Ajustes guardados en este dispositivo; la sincronización está pendiente.');
});

test('cloud preferences keep only valid, unique emergency contacts', () => {
    const preferences = normalizePreferences({
        safetyContacts: [
            { name: '  Ana  ', phone: '+34 600 123 456' },
            { name: 'Duplicado', phone: '+34600123456' },
            { name: '', phone: '+34600000001' },
            { name: 'Sin prefijo', phone: '0600123456' },
            { name: 'Luis', phone: '34611222333' },
            'texto',
            { name: 'C3', phone: '+34600000003' },
            { name: 'C4', phone: '+34600000004' },
            { name: 'C5', phone: '+34600000005' },
            { name: 'C6', phone: '+34600000006' }
        ]
    });
    assert.deepEqual(preferences.safetyContacts, [
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' },
        { name: 'C3', phone: '+34600000003' },
        { name: 'C4', phone: '+34600000004' },
        { name: 'C5', phone: '+34600000005' }
    ]);
    assert.deepEqual(normalizePreferences({}).safetyContacts, []);
});

test('signed-in sync restores the emergency contacts saved in the account', async () => {
    const contacts = [{ name: 'Ana', phone: '+34600123456' }];
    const { context, values } = preferencesSyncContext({
        api: async () => ({ items: [{ id: 'preferences-1', preferences: { safetyContacts: contacts } }] })
    });
    let applied = null;
    context.safetySetContacts = list => { applied = JSON.parse(JSON.stringify(list)); };

    assert.equal(await context.syncCloudPreferences(), true);
    assert.deepEqual(JSON.parse(values.get('mtb_pro_safety_contacts')), contacts);
    assert.deepEqual(applied, contacts);
});

test('first sync uploads the emergency contacts stored on the device', async () => {
    let createdRecord = null;
    const { context } = preferencesSyncContext({
        initialStorage: { mtb_pro_safety_contacts: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]) },
        api: async (path, method, body) => {
            if (method === 'POST') createdRecord = body;
            return method === 'POST' ? { id: 'created' } : { items: [] };
        }
    });

    assert.equal(await context.syncCloudPreferences(), true);
    assert.deepEqual(JSON.parse(JSON.stringify(createdRecord.preferences.safetyContacts)), [{ name: 'Ana', phone: '+34600123456' }]);
});

test('an older account record without contacts keeps device contacts and schedules an upload', async () => {
    const local = [{ name: 'Ana', phone: '+34600123456' }];
    const { context, values, timers } = preferencesSyncContext({
        initialStorage: {
            mtb_pro_safety_contacts: JSON.stringify(local),
            mtb_pro_preferences_owner: 'https://pb.example\nuser-1'
        },
        api: async () => ({ items: [{ id: 'preferences-1', preferences: { routeSound: false } }] })
    });

    assert.equal(await context.syncCloudPreferences(), true);
    assert.deepEqual(JSON.parse(values.get('mtb_pro_safety_contacts')), local);
    assert.equal(timers.length, 1);
});

test('switching accounts does not inherit the previous account emergency contacts', async () => {
    const { context, values, timers } = preferencesSyncContext({
        uid: 'user-2',
        initialStorage: {
            mtb_pro_safety_contacts: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]),
            mtb_pro_preferences_owner: 'https://pb.example\nuser-1'
        },
        api: async () => ({ items: [{ id: 'preferences-2', preferences: { routeSound: false } }] })
    });

    assert.equal(await context.syncCloudPreferences(), true);
    assert.deepEqual(JSON.parse(values.get('mtb_pro_safety_contacts')), []);
    assert.equal(timers.length, 0);
});

test('contacts added while signed out are merged with the account contacts and uploaded', async () => {
    const { context, values, timers } = preferencesSyncContext({
        uid: 'user-2',
        initialStorage: {
            mtb_pro_safety_contacts: JSON.stringify([
                { name: 'Eva', phone: '+34600555444' },
                { name: 'Ana', phone: '+34600123456' }
            ]),
            mtb_pro_safety_contacts_unsynced: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]),
            mtb_pro_preferences_owner: 'https://pb.example\nuser-1'
        },
        api: async () => ({ items: [{ id: 'preferences-2', preferences: {
            safetyContacts: [{ name: 'Luis', phone: '+34600999888' }, { name: 'Ana bis', phone: '+34600123456' }]
        } }] })
    });

    assert.equal(await context.syncCloudPreferences(), true);
    const phones = JSON.parse(values.get('mtb_pro_safety_contacts')).map(contact => contact.phone);
    assert.deepEqual(phones, ['+34600999888', '+34600123456']);
    assert.equal(timers.length, 1);
});

test('a local change made during the request is not overwritten by the account', async () => {
    const holder = {};
    holder.ctx = preferencesSyncContext({
        initialStorage: {
            mtb_pro_route_sound: 'true',
            mtb_pro_preferences_owner: 'https://pb.example\nuser-1'
        },
        api: async () => {
            const key = holder.ctx.context.cloudPreferencesPendingKey('user-1', 'https://pb.example');
            holder.ctx.values.set(key, JSON.stringify({ routeSound: true }));
            return { items: [{ id: 'preferences-1', preferences: { routeSound: false } }] };
        }
    });

    assert.equal(await holder.ctx.context.syncCloudPreferences(), true);
    assert.equal(holder.ctx.values.get('mtb_pro_route_sound'), 'true');
    assert.equal(holder.ctx.timers.length, 1);
});

test('a pending upload includes the contacts added while signed out', async () => {
    const holder = {};
    holder.ctx = preferencesSyncContext({
        initialStorage: {
            mtb_pro_safety_contacts: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]),
            mtb_pro_safety_contacts_unsynced: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]),
            mtb_pro_preferences_owner: 'https://pb.example\nuser-1'
        },
        api: async (url, method, body) => {
            if (!method) return { items: [{ id: 'preferences-1', preferences: { safetyContacts: [] } }] };
            holder.body = body;
            return { id: 'preferences-1' };
        }
    });
    const key = holder.ctx.context.cloudPreferencesPendingKey('user-1', 'https://pb.example');
    holder.ctx.values.set(key, JSON.stringify({ routeSound: false, safetyContacts: [{ name: 'Luis', phone: '+34600999888' }] }));

    assert.equal(await holder.ctx.context.syncCloudPreferences(), true);
    assert.deepEqual(JSON.parse(JSON.stringify(holder.body.preferences.safetyContacts.map(contact => contact.phone))), ['+34600999888', '+34600123456']);
    assert.equal(holder.ctx.values.has('mtb_pro_safety_contacts_unsynced'), false);
    assert.equal(holder.ctx.values.has(key), false);
});

test('a pending snapshot replaced during the request does not overwrite newer local contacts', async () => {
    const holder = {};
    const newer = [{ name: 'Eva', phone: '+34600555444' }];
    holder.ctx = preferencesSyncContext({
        initialStorage: {
            mtb_pro_safety_contacts: JSON.stringify(newer),
            mtb_pro_preferences_owner: 'https://pb.example\nuser-1'
        },
        api: async (url, method) => {
            if (method) throw new Error('no debería subir el pendiente antiguo');
            holder.ctx.values.set(holder.key, JSON.stringify({ routeSound: false, safetyContacts: newer }));
            return { items: [{ id: 'preferences-1', preferences: { safetyContacts: [] } }] };
        }
    });
    holder.key = holder.ctx.context.cloudPreferencesPendingKey('user-1', 'https://pb.example');
    holder.ctx.values.set(holder.key, JSON.stringify({ routeSound: false }));

    assert.equal(await holder.ctx.context.syncCloudPreferences(), true);
    assert.deepEqual(JSON.parse(holder.ctx.values.get('mtb_pro_safety_contacts')), newer);
    assert.equal(holder.ctx.timers.length, 1);
});

test('an old pending snapshot after an account change does not carry the previous account contacts', async () => {
    const holder = {};
    holder.ctx = preferencesSyncContext({
        uid: 'user-2',
        initialStorage: {
            mtb_pro_safety_contacts: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]),
            mtb_pro_preferences_owner: 'https://pb.example\nuser-1'
        },
        api: async (url, method, body) => {
            if (!method) return { items: [] };
            holder.body = body;
            return { id: 'preferences-2' };
        }
    });
    const key = holder.ctx.context.cloudPreferencesPendingKey('user-2', 'https://pb.example');
    holder.ctx.values.set(key, JSON.stringify({ routeSound: false }));

    assert.equal(await holder.ctx.context.syncCloudPreferences(), true);
    assert.equal(holder.body.preferences.safetyContacts.length, 0);
});

test('a contact added while a new account has no record yet is kept for the follow-up upload', async () => {
    const holder = {};
    const added = [{ name: 'Eva', phone: '+34600555444' }];
    holder.ctx = preferencesSyncContext({
        uid: 'user-2',
        initialStorage: { mtb_pro_preferences_owner: 'https://pb.example\nuser-1' },
        api: async (url, method) => {
            if (method) throw new Error('no debería subir los valores por defecto');
            holder.ctx.values.set('mtb_pro_safety_contacts', JSON.stringify(added));
            holder.ctx.values.set(holder.key, JSON.stringify({ routeSound: false, safetyContacts: added }));
            return { items: [] };
        }
    });
    holder.key = holder.ctx.context.cloudPreferencesPendingKey('user-2', 'https://pb.example');

    assert.equal(await holder.ctx.context.syncCloudPreferences(), true);
    assert.deepEqual(JSON.parse(holder.ctx.values.get('mtb_pro_safety_contacts')), added);
    assert.equal(holder.ctx.timers.length, 1);
});

test('account deletion resets only that account’s synced preferences and preserves local statistics', async () => {
    const server = 'https://pb.example';
    const uid = 'user-1';
    const pendingKey = `mtb_pro_preferences_pending_${encodeURIComponent(server)}_${uid}`;
    const offlineKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(`${server}\n${uid}`)}`;
    const { context, values, contactsApplied, wasSyncCancelled } = preferencesCleanupContext({
        initialStorage: {
            mtb_pro_preferences_owner: `${server}\n${uid}`,
            mtb_pro_safety_contacts: JSON.stringify([{ name: 'Old', phone: '+34600999888' }]),
            mtb_pro_safety_contacts_unsynced: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]),
            [offlineKey]: JSON.stringify([{ name: 'Ana', phone: '+34600123456' }]),
            [pendingKey]: JSON.stringify({ routeSound: false }),
            mtb_pro_route_sound: '0',
            mtb_pro_map_style: 'street',
            mtb_pro_stats_ftp: '250',
            mtb_pro_stats_weight: '70',
            mtb_pro_stats_age: '35',
            mtb_pro_stats_height_cm: '180',
            mtb_pro_stats_hr_max: '190'
        }
    });

    assert.equal(await context.clearDeletedAccountPreferences(server, uid), true);
    assert.deepEqual(JSON.parse(values.get('mtb_pro_safety_contacts')), []);
    assert.deepEqual(contactsApplied.at(-1), []);
    assert.equal(values.has('mtb_pro_preferences_owner'), false);
    assert.equal(values.has(pendingKey), false);
    assert.equal(values.has(offlineKey), false);
    assert.equal(values.has('mtb_pro_safety_contacts_unsynced'), false);
    assert.equal(values.get('mtb_pro_route_sound'), '1');
    assert.equal(values.get('mtb_pro_map_style'), 'topographic');
    assert.equal(values.has('mtb_pro_stats_ftp'), false);
    assert.equal(values.get('mtb_pro_stats_weight'), '70');
    assert.equal(values.get('mtb_pro_stats_age'), '35');
    assert.equal(values.get('mtb_pro_stats_height_cm'), '180');
    assert.equal(values.get('mtb_pro_stats_hr_max'), '190');
    assert.equal(wasSyncCancelled(), true);
});

test('account deletion preserves preferences owned by another account', async () => {
    const server = 'https://pb.example';
    const uid = 'user-1';
    const otherScope = `${server}\nuser-2`;
    const { context, values, wasSyncCancelled } = preferencesCleanupContext({
        initialStorage: {
            mtb_pro_preferences_owner: otherScope,
            [`mtb_pro_preferences_pending_${encodeURIComponent(server)}_${uid}`]: JSON.stringify({ routeSound: false }),
            mtb_pro_route_sound: '0',
            mtb_pro_stats_ftp: '250'
        }
    });

    assert.equal(await context.clearDeletedAccountPreferences(server, uid), true);
    assert.equal(values.get('mtb_pro_preferences_owner'), otherScope);
    assert.equal(values.get('mtb_pro_route_sound'), '0');
    assert.equal(values.get('mtb_pro_stats_ftp'), '250');
    assert.equal(values.has(`mtb_pro_preferences_pending_${encodeURIComponent(server)}_${uid}`), false);
    assert.equal(wasSyncCancelled(), true);
});

test('account preference cleanup retains ownership marker after a partial reset and retries', async () => {
    const server = 'https://pb.example';
    const uid = 'user-1';
    const scope = `${server}\n${uid}`;
    let failed = false;
    const { context, values } = preferencesCleanupContext({
        initialStorage: {
            mtb_pro_preferences_owner: scope,
            mtb_pro_route_sound: '0',
            mtb_pro_route_vibration: '0',
            mtb_pro_stats_ftp: '250'
        },
        onSetItem(key) {
            if (!failed && key === 'mtb_pro_route_vibration') {
                failed = true;
                throw new Error('injected-preference-write-failure');
            }
        }
    });

    await assert.rejects(
        context.clearDeletedAccountPreferences(server, uid),
        /injected-preference-write-failure/
    );
    assert.equal(values.get('mtb_pro_preferences_owner'), scope);
    assert.equal(values.get('mtb_pro_route_sound'), '1');
    assert.equal(values.get('mtb_pro_route_vibration'), '0');

    assert.equal(await context.clearDeletedAccountPreferences(server, uid), true);
    assert.equal(values.has('mtb_pro_preferences_owner'), false);
    assert.equal(values.get('mtb_pro_route_sound'), '1');
    assert.equal(values.get('mtb_pro_route_vibration'), '1');
    assert.equal(values.has('mtb_pro_stats_ftp'), false);
});

test('offline contact edits override stale server data only for their original account', async () => {
    const ownerScope = 'https://pb.example\nuser-1';
    const offlineKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(ownerScope)}`;
    const edited = [{ name: 'Ana actualizada', phone: '+34600999888' }];
    const { context, values, calls } = preferencesSyncContext({
        initialStorage: {
            mtb_pro_preferences_owner: ownerScope,
            [offlineKey]: JSON.stringify(edited)
        },
        api: async (url, method, body) => method
            ? { id: 'preferences-1', body }
            : { items: [{ id: 'preferences-1', preferences: {
                safetyContacts: [{ name: 'Ana', phone: '+34600123456' }]
            } }] }
    });
    let applied = null;
    context.safetySetContacts = contacts => { applied = JSON.parse(JSON.stringify(contacts)); };

    assert.equal(await context.syncCloudPreferences(), true);
    assert.equal(calls[1][1], 'PATCH');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[1][2].preferences.safetyContacts)), edited);
    assert.deepEqual(JSON.parse(values.get('mtb_pro_safety_contacts')), edited);
    assert.deepEqual(applied, edited);
    assert.equal(values.has(offlineKey), false);
});

test('offline contact deletions sync to the original account', async () => {
    const ownerScope = 'https://pb.example\nuser-1';
    const offlineKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(ownerScope)}`;
    const remaining = [{ name: 'Luis', phone: '+34611222333' }];
    const { context, values, calls } = preferencesSyncContext({
        initialStorage: {
            mtb_pro_preferences_owner: ownerScope,
            [offlineKey]: JSON.stringify(remaining)
        },
        api: async (url, method, body) => method
            ? { id: 'preferences-1', body }
            : { items: [{ id: 'preferences-1', preferences: {
                safetyContacts: [
                    { name: 'Ana', phone: '+34600123456' },
                    ...remaining
                ]
            } }] }
    });

    assert.equal(await context.syncCloudPreferences(), true);
    assert.deepEqual(
        JSON.parse(JSON.stringify(calls[1][2].preferences.safetyContacts)),
        remaining
    );
    assert.equal(values.has(offlineKey), false);
});

test('offline contact changes for another account are not applied or cleared', async () => {
    const ownerScope = 'https://pb.example\nuser-1';
    const offlineKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(ownerScope)}`;
    const accountTwoContacts = [{ name: 'Bea', phone: '+34600666777' }];
    const { context, values, calls } = preferencesSyncContext({
        uid: 'user-2',
        initialStorage: {
            mtb_pro_preferences_owner: ownerScope,
            [offlineKey]: JSON.stringify([{ name: 'Ana editada', phone: '+34600999888' }])
        },
        api: async (url, method, body) => method
            ? { id: 'preferences-2', body }
            : { items: [{ id: 'preferences-2', preferences: { safetyContacts: accountTwoContacts } }] }
    });

    assert.equal(await context.syncCloudPreferences(), true);
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(values.get('mtb_pro_safety_contacts')), accountTwoContacts);
    assert.equal(values.has(offlineKey), true);
});
