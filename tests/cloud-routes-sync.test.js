'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const MTBElevationCorrection = require('../app/elevation-correction.js');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-routes-sync.js'), 'utf8')
    .replace(/\r\n/g, '\n');

function functionSource(startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start);
    assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
    assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
    return source.slice(start, end);
}

function routeFormContext(maxBytes = 26214400) {
    return vm.createContext({
        ACTIVITY_TYPES: { mtb: {}, hiking: {}, road: {}, horse: {}, running: {} },
        Blob,
        Cloud: { uid: 'user-a' },
        DB: { async loadRoutePhotos(route) { return route; } },
        FormData,
        MTBElevationCorrection,
        ROUTE_NICKNAME_LIMIT: 32,
        ROUTE_TRACK_MAX_BYTES: maxBytes,
        activityTypeFromName: () => null,
        routePoisForSync: async pois => pois
    });
}

test('recorded routes remain local until their originating account is active', () => {
    const context = vm.createContext({});
    vm.runInContext(`${functionSource('function routeBelongsToGarageAccount(', '\nfunction cloudSyncStorageKey')}\nglobalThis.belongs = routeBelongsToGarageAccount;`, context);
    const route = { garageOwnerIdentity: JSON.stringify(['https://pb.example', 'alice']) };
    assert.equal(context.belongs(route, 'https://pb.example', 'alice'), true);
    assert.equal(context.belongs(route, 'https://pb.example', 'bob'), false);
    assert.equal(context.belongs(route, 'https://other.example', 'alice'), false);
    assert.equal(context.belongs({ accountOwnerIdentity: JSON.stringify(['https://pb.example', 'alice']) }, 'https://pb.example', 'alice'), true);
    assert.equal(context.belongs({ remoteOwnerId: 'alice', remoteServer: 'https://pb.example' }, 'https://pb.example', 'bob'), false);
    assert.equal(context.belongs({ remoteOwnerId: 'alice', remoteServer: 'https://pb.example' }, 'https://pb.example', 'alice'), true);
    assert.equal(context.belongs({}, 'https://pb.example', 'bob'), false);
    assert.equal(context.belongs({ localDataScope: 'device' }, 'https://pb.example', 'bob'), false);
    assert.equal(context.belongs({
        localDataScope: 'device',
        garageOwnerIdentity: JSON.stringify(['https://pb.example', 'bob'])
    }, 'https://pb.example', 'bob'), false);
});

test('local route sync uploads an unmatched route and persists its remote identity', async () => {
    const calls = [];
    const context = vm.createContext({
        ACTIVITY_TYPES: { mtb: {}, hiking: {}, road: {}, horse: {}, running: {} },
        Cloud: { groupCode: '' },
        DB: {},
        activityTypeFromName: () => null,
        routeBelongsToGarageAccount: () => true,
        routeForm: async route => ({ routeId: route.id }),
        putLocal: async route => calls.push(['putLocal', route.id]),
        console
    });
    vm.runInContext(
        `${functionSource('async function syncLocalRoutes(', '\nlet syncing =')}\nglobalThis.testSyncLocalRoutes = syncLocalRoutes;`,
        context
    );
    const route = { id: 21, name: 'Local route', activityType: 'mtb' };
    const result = await context.testSyncLocalRoutes({
        savedRoutes: [route],
        skipRemoteIds: new Set(),
        fullAudit: true,
        pendingRemoteByClient: new Map(),
        authorizedLocalDeleteIds: new Set(),
        retryServer: 'https://pb.example',
        retryUid: 'user-a',
        nickname: 'Rider',
        byClient: new Map(),
        byRemoteId: new Map(),
        blockedIds: new Set(),
        rankingDeletionFor: () => false,
        isCurrentSync: () => true,
        syncCloudApi: async (...args) => {
            calls.push(['syncCloudApi', ...args]);
            return { id: 'remote-21', updated: '2026-01-01T10:00:00Z' };
        },
        syncRouteRanking: async () => {},
        hasPendingGroupRanking: () => false,
        downloadRouteData: async () => null,
        noteSyncFailure: () => {},
        manual: false,
        onGarageUsageChanged: () => {},
        onRouteDeleted: () => {}
    });

    assert.equal(result.pushed, 1);
    assert.equal(route.remoteId, 'remote-21');
    assert.equal(route.remoteServer, 'https://pb.example');
    assert.equal(route.remoteOwnerId, 'user-a');
    assert.equal(calls.some(call => call[0] === 'syncCloudApi' && call[1] === '/api/collections/routes/records'), true);
    assert.equal(calls.some(call => call[0] === 'putLocal' && call[1] === 21), true);
});

