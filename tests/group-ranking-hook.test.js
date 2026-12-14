'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const groupUtils = require('../pb_hooks/groups_utils.js');

const hookSource = fs.readFileSync(
    path.join(__dirname, '..', 'pb_hooks', 'groups.pb.js'),
    'utf8'
);

function rankingHookContext({
    route = true,
    startedAt = '2026-11-18T08:30:00.000Z',
    trackPoints,
    saveError,
    throwOnEof = false,
    existingEntry = null
} = {}) {
    const trackStartMs = Date.parse('2026-11-15T08:30:00.000Z');
    const track = {
        format: 2,
        points: trackPoints || [
            [0, 0, 100, trackStartMs],
            [0, 0.001, 110, trackStartMs + 100_000],
            [0, 0.002, 120, trackStartMs + 200_000]
        ]
    };
    const routeRecord = route ? {
        id: 'synced-route',
        getString(name) {
            return ({
                track: 'track.json',
                kind: 'recorded',
                startedAt,
                created: '2026-11-16T12:00:00.000Z'
            })[name] || '';
        },
        baseFilesPath() { return 'routes/synced-route'; }
    } : null;
    const savedEntries = existingEntry ? [existingEntry] : [];
    const queries = [];
    const loggedErrors = [];
    let response;
    const bytes = Buffer.from(JSON.stringify(track), 'utf8');
    let offset = 0;
    const app = {
        findRecordById(collection, id) {
            assert.equal(collection, 'users');
            assert.equal(id, 'user-1');
            return {
                id,
                getString: name => name === 'groupCode' ? 'group-1' : '',
                getBool: name => name === 'verified'
            };
        },
        findRecordsByFilter(collection, filter, _sort, _limit, _offset, params = {}) {
            queries.push({ collection, filter, params });
            if (collection === 'mtb_group_members') return [{ id: 'membership-1' }];
            if (collection === 'routes') return routeRecord ? [routeRecord] : [];
            if (collection === 'mtb_group_ranking_entries') return savedEntries;
            throw new Error(`Unexpected collection: ${collection}`);
        },
        findCollectionByNameOrId(name) { return name; },
        save(record) {
            if (saveError) throw saveError;
            record.id = 'ranking-entry';
            if (!savedEntries.includes(record)) savedEntries.push(record);
        },
        newFilesystem() {
            return {
                getReader(fileKey) {
                    assert.equal(fileKey, 'routes/synced-route/track.json');
                    return {
                        size() { return bytes.length; },
                        read(buffer) {
                            assert.equal(Object.prototype.toString.call(buffer), '[object Uint8Array]');
                            const count = Math.min(buffer.length, bytes.length - offset);
                            if (count <= 0 && throwOnEof) {
                                throw new Error('GoError: EOF');
                            }
                            for (let index = 0; index < count; index++) buffer[index] = bytes[offset + index];
                            offset += count;
                            return count;
                        },
                        close() {}
                    };
                },
                close() {}
            };
        }
    };
    const utils = {
        ...groupUtils,
        safeMembership(_groupId, userId) {
            return userId === 'user-1' ? [{ id: 'membership-1' }] : [];
        },
        findAllRecordsByFilter(collection, filter, sort, transactionApp = app, params = {}) {
            return groupUtils.findAllRecordsByFilter(collection, filter, sort, transactionApp, params);
        }
    };
    const routes = new Map();
    const context = vm.createContext({
        $app: app,
        $apis: { requireAuth() { return () => {}; } },
        $filepath: { join(...parts) { return parts.join('/'); } },
        __hooks: 'hooks',
        DynamicModel: class {
            constructor(shape) { Object.assign(this, shape); }
        },
        Record: class {
            constructor(collection) { this.collection = collection; this.values = {}; }
            set(name, value) { this.values[name] = value; }
            getString(name) { return String(this.values[name] ?? ''); }
            getFloat(name) { return Number(this.values[name]) || 0; }
        },
        console: { log(...args) { loggedErrors.push(args); } },
        require() { return utils; },
        routerAdd(_method, routePath, handler) {
            const isolatedHandler = vm.runInNewContext(`(${handler.toString()})`, {
                $app: app,
                $apis: { requireAuth() { return () => {}; } },
                $filepath: { join(...parts) { return parts.join('/'); } },
                __hooks: 'hooks',
                DynamicModel: class {
                    constructor(shape) { Object.assign(this, shape); }
                },
                Record: class {
                    constructor(collection) { this.collection = collection; this.values = {}; }
                    set(name, value) { this.values[name] = value; }
                    getString(name) { return String(this.values[name] ?? ''); }
                    getFloat(name) { return Number(this.values[name]) || 0; }
                },
                console: { log(...args) { loggedErrors.push(args); } },
                require() { return utils; }
            });
            routes.set(routePath, isolatedHandler);
        }
    });
    vm.runInContext(hookSource, context, { filename: 'groups.pb.js' });

    return {
        handler: routes.get('/api/mtb/groups/rankings/share'),
        queries,
        savedEntries,
        loggedErrors,
        get response() { return response; },
        async invoke(payload) {
            response = null;
            const originalLog = console.log;
            console.log = (...args) => loggedErrors.push(args);
            try {
                return await this.handler({
                    auth: { id: 'user-1' },
                    bindBody(body) { Object.assign(body, payload); },
                    json(status, body) {
                        response = { status, body };
                        return response;
                    }
                });
            } finally {
                console.log = originalLog;
            }
        }
    };
}

