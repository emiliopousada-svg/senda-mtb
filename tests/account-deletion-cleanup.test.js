'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const cleanupSource = fs.readFileSync(
    path.join(__dirname, '..', 'app', 'account-deletion-cleanup.js'),
    'utf8'
);

function cleanupContext({
    failDatabase = false,
    omitAvatarHelper = false,
    currentSession = null,
    recordingGate = null
} = {}) {
    const calls = [];
    const localStorage = {
        removeItem(key) { calls.push(['removeItem', key]); }
    };
    const context = vm.createContext({
        DB: {
            db: {},
            async deleteAccountData(server, uid) {
                calls.push(['routes', server, uid]);
                if (failDatabase) throw new Error('indexeddb-write-failed');
            }
        },
        recordingClearDeletedAccountData: async (server, uid) => {
            calls.push(['recording', server, uid]);
            if (recordingGate) await recordingGate;
        },
        clearDeletedAccountGarageData: async (server, uid) => calls.push(['garage', server, uid]),
        clearDeletedAccountPreferences: async (server, uid) => calls.push(['preferences', server, uid]),
        ...(omitAvatarHelper ? {} : {
            clearDeletedAccountAvatar: async (uid, server) => calls.push(['avatar', uid, server])
        }),
        clearDeletedAccountGroupState: async (server, uid) => calls.push(['groups', server, uid]),
        profileClearDeletedAccountLocation: async uid => calls.push(['profile-location', uid]),
        gpsClearDeletedAccountLocation: async () => calls.push(['last-location']),
        communityClearDeletedAccountPrivateZones: async () => calls.push(['private-zones']),
        safetyClearDeletedAccountData: async (server, uid, options) => calls.push([
            'safety', server, uid, options
        ]),
        sensorsClearDeletedAccountData: async () => calls.push(['sensors']),
        localStorage,
        ...(currentSession ? { Cloud: currentSession } : {}),
        console: { error() {} }
    });
    vm.runInContext(cleanupSource, context);
    return { context, calls };
}

test('local account cleanup runs every required data category', async () => {
    const { context, calls } = cleanupContext();

    assert.equal(
        await context.clearLocalAccountDeletionData('https://server.example', 'user-1'),
        true
    );
    assert.deepEqual(calls.map(call => call[0]), [
        'recording', 'routes', 'garage', 'preferences', 'avatar', 'groups',
        'profile-location', 'last-location', 'private-zones', 'safety', 'sensors'
    ]);
});

test('local account cleanup reports IndexedDB failures and missing helpers', async () => {
    const databaseFailure = cleanupContext({ failDatabase: true });
    await assert.rejects(
        databaseFailure.context.clearLocalAccountDeletionData('https://server.example', 'user-1'),
        /base de datos local: indexeddb-write-failed/
    );
    assert.equal(databaseFailure.calls.some(call => call[0] === 'sensors'), true);

    const missingHelper = cleanupContext({ omitAvatarHelper: true });
    await assert.rejects(
        missingHelper.context.clearLocalAccountDeletionData('https://server.example', 'user-1'),
        /avatar local: clearDeletedAccountAvatar is not defined/
    );
});

test('local account cleanup preserves another active account global data', async () => {
    const { context, calls } = cleanupContext({
        currentSession: {
            server: 'https://server.example',
            uid: 'user-2',
            loggedIn: () => true
        }
    });

    assert.equal(
        await context.clearLocalAccountDeletionData('https://server.example', 'user-1'),
        true
    );
    assert.equal(calls.some(call => call[0] === 'last-location'), false);
    assert.equal(calls.some(call => call[0] === 'private-zones'), false);
    assert.equal(calls.some(call => call[0] === 'sensors'), false);
    assert.equal(
        JSON.stringify(calls.find(call => call[0] === 'safety').slice(1)),
        JSON.stringify(['https://server.example', 'user-1', { preserveGlobal: true }])
    );
});

test('local account cleanup rechecks the session before global cleanup', async () => {
    let releaseRecording;
    const recordingGate = new Promise(resolve => { releaseRecording = resolve; });
    const currentSession = {
        server: 'https://server.example',
        uid: 'user-1',
        loggedIn: () => true
    };
    const { context, calls } = cleanupContext({ currentSession, recordingGate });

    const cleanup = context.clearLocalAccountDeletionData('https://server.example', 'user-1');
    await Promise.resolve();
    currentSession.uid = 'user-2';
    releaseRecording();
    await cleanup;

    assert.equal(calls.some(call => call[0] === 'last-location'), false);
    assert.equal(calls.some(call => call[0] === 'private-zones'), false);
    assert.equal(calls.some(call => call[0] === 'sensors'), false);
    assert.equal(JSON.stringify(calls.find(call => call[0] === 'safety').slice(1)),
        JSON.stringify(['https://server.example', 'user-1', { preserveGlobal: true }]));
});

