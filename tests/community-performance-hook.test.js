'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const clientMatcher = require('../app/community-performance.js');
const serverUtils = require('../pb_hooks/community_performance_utils.js');
const groupUtils = require('../pb_hooks/groups_utils.js');

const communityLines = [[[0, 0], [0, 0.003]]];
const activityPoints = Array.from({ length: 8 }, (_, index) => [
    0,
    0.003 * index / 7,
    0,
    1700000000000 + index * 5000
]);

function createRecord(id, values) {
    return {
        id,
        values: { ...values },
        get(name) { return this.values[name]; },
        getString(name) { return String(this.values[name] || ''); },
        getBool(name) { return Boolean(this.values[name]); },
        set(name, value) { this.values[name] = value; }
    };
}

function loadHandlers({
    existingEffort = null,
    privateRouteFound = true,
    groupMembership = false,
    recordDuelAttempt
} = {}) {
    const sources = {};
    let apiHandler;
    let savedRecord = null;
    const privateRoute = createRecord('privateRoute123', { kind: 'recorded', track: 'track.json' });
    const user = createRecord('user123', {
        nickname: 'Rider',
        verified: true,
        groupCode: groupMembership ? 'group123' : ''
    });
    const communityRoute = createRecord('communityRoute123', {
        published: true,
        trackJson: JSON.stringify(communityLines)
    });
    const segment = createRecord('segment123', {
        route: communityRoute.id,
        trackJson: JSON.stringify(communityLines)
    });
    const collections = new Map();
    const duelCalls = [];
    const loggedErrors = [];
    const saveDuelAttempt = (_app, details) => {
        duelCalls.push(details);
        if (recordDuelAttempt) return recordDuelAttempt(details);
        return 0;
    };

    class FakeRecord {
        constructor(collection) {
            this.collection = collection;
            this.id = 'newEffort123';
            this.values = {};
        }
        get(name) { return this.values[name]; }
        getString(name) { return String(this.values[name] || ''); }
        getBool(name) { return Boolean(this.values[name]); }
        set(name, value) { this.values[name] = value; }
    }

    const txApp = {
        findRecordById(collection, id) {
            if (collection === 'users') return user;
            if (collection === 'community_segments' && id === segment.id) return segment;
            if (collection === 'community_routes' && id === communityRoute.id) return communityRoute;
            throw new Error(`Unexpected record lookup: ${collection}/${id}`);
        },
        findRecordsByFilter(collection) {
            if (collection === 'routes') return privateRouteFound ? [privateRoute] : [];
            if (collection === 'community_segment_efforts') return existingEffort ? [existingEffort] : [];
            throw new Error(`Unexpected collection query: ${collection}`);
        },
        findCollectionByNameOrId(name) {
            if (!collections.has(name)) collections.set(name, { name });
            return collections.get(name);
        },
        save(record) { savedRecord = record; }
    };
    const app = {
        runInTransaction(callback) { callback(txApp); }
    };
    const fakeUtils = {
        clientError: serverUtils.clientError,
        matchActivity: serverUtils.matchActivity,
        readSynchronizedRouteTrack() { return { points: activityPoints }; },
        firstTrackTimestampMs: groupUtils.firstTrackTimestampMs,
        recordGroupDuelAttempt: saveDuelAttempt
    };
    const hookContext = vm.createContext({
        BadRequestError: class BadRequestError extends Error {},
        DynamicModel: class DynamicModel {
            constructor(values) { Object.assign(this, values); }
        },
        Record: FakeRecord,
        console: { error(...args) { loggedErrors.push(args); } },
        __hooks: 'pb_hooks',
        $app: app,
        $apis: { requireAuth() { return null; } },
        require(name) {
            if (name.endsWith('groups_utils.js')) {
                return {
                    requireSafeValue(value) {
                        const id = String(value || '');
                        if (!/^[A-Za-z0-9_-]+$/.test(id)) throw serverUtils.clientError('ID inválido.');
                        return id;
                    },
                    requireVerifiedCommunityUser(record) {
                        if (!record.getBool('verified')) throw serverUtils.clientError('Cuenta sin verificar.', 403);
                    },
                    safeMembership() { return groupMembership ? [{}] : []; },
                    firstTrackTimestampMs: groupUtils.firstTrackTimestampMs,
                    recordGroupDuelAttempt: saveDuelAttempt
                };
            }
            if (name.endsWith('community_performance_utils.js')) return fakeUtils;
            throw new Error(`Unexpected module: ${name}`);
        },
        onRecordCreateRequest(handler, ...names) {
            for (const name of names) sources[`create:${name}`] = handler.toString();
        },
        onRecordUpdateRequest(handler, ...names) {
            for (const name of names) sources[`update:${name}`] = handler.toString();
        },
        routerAdd(method, route, handler) {
            if (method === 'POST' && route === '/api/mtb/community/efforts') apiHandler = handler;
        }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'pb_hooks', 'community_performance.pb.js'), 'utf8'),
        hookContext
    );

    return {
        apiHandler(body) {
            const event = {
                auth: { id: user.id },
                bindBody(target) { Object.assign(target, body); },
                json(status, data) { return { status, data }; }
            };
            return apiHandler(event);
        },
        directCreate: vm.runInContext(`(${sources['create:community_segment_efforts']})`, vm.createContext({
            BadRequestError: class BadRequestError extends Error {}
        })),
        duelCalls,
        loggedErrors,
        get savedRecord() { return savedRecord; }
    };
}