test('a route edited during an indoor-track download keeps its sync conflict baseline', async () => {
    const calls = [];
    const context = vm.createContext({
        ACTIVITY_TYPES: { mtb: {}, hiking: {}, road: {}, horse: {}, running: {} },
        Cloud: { groupCode: '' },
        DB: {},
        activityTypeFromName: () => null,
        routeBelongsToGarageAccount: () => true,
        routeForm: async route => ({ routeId: route.id }),
        putLocal: async route => calls.push(['putLocal', route.remoteUpdated]),
        console
    });
    vm.runInContext(
        `${functionSource('async function syncLocalRoutes(', '\nlet syncing =')}\nglobalThis.testSyncLocalRoutes = syncLocalRoutes;`,
        context
    );
    const route = {
        id: 21,
        name: 'Local route',
        activityType: 'mtb',
        remoteId: 'remote-21',
        remoteServer: 'https://pb.example',
        remoteOwnerId: 'user-a',
        remoteUpdated: '2026-01-01T10:00:00Z'
    };
    const blockedIds = new Set();
    const result = await context.testSyncLocalRoutes({
        savedRoutes: [route],
        skipRemoteIds: new Set(),
        fullAudit: true,
        pendingRemoteByClient: new Map(),
        authorizedLocalDeleteIds: new Set(),
        retryServer: 'https://pb.example',
        retryUid: 'user-a',
        nickname: 'Rider',
        byClient: new Map(),
        byRemoteId: new Map([['remote-21', {
            id: 'remote-21',
            updated: '2026-01-01T11:00:00Z',
            track: true,
            activityType: 'mtb'
        }]]),
        blockedIds,
        rankingDeletionFor: () => false,
        isCurrentSync: () => true,
        syncCloudApi: async () => {},
        syncRouteRanking: async () => {},
        hasPendingGroupRanking: () => false,
        downloadRouteData: async () => {
            route.dirty = true;
            return { skippedIndoor: true };
        },
        noteSyncFailure: message => calls.push(['failure', message]),
        onGarageUsageChanged() {},
        onRouteDeleted() {}
    });

    assert.equal(result.pushed, 0);
    assert.equal(route.remoteUpdated, '2026-01-01T10:00:00Z');
    assert.equal(route.syncConflict.remoteUpdated, '2026-01-01T11:00:00Z');
    assert.equal(blockedIds.has(route.id), true);
    assert.deepEqual(calls[0], ['putLocal', '2026-01-01T10:00:00Z']);
});

test('local route sync restores MDT05 correction metadata from a changed remote track', async () => {
    const calls = [];
    const context = vm.createContext({
        ACTIVITY_TYPES: { mtb: {}, hiking: {}, road: {}, horse: {}, running: {} },
        Cloud: { groupCode: '' },
        DB: {},
        activityTypeFromName: () => null,
        routeBelongsToGarageAccount: () => true,
        routeForm: async route => ({ routeId: route.id }),
        putLocal: async route => calls.push(['putLocal', route.elevationCorrection]),
        console
    });
    vm.runInContext(
        `${functionSource('async function syncLocalRoutes(', '\nlet syncing =')}\nglobalThis.testSyncLocalRoutes = syncLocalRoutes;`,
        context
    );
    const correction = {
        version: 1,
        source: 'IGN MDT05',
        status: 'complete',
        sampleSpacingMeters: 10,
        sampleCount: 20,
        computedAt: '2026-12-06T12:00:00.000Z',
        ascentM: 125,
        descentM: 99
    };
    const route = {
        id: 21,
        name: 'Local route',
        activityType: 'mtb',
        remoteId: 'remote-21',
        remoteServer: 'https://pb.example',
        remoteOwnerId: 'user-a',
        remoteUpdated: '2026-01-01T10:00:00Z'
    };
    const result = await context.testSyncLocalRoutes({
        savedRoutes: [route],
        skipRemoteIds: new Set(),
        fullAudit: true,
        pendingRemoteByClient: new Map(),
        authorizedLocalDeleteIds: new Set(),
        retryServer: 'https://pb.example',
        retryUid: 'user-a',
        nickname: 'Rider',
        byClient: new Map(),
        byRemoteId: new Map([['remote-21', {
            id: 'remote-21',
            updated: '2026-02-01T10:00:00Z',
            name: 'Local route',
            activityType: 'mtb',
            createdBy: 'Rider',
            track: 'track.json'
        }]]),
        blockedIds: new Set(),
        rankingDeletionFor: () => false,
        isCurrentSync: () => true,
        syncCloudApi: async () => null,
        syncRouteRanking: async () => {},
        hasPendingGroupRanking: () => false,
        downloadRouteData: async () => ({
            points: [[1, 2], [3, 4]],
            hasPrivateMetadata: true,
            activityType: 'mtb',
            endedAt: null,
            timeStats: null,
            garageBikeId: null,
            garageOwnerIdentity: null,
            description: '',
            pois: [],
            elevationCorrection: correction
        }),
        noteSyncFailure: () => {},
        onGarageUsageChanged: () => {},
        onRouteDeleted: () => {}
    });

    assert.equal(result.pushed, 0);
    assert.deepEqual(route.elevationCorrection, correction);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'putLocal');
});