function rankingEntry(values) {
    return {
        id: 'existing-ranking-entry',
        values: { ...values },
        getString(name) { return String(this.values[name] ?? ''); },
        getFloat(name) { return Number(this.values[name]) || 0; },
        set(name, value) { this.values[name] = value; }
    };
}

test('group ranking share ignores client metrics and stores values recalculated from the owned route track', async () => {
    const context = rankingHookContext();

    const result = await context.invoke({
        clientId: 123,
        distanceKm: 999,
        movingTimeSec: 40000,
        maxSpeedKmh: 150,
        elevationGain: 10000
    });

    assert.equal(result.status, 200);
    const routeQuery = context.queries.find(query => query.collection === 'routes');
    assert.equal(routeQuery.params.owner, 'user-1');
    assert.equal(routeQuery.params.clientId, 123);
    const entry = context.savedEntries[0];
    assert.ok(entry.values.distanceKm > 0.22 && entry.values.distanceKm < 0.23);
    assert.equal(entry.values.movingTimeSec, 200);
    assert.ok(entry.values.maxSpeedKmh > 3.9 && entry.values.maxSpeedKmh < 4.1);
    assert.equal(entry.values.elevationGain, 10);
    assert.equal(entry.values.route, 'synced-route');
    assert.equal(entry.values.routeSyncedAt, '2026-11-16T12:00:00.000Z');
    assert.equal(entry.values.activityAt, '2026-11-15T08:30:00.000Z');
    assert.equal(entry.values.reviewStatus, 'approved');
    assert.equal(entry.values.reviewReason, '');
});

test('group ranking share retains suspicious but plausible activity for admin review', async () => {
    const start = Date.parse('2026-11-15T08:30:00.000Z');
    const context = rankingHookContext({
        trackPoints: [
            [0, 0, 100, start],
            [0, 0.02, 100, start + 100_000],
            [0, 0.021, 100, start + 200_000],
            [0, 0.022, 100, start + 300_000]
        ]
    });

    const result = await context.invoke({ clientId: 123 });

    assert.equal(result.status, 200);
    assert.equal(context.savedEntries[0].values.reviewStatus, 'pending');
    assert.match(context.savedEntries[0].values.reviewReason, /Velocidad punta/);
    assert.equal(result.body.reviewStatus, 'pending');
    assert.equal(result.body.newSpeedRecord, false);
});

test('group ranking resubmission preserves moderation when the evaluated activity is unchanged', async () => {
    const start = Date.parse('2026-11-15T08:30:00.000Z');
    const trackPoints = [
        [0, 0, 100, start],
        [0, 0.02, 100, start + 100_000],
        [0, 0.021, 100, start + 200_000],
        [0, 0.022, 100, start + 300_000]
    ];
    const metrics = groupUtils.calculateGroupActivityMetrics(trackPoints);
    const entry = rankingEntry({
        group: 'group-1',
        owner: 'user-1',
        clientId: 123,
        route: 'synced-route',
        routeSyncedAt: '2026-11-16T12:00:00.000Z',
        activityAt: new Date(start).toISOString(),
        distanceKm: metrics.distanceKm,
        movingTimeSec: metrics.movingTimeSec,
        maxSpeedKmh: metrics.maxSpeedKmh,
        elevationGain: metrics.elevationGain,
        reviewStatus: 'rejected',
        reviewReason: metrics.reviewReasons.join('; ').slice(0, 500),
        reviewedAt: '2026-11-18T10:00:00.000Z',
        reviewedBy: 'admin-1'
    });
    const context = rankingHookContext({ trackPoints, existingEntry: entry });

    const result = await context.invoke({ clientId: 123 });

    assert.equal(result.status, 200);
    assert.equal(entry.values.reviewStatus, 'rejected');
    assert.equal(entry.values.reviewedAt, '2026-11-18T10:00:00.000Z');
    assert.equal(entry.values.reviewedBy, 'admin-1');
});