test('server and client use the same matching algorithm for community efforts', () => {
    const activity = { points: activityPoints };
    assert.deepEqual(
        serverUtils.matchActivity(activity, communityLines),
        clientMatcher.matchActivity(activity, communityLines)
    );
});

test('matching a client-controlled track never creates a verified effort', () => {
    const legacy = createRecord('legacyEffort', {
        owner: 'user123',
        segment: 'segment123',
        elapsedSeconds: 60,
        verified: false
    });
    const handlers = loadHandlers({ existingEffort: legacy });
    const response = handlers.apiHandler({ kind: 'segment', targetId: 'segment123', clientId: 42 });

    assert.equal(response.status, 200);
    assert.equal(response.data.elapsedSeconds, 35);
    assert.equal(response.data.verified, false);
    assert.equal(handlers.savedRecord.values.sourceRoute, 'privateRoute123');
    assert.equal(handlers.savedRecord.values.elapsedSeconds, 35);
    assert.equal(handlers.savedRecord.values.verified, false);
});

test('effort endpoint downgrades legacy verified records even when the new time is slower', () => {
    const legacy = createRecord('legacyEffort', {
        owner: 'user123',
        segment: 'segment123',
        elapsedSeconds: 30,
        verified: true
    });
    const handlers = loadHandlers({ existingEffort: legacy });
    const response = handlers.apiHandler({ kind: 'segment', targetId: 'segment123', clientId: 42 });

    assert.equal(response.status, 200);
    assert.equal(response.data.elapsedSeconds, 30);
    assert.equal(response.data.verified, false);
    assert.equal(handlers.savedRecord.values.verified, false);
});

test('slower valid segment effort is saved for an active duel without replacing the personal best', () => {
    const existing = createRecord('existingEffort', {
        owner: 'user123',
        segment: 'segment123',
        elapsedSeconds: 30,
        verified: true
    });
    const handlers = loadHandlers({ existingEffort: existing, groupMembership: true });

    const response = handlers.apiHandler({ kind: 'segment', targetId: 'segment123', clientId: 42 });

    assert.equal(response.status, 200);
    assert.equal(response.data.elapsedSeconds, 30);
    assert.equal(handlers.savedRecord.values.elapsedSeconds, 30);
    assert.equal(handlers.duelCalls.length, 1);
    assert.equal(handlers.duelCalls[0].elapsedSeconds, 35, JSON.stringify(handlers.duelCalls));
});

test('duel attempt persistence errors do not roll back a valid segment effort', () => {
    const handlers = loadHandlers({
        groupMembership: true,
        recordDuelAttempt() { throw new Error('duel collection unavailable'); }
    });

    const response = handlers.apiHandler({ kind: 'segment', targetId: 'segment123', clientId: 42 });

    assert.equal(response.status, 200);
    assert.equal(response.data.elapsedSeconds, 35);
    assert.equal(handlers.savedRecord.values.elapsedSeconds, 35);
    assert.equal(handlers.loggedErrors.length, 1);
    assert.match(String(handlers.loggedErrors[0][1]), /duel collection unavailable/);
});

test('effort endpoint rejects a route that is not synchronized to the authenticated owner', () => {
    const handlers = loadHandlers({ privateRouteFound: false });
    const response = handlers.apiHandler({ kind: 'segment', targetId: 'segment123', clientId: 42 });
    assert.equal(response.status, 404);
    assert.match(response.data.message, /ruta grabada y sincronizada/);
    assert.equal(handlers.savedRecord, null);
});

test('direct client effort writes are rejected', () => {
    const handler = loadHandlers().directCreate;
    assert.throws(() => handler({ hasSuperuserAuth: () => false }), /deben registrarse desde una ruta sincronizada/);
});

test('segment effort migration installs a database guard against concurrent regressions', () => {
    const migrationPath = path.join(__dirname, '..', 'pb_migrations', '1794836006_prevent_segment_effort_regression.js');
    let up;
    vm.runInContext(fs.readFileSync(migrationPath, 'utf8'), vm.createContext({
        migrate(callback) { up = callback; }
    }));
    let sql = '';
    up({
        db: () => ({
            newQuery(query) {
                sql = query;
                return { execute() {} };
            }
        })
    });

    test('community effort migration reclassifies all client-matched times as unverified', () => {
        let up;
        let down;
        vm.runInContext(
            fs.readFileSync(path.join(__dirname, '..', 'pb_migrations', '1794837007_unverify_client_matched_efforts.js'), 'utf8'),
            vm.createContext({
                migrate(upCallback, downCallback) {
                    up = upCallback;
                    down = downCallback;
                }
            })
        );
        const queries = [];
        const app = {
            db: () => ({
                newQuery(query) {
                    return { execute() { queries.push(query); } };
                }
            })
        };

        up(app);

        assert.equal(queries.length, 2);
        assert.match(queries[0], /UPDATE community_route_efforts SET verified = 0 WHERE verified = 1/);
        assert.match(queries[1], /UPDATE community_segment_efforts SET verified = 0 WHERE verified = 1/);
        assert.equal(typeof down, 'function');
    });
    assert.match(sql, /BEFORE UPDATE OF elapsedSeconds ON community_segment_efforts/);
    assert.match(sql, /WHEN NEW\.elapsedSeconds > OLD\.elapsedSeconds/);
    assert.match(sql, /RAISE\(ABORT/);
});