test('sensor identifiers are removed only after connected Bluetooth sensors disconnect', async () => {
    const sensorSource = fs.readFileSync(
        path.join(__dirname, '..', 'app', 'sensors.js'),
        'utf8'
    );
    const calls = [];
    const storage = new Set(['mtb_pro_ble_sensors_v1', 'mtb_pro_hr_device']);
    let failDisconnect = true;
    const sensorTypes = ['hr', 'cadence', 'power', 'speed'];
    const sensorStates = Object.fromEntries(sensorTypes.map(type => [type, {
        generation: 1,
        timer: null,
        deviceId: type === 'hr' ? 'sensor-1' : null,
        subscription: type === 'hr' ? 'subscription-1' : null,
        connected: type === 'hr',
        alerted: false,
        readingTimer: null
    }]));
    const context = vm.createContext({
        SENSOR_TYPES: sensorTypes,
        SENSOR_REGISTRY_KEY: 'mtb_pro_ble_sensors_v1',
        SENSOR_LEGACY_HR_KEY: 'mtb_pro_hr_device',
        sensorStates,
        sensorConfigs: { hr: { service: 'heart-rate', characteristic: 'measurement', name: 'HR' } },
        sensorRegistry: { hr: { id: 'sensor-1', enabled: true } },
        clearSensorTimer() {},
        clearSensorReading() {},
        setSensorStatus() {},
        renderRegisteredSensors() { calls.push(['render']); },
        isNativeApp: () => true,
        async loadNativeBle() {
            return {
                async disconnectCharacteristic() {
                    calls.push(['disconnect']);
                    if (failDisconnect) {
                        failDisconnect = false;
                        throw new Error('ble-disconnect-failed');
                    }
                }
            };
        },
        async toggleWebHr() { calls.push(['web-hr-off']); },
        localStorage: { removeItem(key) { calls.push(['remove', key]); storage.delete(key); } },
        console: { warn() {} }
    });
    const start = sensorSource.indexOf('async function sensorsClearDeletedAccountData() {');
    const end = sensorSource.indexOf('\nasync function disableSensor(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${sensorSource.slice(start, end)}\nglobalThis.sensorsClearDeletedAccountData = sensorsClearDeletedAccountData;`,
        context
    );

    await assert.rejects(context.sensorsClearDeletedAccountData(), /No se pudieron desconectar los sensores: HR/);
    assert.equal(storage.has('mtb_pro_ble_sensors_v1'), true);
    assert.equal(sensorStates.hr.deviceId, 'sensor-1');

    assert.equal(await context.sensorsClearDeletedAccountData(), true);
    assert.equal(storage.size, 0);
    assert.equal(sensorStates.hr.deviceId, null);
});

test('profile cleanup removes the deleted UID locality without deleting another UID locality', () => {
    const profileSource = fs.readFileSync(
        path.join(__dirname, '..', 'app', 'profile.js'),
        'utf8'
    );
    const values = new Map([
        ['mtb_pro_profile_location', 'Other account town'],
        ['mtb_pro_profile_location_owner', 'user-2'],
        ['mtb_pro_profile_location_user_user-1', 'Deleted account town'],
        ['mtb_pro_profile_location_pending_user-1', 'Pending town']
    ]);
    const context = vm.createContext({
        localStorage: {
            getItem(key) { return values.has(key) ? values.get(key) : null; },
            setItem(key, value) { values.set(key, String(value)); },
            removeItem(key) { values.delete(key); }
        },
        Cloud: { uid: 'user-1', loggedIn: () => true },
        profileDisplayLocation() {},
        profileSetLocationNote() {}
    });
    const start = profileSource.indexOf("const PROFILE_LOCATION_KEY = 'mtb_pro_profile_location';");
    const end = profileSource.indexOf('\nfunction profileSetPendingAccountLocation(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${profileSource.slice(start, end)}\nglobalThis.profileClearDeletedAccountLocation = profileClearDeletedAccountLocation;`,
        context
    );

    assert.equal(context.profileClearDeletedAccountLocation('user-1'), true);
    assert.equal(values.get('mtb_pro_profile_location'), 'Other account town');
    assert.equal(values.get('mtb_pro_profile_location_owner'), 'user-2');
    assert.equal(values.has('mtb_pro_profile_location_user_user-1'), false);
    assert.equal(values.has('mtb_pro_profile_location_pending_user-1'), false);
});

test('location cleanup removes the last fix from storage and in-memory map state', () => {
    const gpsSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'gps.js'), 'utf8');
    const calls = [];
    const context = vm.createContext({
        localStorage: { removeItem(key) { calls.push(['remove', key]); } },
        lastLat: 40.1,
        lastLon: -3.2,
        lastAccuracy: 10,
        lastPositionAt: 123,
        lastGpsFixAccuracy: 10,
        lastGpsFixAt: 123,
        lastReliableGpsTimestamp: 123,
        userMarker: { id: 'last-fix' },
        map: { removeLayer(marker) { calls.push(['removeLayer', marker.id]); } }
    });
    const start = gpsSource.indexOf('function gpsClearDeletedAccountLocation() {');
    const end = gpsSource.indexOf('\nfunction resumeGpsAfterAppExitFailure()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${gpsSource.slice(start, end)}\nglobalThis.gpsClearDeletedAccountLocation = gpsClearDeletedAccountLocation;`,
        context
    );

    assert.equal(context.gpsClearDeletedAccountLocation(), true);
    assert.deepEqual(calls, [['remove', 'mtb_pro_last_pos'], ['removeLayer', 'last-fix']]);
    assert.equal(context.lastLat, null);
    assert.equal(context.lastLon, null);
    assert.equal(context.userMarker, null);
});

