'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const groupsUtils = require('../pb_hooks/groups_utils.js');
const { validateJpegWithoutMetadata } = require('../pb_hooks/jpeg_metadata_utils.js');

class MockRecord {
    constructor(collection, id = '', values = {}) {
        this.collection = collection;
        this.id = id;
        this.values = { ...values };
    }

    set(field, value) { this.values[field] = value; }
    getString(field) { return String(this.values[field] ?? ''); }
    getFloat(field) { return Number(this.values[field]) || 0; }
    getBool(field) { return this.values[field] === true; }
}

function groupHookEnvironment({ failUserSave = false, enforceQuota = () => {}, verified = true, inviteCode = "" } = {}) {
    let nextId = 1;
    let state = new Map([
        ['users', new Map([['user-1', new MockRecord({ name: 'users' }, 'user-1', { nickname: 'Rider', groupCode: '', verified })]])],
        ['mtb_groups', new Map(inviteCode ? [['group-1', new MockRecord({ name: 'mtb_groups' }, 'group-1', {
            inviteCode, name: 'Weekend riders', owner: 'owner-1', icon: ''
        })]] : [])],
        ['mtb_group_members', new Map()],
        ['mtb_community_write_quota_events', new Map()]
    ]);

    function snapshot() {
        return new Map(Array.from(state, ([name, records]) => [
            name,
            new Map(Array.from(records, ([id, record]) => [id, new MockRecord(record.collection, id, record.values)]))
        ]));
    }

    function createApp(getState = () => state) {
        return {
            findCollectionByNameOrId(name) { return { name }; },
            findRecordById(collection, id) {
                const record = getState().get(collection)?.get(id);
                if (!record) throw new Error(`Missing ${collection} record ${id}`);
                return record;
            },
            findRecordsByFilter(collection, _filter, _sort, limit, offset, params = {}) {
                let records = Array.from(getState().get(collection)?.values() || []);
                if (params.group) records = records.filter(record => record.getString('group') === params.group);
                if (params.user) records = records.filter(record => record.getString('user') === params.user);
                if (params.code) records = records.filter(record => record.getString('inviteCode') === params.code);
                return records.slice(offset, offset + limit);
            },
            db() {
                return {
                    newQuery(query) {
                        let bindings = {};
                        const normalizedQuery = query.replace(/\s+/g, ' ').trim();
                        return {
                            bind(values) {
                                bindings = values;
                                return this;
                            },
                            one(result) {
                                assert.match(normalizedQuery, /^SELECT COUNT\(\*\) AS total FROM mtb_community_write_quota_events/);
                                const cutoff = Math.floor(Date.now() / 1000) - bindings.windowSeconds;
                                result.total = Array.from(getState().get('mtb_community_write_quota_events').values())
                                    .filter(record => record.getString('owner') === bindings.owner
                                        && record.getString('quota') === bindings.quota
                                        && Number(record.values.created_at) >= cutoff)
                                    .length;
                            },
                            execute() {
                                const events = getState().get('mtb_community_write_quota_events');
                                if (normalizedQuery.startsWith('INSERT INTO mtb_community_write_quota_events')) {
                                    const id = `join-attempt-${events.size + 1}`;
                                    events.set(id, new MockRecord({ name: 'mtb_community_write_quota_events' }, id, {
                                        owner: bindings.owner,
                                        quota: bindings.quota,
                                        created_at: Math.floor(Date.now() / 1000)
                                    }));
                                    return;
                                }
                                assert.match(normalizedQuery, /^DELETE FROM mtb_community_write_quota_events/);
                                for (const [id, record] of events) {
                                    if (record.getString('owner') === bindings.owner
                                        && record.getString('quota') === bindings.quota) {
                                        events.delete(id);
                                    }
                                }
                            }
                        };
                    }
                };
            },
            save(record) {
                if (failUserSave && record.collection.name === 'users') throw new Error('injected save failure');
                if (!record.id) record.id = `record-${nextId++}`;
                getState().get(record.collection.name).set(record.id, record);
            },
            delete(record) { getState().get(record.collection.name).delete(record.id); }
        };
    }

    const app = createApp();
    app.runInTransaction = callback => {
        const before = snapshot();
        const transactionState = snapshot();
        const previousNextId = nextId;
        try {
            const result = callback(createApp(() => transactionState));
            state = transactionState;
            return result;
        } catch (error) {
            state = before;
            nextId = previousNextId;
            throw error;
        }
    };

    const routes = new Map();
    const context = vm.createContext({
        $app: app,
        $apis: { requireAuth() { return () => {}; } },
        $security: { randomString() { return 'ABCDEF123456'; } },
        __hooks: 'hooks',
        routerAdd(_method, route, handler) {
            const isolatedHandler = vm.runInNewContext(`(${handler.toString()})`, {
                $app: app,
                $apis: { requireAuth() { return () => {}; } },
                $security: { randomString() { return 'ABCDEF123456'; } },
                __hooks: 'hooks',
                require(name) {
                    if (name === 'hooks/community_quota_utils.js') {
                        return { enforceCommunityWriteQuota: enforceQuota };
                    }
                    if (name === 'hooks/jpeg_metadata_utils.js') {
                        return { validateJpegWithoutMetadata };
                    }
                    return groupsUtils;
                },
                DynamicModel: class {
                    constructor(defaults) { Object.assign(this, defaults); }
                },
                Record: MockRecord
            });
            routes.set(route, isolatedHandler);
        },
        require(name) {
            if (name === 'hooks/community_quota_utils.js') {
                return { enforceCommunityWriteQuota: enforceQuota };
            }
            if (name === 'hooks/jpeg_metadata_utils.js') {
                return { validateJpegWithoutMetadata };
            }
            return groupsUtils;
        },
        DynamicModel: class {
            constructor(defaults) { Object.assign(this, defaults); }
        },
        Record: MockRecord
    });
    const file = path.join(__dirname, '..', 'pb_hooks', 'groups.pb.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });

    return {
        app,
        routes,
        getRecords(collection) { return Array.from(state.get(collection).values()); }
    };
}

function createGroupRequest(iconFiles = []) {
    return {
        auth: { id: 'user-1' },
        bindBody(model) { model.name = 'Weekend riders'; },
        findUploadedFiles(name) {
            assert.equal(name, 'icon');
            return iconFiles;
        },
        json(status, body) { return { status, body }; }
    };
}

function joinGroupRequest(code) {
    return {
        auth: { id: 'user-1' },
        bindBody(model) { model.code = code; },
        json(status, body) { return { status, body }; }
    };
}

function jpegFile(bytes) {
    let offset = 0;
    return {
        size: bytes.length,
        reader: {
            open() {
                return {
                    read(buffer) {
                        const count = Math.min(buffer.length, bytes.length - offset);
                        for (let index = 0; index < count; index++) buffer[index] = bytes[offset++];
                        return count;
                    },
                    close() {}
                };
            }
        }
    };
}

function jpegWithMetadata(marker) {
    return jpegFile([
        0xff, 0xd8,
        0xff, marker, 0x00, 0x04, 0x01, 0x02,
        0xff, 0xda, 0x00, 0x02, 0x11, 0xff, 0xd9
    ]);
}

function cleanJpeg() {
    return jpegFile([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xda, 0x00, 0x02, 0x11, 0xff, 0xd9]);
}

test('group creation rolls back group and membership if updating the user fails', () => {
    const { routes, getRecords } = groupHookEnvironment({ failUserSave: true });

    const response = routes.get('/api/mtb/groups/create')(createGroupRequest());

    assert.equal(response.status, 500);
    assert.equal(response.body.message, 'No se pudo crear el grupo.');
    assert.deepEqual(getRecords('mtb_groups'), []);
    assert.deepEqual(getRecords('mtb_group_members'), []);
    assert.equal(getRecords('users')[0].getString('groupCode'), '');
});

test('malformed group request bodies return a safe client error', () => {
    const { routes, getRecords } = groupHookEnvironment();
    const request = createGroupRequest();
    request.bindBody = () => { throw new Error('invalid JSON'); };

    const response = routes.get('/api/mtb/groups/create')(request);

    assert.equal(response.status, 400);
    assert.equal(response.body.message, 'El cuerpo de la solicitud no es válido.');
    assert.deepEqual(getRecords('mtb_groups'), []);
});

test('group creation and icon updates reject JPEG metadata markers', () => {
    for (const marker of [0xe1, 0xed, 0xfe]) {
        const creation = groupHookEnvironment();
        const createResponse = creation.routes.get('/api/mtb/groups/create')(
            createGroupRequest([jpegWithMetadata(marker)])
        );
        assert.equal(createResponse.status, 400);
        assert.match(createResponse.body.message, /contiene metadatos/);
        assert.deepEqual(creation.getRecords('mtb_groups'), []);

        const update = groupHookEnvironment();
        const initialIcon = cleanJpeg();
        assert.equal(update.routes.get('/api/mtb/groups/create')(
            createGroupRequest([initialIcon])
        ).status, 200);
        const updateRequest = {
            auth: { id: 'user-1' },
            findUploadedFiles(name) {
                assert.equal(name, 'icon');
                return [jpegWithMetadata(marker)];
            },
            json(status, body) { return { status, body }; }
        };
        const updateResponse = update.routes.get('/api/mtb/groups/icon')(updateRequest);
        assert.equal(updateResponse.status, 400);
        assert.match(updateResponse.body.message, /contiene metadatos/);
        assert.deepEqual(update.getRecords('mtb_groups')[0].values.icon, [initialIcon]);
    }
});

test('group creation and icon updates accept clean JPEG images', () => {
    const environment = groupHookEnvironment();
    const initialIcon = cleanJpeg();
    assert.equal(environment.routes.get('/api/mtb/groups/create')(
        createGroupRequest([initialIcon])
    ).status, 200);

    const replacementIcon = cleanJpeg();
    const updateResponse = environment.routes.get('/api/mtb/groups/icon')({
        auth: { id: 'user-1' },
        findUploadedFiles(name) {
            assert.equal(name, 'icon');
            return [replacementIcon];
        },
        json(status, body) { return { status, body }; }
    });

    assert.equal(updateResponse.status, 200);
    assert.deepEqual(environment.getRecords('mtb_groups')[0].values.icon, [replacementIcon]);
});

test('group creation commits the group, membership, and active group together', () => {
    const { routes, getRecords } = groupHookEnvironment();

    const response = routes.get('/api/mtb/groups/create')(createGroupRequest());

    assert.equal(response.status, 200);
    assert.equal(getRecords('mtb_groups').length, 1);
    assert.equal(getRecords('mtb_group_members').length, 1);
    assert.equal(getRecords('users')[0].getString('groupCode'), getRecords('mtb_groups')[0].id);
});

test('group creation rejects an exhausted quota without persisting partial records', () => {
    const { routes, getRecords } = groupHookEnvironment({
        enforceQuota() {
            const error = new Error('group quota reached');
            error.clientMessage = error.message;
            throw error;
        }
    });

    const response = routes.get('/api/mtb/groups/create')(createGroupRequest());

    assert.equal(response.status, 400);
    assert.match(response.body.message, /group quota reached/);
    assert.deepEqual(getRecords('mtb_groups'), []);
    assert.deepEqual(getRecords('mtb_group_members'), []);
    assert.equal(getRecords('users')[0].getString('groupCode'), '');
});

test('group creation returns a safe message for internal errors', () => {
    const { routes } = groupHookEnvironment({ failUserSave: true });

    const response = routes.get('/api/mtb/groups/create')(createGroupRequest());

    assert.equal(response.status, 500);
    assert.equal(response.body.message, 'No se pudo crear el grupo.');
    assert.doesNotMatch(response.body.message, /injected save failure/);
});

test('group creation rejects unverified accounts without persisting records', () => {
    const { routes, getRecords } = groupHookEnvironment({ verified: false });

    const response = routes.get('/api/mtb/groups/create')(createGroupRequest());

    assert.equal(response.status, 403);
    assert.match(response.body.message, /Verifica tu correo electrónico/);
    assert.deepEqual(getRecords('mtb_groups'), []);
    assert.deepEqual(getRecords('mtb_group_members'), []);
    assert.equal(getRecords('users')[0].getString('groupCode'), '');
});

test('group join records failed invite attempts and throttles after five per user', () => {
    const { routes, getRecords } = groupHookEnvironment();
    const join = routes.get('/api/mtb/groups/join');

    for (let attempt = 0; attempt < 5; attempt++) {
        const response = join(joinGroupRequest('ABCDEF123456'));
        assert.equal(response.status, 400);
        assert.match(response.body.message, /No se pudo encontrar el grupo/);
    }

    const throttled = join(joinGroupRequest('ABCDEF123456'));
    assert.equal(throttled.status, 429);
    assert.match(throttled.body.message, /límite de intentos/);
    assert.equal(getRecords('mtb_community_write_quota_events').length, 5);
    assert.equal(getRecords('mtb_group_members').length, 0);
});

test('group join clears failed invite attempts after a successful join', () => {
    const { routes, getRecords } = groupHookEnvironment({ inviteCode: 'ABCDEF123456' });
    const join = routes.get('/api/mtb/groups/join');

    assert.equal(join(joinGroupRequest('ZZZZZZZZZZZZ')).status, 400);
    const response = join(joinGroupRequest('ABCDEF123456'));

    assert.equal(response.status, 200);
    assert.equal(response.body.group.id, 'group-1');
    assert.equal(getRecords('mtb_group_members').length, 1);
    assert.equal(getRecords('mtb_community_write_quota_events').length, 0);
});

test('group join does not count malformed invite codes', () => {
    const { routes, getRecords } = groupHookEnvironment();

    const response = routes.get('/api/mtb/groups/join')(joinGroupRequest('not-a-valid-code'));

    assert.equal(response.status, 400);
    assert.equal(getRecords('mtb_community_write_quota_events').length, 0);
});

test('challenge count and insert both run inside the same transaction', () => {
    const transactions = [];
    let inTransaction = false;
    const txApp = {
        findCollectionByNameOrId(name) { return { name }; },
        save(record) {
            assert.equal(inTransaction, true);
            record.id = 'challenge-1';
        }
    };
    const app = {
        runInTransaction(callback) {
            inTransaction = true;
            transactions.push('started');
            try { return callback(txApp); }
            finally { inTransaction = false; }
        }
    };
    const utils = {
        CHALLENGE_MAX_ACTIVE: 20,
        loadActiveGroupContext(_id, transactionApp) {
            assert.equal(transactionApp, txApp);
            return { groupId: 'group-1', user: { id: 'user-1', verified: true } };
        },
        requireVerifiedCommunityUser(user) {
            if (!user.verified) {
                const error = new Error('Verification required');
                error.status = 403;
                throw error;
            }
        },
        validateChallengeInput() {
            return { name: 'Distance', metric: 'distance', target: 100, startsAtMs: 1, endsAtMs: 2 };
        },
        findAllRecordsByFilter(_collection, _filter, _sort, transactionApp) {
            assert.equal(transactionApp, txApp);
            assert.equal(inTransaction, true);
            return [];
        },
        challengeFromRecord(record) { return record; },
        challengeStatus() { return 'active'; }
    };
    const routes = new Map();
    const context = vm.createContext({
        $app: app,
        $apis: { requireAuth() { return () => {}; } },
        __hooks: 'hooks',
        routerAdd(_method, route, handler) { routes.set(route, handler); },
        require() { return utils; },
        DynamicModel: class {
            constructor(defaults) { Object.assign(this, defaults); }
        },
        Record: MockRecord,
        Date
    });
    const file = path.join(__dirname, '..', 'pb_hooks', 'group_league.pb.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });

    const response = routes.get('/api/mtb/groups/challenges')({
        auth: { id: 'user-1' },
        bindBody() {},
        json(status, body) { return { status, body }; }
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.id, 'challenge-1');
    assert.deepEqual(transactions, ['started']);
});

test('group challenge creation rejects an unverified account before writing', () => {
    let saves = 0;
    const user = {
        id: 'user-1',
        getBool() { return false; }
    };
    const app = {
        runInTransaction(callback) { return callback(this); },
        save() { saves++; }
    };
    const utils = {
        requireVerifiedCommunityUser: groupsUtils.requireVerifiedCommunityUser,
        loadActiveGroupContext() { return { user, groupId: 'group-1' }; },
        validateChallengeInput() {
            return { name: 'Distance', metric: 'distance', target: 100, startsAtMs: 1, endsAtMs: 2 };
        }
    };
    const routes = new Map();
    const context = vm.createContext({
        $app: app,
        $apis: { requireAuth() { return () => {}; } },
        __hooks: 'hooks',
        routerAdd(method, route, handler) { routes.set(`${method} ${route}`, handler); },
        require() { return utils; },
        DynamicModel: class {
            constructor(defaults) { Object.assign(this, defaults); }
        },
        Date
    });
    const file = path.join(__dirname, '..', 'pb_hooks', 'group_league.pb.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });

    const response = routes.get('POST /api/mtb/groups/challenges')({
        auth: { id: 'user-1' },
        bindBody() {},
        json(status, body) { return { status, body }; }
    });

    assert.equal(response.status, 403);
    assert.match(response.body.message, /Verifica tu correo electrónico/);
    assert.equal(saves, 0);
});