test('local route sync applies an authorized remote deletion to the local route list', async () => {
    const calls = [];
    const context = vm.createContext({
        Cloud: { groupCode: '' },
        DB: { async deleteRoute(id) { calls.push(['deleteRoute', id]); } },
        routeBelongsToGarageAccount: () => true,
        console
    });
    vm.runInContext(
        `${functionSource('async function syncLocalRoutes(', '\nlet syncing =')}\nglobalThis.testSyncLocalRoutes = syncLocalRoutes;`,
        context
    );
    const route = {
        id: 21,
        remoteId: 'remote-21',
        remoteServer: 'https://pb.example'
    };
    const deleted = [];
    let garageUsageChanged = false;
    const result = await context.testSyncLocalRoutes({
        savedRoutes: [route],
        skipRemoteIds: new Set(),
        fullAudit: true,
        pendingRemoteByClient: new Map(),
        authorizedLocalDeleteIds: new Set(['remote-21']),
        retryServer: 'https://pb.example',
        retryUid: 'user-a',
        nickname: 'Rider',
        byClient: new Map(),
        byRemoteId: new Map(),
        blockedIds: new Set(),
        rankingDeletionFor: () => false,
        isCurrentSync: () => true,
        syncCloudApi: async () => { throw new Error('No remote call expected'); },
        syncRouteRanking: async () => {},
        hasPendingGroupRanking: () => false,
        downloadRouteData: async () => null,
        noteSyncFailure: () => {},
        manual: false,
        onGarageUsageChanged: () => { garageUsageChanged = true; },
        onRouteDeleted: id => deleted.push(id)
    });

    assert.equal(result.pushed, 0);
    assert.deepEqual(deleted, [21]);
    assert.equal(garageUsageChanged, true);
    assert.deepEqual(calls, [['deleteRoute', 21]]);
});

test('private route sync carries description, photo POIs, activity type, elevation correction, and points', async () => {
    const context = routeFormContext();
    vm.runInContext(
        `${functionSource('async function routeForm(', '\nasync function flushPendingDeletes')}\nglobalThis.testRouteForm = routeForm;`,
        context
    );

    const form = await context.testRouteForm({
        id: 21,
        name: 'MTB loop',
        kind: 'recorded',
        activityType: 'mtb',
        garageBikeId: 'bike-2',
        garageOwnerIdentity: '["https://pb.example","user-a"]',
        endedAt: '2026-01-01T10:01:00Z',
        timeStats: { movingMs: 20000, stoppedMs: 15000, unknownMs: 25000 },
        description: 'Sunrise ride',
        elevationCorrection: {
            version: 1,
            source: 'IGN MDT05',
            status: 'complete',
            sampleSpacingMeters: 10,
            sampleCount: 20,
            computedAt: '2026-12-06T12:00:00.000Z',
            ascentM: 125,
            descentM: 99
        },
        points: [[1, 2, 100]],
        pois: [{ lat: 1, lng: 2, caption: 'Photo', photoData: 'encoded-photo' }]
    });
    const track = JSON.parse(await form.get('track').text());

    assert.equal(form.get('activityType'), 'mtb');
    assert.equal(track.format, 2);
    assert.equal(track.activityType, 'mtb');
    assert.equal(track.garageBikeId, 'bike-2');
    assert.equal(track.garageOwnerIdentity, '["https://pb.example","user-a"]');
    assert.equal(track.endedAt, '2026-01-01T10:01:00Z');
    assert.deepEqual(track.timeStats, { movingMs: 20000, stoppedMs: 15000, unknownMs: 25000 });
    assert.equal(track.description, 'Sunrise ride');
    assert.equal(track.elevationCorrection.ascentM, 125);
    assert.equal(track.elevationCorrection.descentM, 99);
    assert.equal(track.pois[0].caption, 'Photo');
    assert.deepEqual(Array.from(track.points[0]), [1, 2, 100]);
});

test('private route sync transmits every supported activity type', async () => {
    const context = routeFormContext();
    vm.runInContext(
        `${functionSource('async function routeForm(', '\nasync function flushPendingDeletes')}\nglobalThis.testRouteForm = routeForm;`,
        context
    );

    for (const activityType of ['mtb', 'hiking', 'road', 'horse', 'running']) {
        const form = await context.testRouteForm({
            id: 21,
            name: 'Activity test',
            activityType,
            points: []
        });
        assert.equal(form.get('activityType'), activityType);
    }
});