test('group ranking resubmission clears moderation when evaluated metrics change', async () => {
    const start = Date.parse('2026-11-15T08:30:00.000Z');
    const previousMetrics = groupUtils.calculateGroupActivityMetrics([
        [0, 0, 100, start],
        [0, 0.02, 100, start + 100_000],
        [0, 0.021, 100, start + 200_000],
        [0, 0.022, 100, start + 300_000]
    ]);
    const entry = rankingEntry({
        group: 'group-1',
        owner: 'user-1',
        clientId: 123,
        route: 'synced-route',
        routeSyncedAt: '2026-11-16T12:00:00.000Z',
        activityAt: new Date(start).toISOString(),
        distanceKm: previousMetrics.distanceKm,
        movingTimeSec: previousMetrics.movingTimeSec,
        maxSpeedKmh: previousMetrics.maxSpeedKmh,
        elevationGain: previousMetrics.elevationGain,
        reviewStatus: 'rejected',
        reviewReason: previousMetrics.reviewReasons.join('; ').slice(0, 500),
        reviewedAt: '2026-11-18T10:00:00.000Z',
        reviewedBy: 'admin-1'
    });
    const context = rankingHookContext({ existingEntry: entry });

    const result = await context.invoke({ clientId: 123 });

    assert.equal(result.status, 200);
    assert.equal(entry.values.reviewStatus, 'approved');
    assert.equal(entry.values.reviewedAt, '');
    assert.equal(entry.values.reviewedBy, '');
});

test('group ranking share refuses client ids without an owned synchronized route', async () => {
    const context = rankingHookContext({ route: false });

    const result = await context.invoke({ clientId: 456 });

    assert.equal(result.status, 404);
    assert.match(result.body.message, /Sincroniza primero/);
    assert.equal(context.savedEntries.length, 0);
    assert.equal(context.loggedErrors.length, 1);
    assert.equal(context.loggedErrors[0][0], '[groups/rankings/share] Request rejected:');
    assert.equal(context.loggedErrors[0][1], 404);
});

test('group ranking share logs invalid client ids without changing the response', async () => {
    const context = rankingHookContext();

    const result = await context.invoke({ clientId: 0 });

    assert.equal(result.status, 400);
    assert.match(result.body.message, /marcas de la actividad no son válidas/);
    assert.equal(context.loggedErrors.length, 1);
    assert.equal(context.loggedErrors[0][0], '[groups/rankings/share] Request rejected:');
    assert.equal(context.loggedErrors[0][1], 400);
    assert.match(String(context.loggedErrors[0][2]), /marcas de la actividad no son válidas/);
});

test('group ranking share derives the activity date from the synchronized track', async () => {
    const context = rankingHookContext();

    const result = await context.invoke({ clientId: 456 });

    assert.equal(result.status, 200);
    assert.equal(context.savedEntries[0].values.activityAt, '2026-11-15T08:30:00.000Z');
});

test('group ranking share rejects tracks without a valid activity timestamp', async () => {
    const context = rankingHookContext({
        trackPoints: [
            [0, 0, 100, null],
            [0, 0.001, 110, 'invalid'],
            [0, 0.002, 120, 0]
        ]
    });

    const result = await context.invoke({ clientId: 456 });

    assert.equal(result.status, 400);
    assert.match(result.body.message, /fecha de actividad válida/);
    assert.equal(context.savedEntries.length, 0);
    assert.equal(context.loggedErrors.length, 1);
    assert.equal(context.loggedErrors[0][0], '[groups/rankings/share] Request rejected:');
    assert.equal(context.loggedErrors[0][1], 400);
    assert.match(String(context.loggedErrors[0][2]), /fecha de actividad válida/);
});

test('group ranking share logs unexpected server errors without exposing them to the client', async () => {
    const context = rankingHookContext({ saveError: new Error('database unavailable') });

    const result = await context.invoke({ clientId: 456 });

    assert.equal(result.status, 500);
    assert.equal(result.body.message, 'No se pudieron compartir las marcas de la actividad.');
    assert.equal(context.loggedErrors.length, 1);
    assert.equal(context.loggedErrors[0][0], '[groups/rankings/share] Unexpected failure:');
    assert.match(String(context.loggedErrors[0][1]), /database unavailable/);
});

test('group ranking share handles GoError: EOF when reading track file from PocketBase filesystem', async () => {
    const context = rankingHookContext({ throwOnEof: true });

    const result = await context.invoke({ clientId: 123 });

    assert.equal(result.status, 200);
    assert.equal(context.savedEntries.length, 1);
    assert.equal(context.loggedErrors.length, 0);
});