test('remote track normalization preserves imported cumulative elevation values', () => {
    const context = vm.createContext({});
    vm.runInContext(
        `${functionSource('function normalizeRemoteTrack(', '\nfunction getRouteNickname')}\nglobalThis.testNormalizeRemoteTrack = normalizeRemoteTrack;`,
        context
    );

    const normalized = context.testNormalizeRemoteTrack([
        [42, -8, 100, null, null, null, null, null, null, 235],
        [42.001, -8, 105, null, null, null, null, null, null, 240]
    ]);

    assert.equal(normalized[0][9], 235);
});

test('remote track normalization preserves recorded segment breaks and accepts continuous tracks', () => {
    const context = vm.createContext({});
    vm.runInContext(
        `${functionSource('function normalizeRemoteTrack(', '\nfunction getRouteNickname')}\nglobalThis.testNormalizeRemoteTrack = normalizeRemoteTrack;`,
        context
    );

    const separated = context.testNormalizeRemoteTrack([
        [42, -8],
        null,
        [42.01, -8]
    ]);
    const continuous = context.testNormalizeRemoteTrack([
        [42, -8],
        [42.01, -8]
    ]);

    assert.equal(separated.length, 2);
    assert.equal(separated[1][5], 1);
    assert.equal(continuous.length, 2);
    assert.equal(continuous[1][5], null);
});

test('remote track normalization rejects missing coordinates but preserves zero', () => {
    const context = vm.createContext({});
    vm.runInContext(
        `${functionSource('function normalizeRemoteTrack(', '\nfunction getRouteNickname')}\nglobalThis.testNormalizeRemoteTrack = normalizeRemoteTrack;`,
        context
    );

    assert.equal(context.testNormalizeRemoteTrack([[40, null], [40.001, -3]]), null);
    assert.equal(context.testNormalizeRemoteTrack([['', -3], [40.001, -3]]), null);
    assert.deepEqual(
        Array.from(context.testNormalizeRemoteTrack([[0, 0], [0.001, 0]])[0].slice(0, 2)),
        [0, 0]
    );
});

test('private route sync rejects tracks larger than the server file limit', async () => {
    const context = routeFormContext(16);
    vm.runInContext(
        `${functionSource('async function routeForm(', '\nasync function flushPendingDeletes')}\nglobalThis.testRouteForm = routeForm;`,
        context
    );

    await assert.rejects(
        context.testRouteForm({ id: 22, points: [[1, 2, 'a long value that exceeds this test limit']] }),
        /límite de 25 MiB/
    );
});

test('private route metadata parser supports the new format and legacy point arrays', () => {
    const context = vm.createContext({
        MTBElevationCorrection,
        normalizeRemoteTrack(value) {
            if (Array.isArray(value)) return value;
            return value && Array.isArray(value.points) ? value.points : null;
        },
        routePoisFromSync(pois) { return (Array.isArray(pois) ? pois : []).map(poi => ({ ...poi, photo: 'blob' })); }
    });
    vm.runInContext(
        `${functionSource('function routeDataFromSync(', '\nasync function putLocal')}\nglobalThis.testRouteDataFromSync = routeDataFromSync;`,
        context
    );

    const legacy = context.testRouteDataFromSync([[1, 2], [3, 4]]);
    const legacyIndoor = context.testRouteDataFromSync({
        indoor: true,
        points: [],
        sensorSamples: [{ elapsedSec: 5, heartRateBpm: 140 }]
    });
    const current = context.testRouteDataFromSync({
        format: 2,
        points: [[5, 6], [7, 8]],
        endedAt: '2026-01-01T10:01:00Z',
        timeStats: { movingMs: 20000, stoppedMs: 15000, unknownMs: 25000 },
        description: 'Private note',
        elevationCorrection: {
            version: 1,
            source: 'IGN MDT05',
            status: 'complete',
            sampleSpacingMeters: 10,
            sampleCount: 20,
            computedAt: '2026-12-06T12:00:00.000Z',
            ascentM: 125,
            descentM: 99
        },
        pois: [{ lat: 5, lng: 6, caption: 'Viewpoint' }]
    });

    assert.equal(legacy.hasPrivateMetadata, false);
    assert.equal(legacy.description, null);
    assert.deepEqual(JSON.parse(JSON.stringify(legacyIndoor)), { skippedIndoor: true });
    assert.equal(current.hasPrivateMetadata, true);
    assert.equal(current.endedAt, '2026-01-01T10:01:00Z');
    assert.deepEqual(current.timeStats, { movingMs: 20000, stoppedMs: 15000, unknownMs: 25000 });
    assert.equal(current.description, 'Private note');
    assert.equal(current.elevationCorrection.ascentM, 125);
    assert.equal(legacy.elevationCorrection, null);
    assert.equal(current.pois[0].photo, 'blob');
});
