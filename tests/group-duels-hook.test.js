'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function storedRecord(collection, id, values) {
    return {
        collection,
        id,
        values: { ...values },
        getString(field) { return String(this.values[field] ?? ''); },
        getFloat(field) { return Number(this.values[field]) || 0; },
        set(field, value) { this.values[field] = value; }
    };
}

function loadDuelsHook({ duels = [], attempts = [] } = {}) {
    let activeUserId = 'user-1';
    const records = {
        mtb_group_duels: duels,
        mtb_group_duel_attempts: attempts
    };
    const segment = {
        id: 'segment-1',
        getString(field) { return field === 'route' ? 'route-1' : 'Subida'; }
    };
    const route = {
        getBool(field) { return field === 'published'; }
    };
    let nextId = 1;
    class FakeRecord {
        constructor(collection) { this.collection = collection; this.values = {}; }
        set(field, value) { this.values[field] = value; }
        getString(field) { return String(this.values[field] || ''); }
        getFloat(field) { return Number(this.values[field]) || 0; }
    }
    const record = (collection, id) => {
        const found = (records[collection] || []).find(item => item.id === id);
        if (!found) throw new Error(`Missing record: ${collection}/${id}`);
        return found;
    };
    const app = {
        findRecordById(collection, id) {
            if (collection === 'community_segments' && id === segment.id) return segment;
            if (collection === 'community_routes' && id === 'route-1') return route;
            if (collection === 'mtb_group_duels') return record(collection, id);
            throw new Error(`Unexpected record lookup: ${collection}/${id}`);
        },
        findCollectionByNameOrId(name) { return name; },
        findRecordsByFilter(collection, filter, sort, limit, offset, params = {}) {
            if (collection === 'community_segments') return [segment];
            if (collection === 'mtb_group_duels') {
                const statuses = Array.from(filter.matchAll(/status = "(pending|active|completed|declined)"/g), match => match[1]);
                return (records[collection] || []).filter(item =>
                    item.values.group === params.group
                    && (!statuses.length || statuses.includes(item.values.status))
                ).slice(offset, offset + limit);
            }
            if (collection === 'mtb_group_duel_attempts') {
                const matching = (records[collection] || []).filter(item =>
                    item.values.duel === params.duel
                    && (!params.owner || item.values.owner === params.owner)
                );
                if (sort === 'elapsedSeconds') {
                    matching.sort((first, second) =>
                        first.values.elapsedSeconds - second.values.elapsedSeconds
                    );
                }
                return matching.slice(offset, offset + limit);
            }
            if (collection === 'users') return [];
            throw new Error(`Unexpected collection query: ${collection}`);
        },
        save(item) {
            if (!item.id) item.id = `duel-${nextId++}`;
            if (!records[item.collection].includes(item)) records[item.collection].push(item);
        }
    };
    const utils = {
        requireSafeValue(value) {
            const id = String(value || '');
            if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('ID inválido');
            return id;
        },
        requireVerifiedCommunityUser() {},
        safeMembership(groupId, userId) {
            return groupId === 'group-1' && ['user-1', 'user-2'].includes(userId) ? [{}] : [];
        },
        findAllRecordsByFilter(collection, filter, sort, transactionApp, params) {
            return transactionApp.findRecordsByFilter(collection, filter, sort, 100, 0, params);
        },
        findRecordsByIds(_app, collection, ids) {
            return collection === 'community_segments' && ids.includes(segment.id) ? [segment] : [];
        },
        loadActiveGroupContext(userId) {
            return {
                user: {
                    id: userId,
                    getString(field) { return field === 'groupCode' ? 'group-1' : ''; }
                },
                groupId: 'group-1',
                group: { getString: () => 'Riders' },
                members: [
                    { userId: 'user-1', nickname: 'One' },
                    { userId: 'user-2', nickname: 'Two' }
                ]
            };
        }
    };
    const handlers = new Map();
    const context = vm.createContext({
        $app: app,
        $apis: { requireAuth() { return () => {}; } },
        __hooks: 'hooks',
        DynamicModel: class { constructor(shape) { Object.assign(this, shape); } },
        Record: FakeRecord,
        require() { return utils; },
        routerAdd(method, route, handler) { handlers.set(`${method} ${route}`, handler); }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'pb_hooks', 'group_duels.pb.js'), 'utf8'),
        context
    );
    return {
        records,
        handlers,
        setUser(userId) { activeUserId = userId; },
        call(method, route, body = {}) {
            const handler = handlers.get(`${method} ${route}`);
            return handler({
                auth: { id: activeUserId },
                bindBody(target) { Object.assign(target, body); },
                json(status, data) { return { status, data }; }
            });
        }
    };
}

test('duel listing keeps open duels visible beyond the finished-history limit', () => {
    const finished = Array.from({ length: 105 }, (_, index) => storedRecord(
        'mtb_group_duels',
        `finished-${index}`,
        {
            group: 'group-1',
            segment: 'segment-1',
            challenger: 'user-1',
            opponent: 'user-2',
            status: 'declined'
        }
    ));
    const oldPending = storedRecord('mtb_group_duels', 'old-pending', {
        group: 'group-1',
        segment: 'segment-1',
        challenger: 'user-1',
        opponent: 'user-2',
        status: 'pending'
    });
    const context = loadDuelsHook({ duels: finished.concat(oldPending) });

    const listing = context.call('GET', '/api/mtb/groups/duels');

    assert.equal(listing.status, 200);
    assert.equal(listing.data.duels.length, 101);
    assert.ok(listing.data.duels.some(duel => duel.id === 'old-pending'));
});

test('duel listing shows GPX-derived best times as unverified and never declares a winner', () => {
    const duel = storedRecord('mtb_group_duels', 'duel-completed', {
        group: 'group-1',
        segment: 'segment-1',
        challenger: 'user-1',
        opponent: 'user-2',
        status: 'completed'
    });
    const attempts = Array.from({ length: 101 }, (_, index) => storedRecord(
        'mtb_group_duel_attempts',
        `challenger-${index}`,
        { duel: duel.id, owner: 'user-1', elapsedSeconds: 60 }
    ));
    attempts.push(storedRecord(
        'mtb_group_duel_attempts',
        'opponent-best',
        { duel: duel.id, owner: 'user-2', elapsedSeconds: 70 }
    ));
    const context = loadDuelsHook({ duels: [duel], attempts });

    const listing = context.call('GET', '/api/mtb/groups/duels');

    assert.equal(listing.status, 200);
    assert.equal(listing.data.duels[0].challengerTime, 60);
    assert.equal(listing.data.duels[0].opponentTime, 70);
    assert.equal(listing.data.duels[0].winnerId, null);
    assert.equal(listing.data.duels[0].winnerName, '');
    assert.equal(listing.data.duels[0].resultVerification, 'unverified');
});

test('duel invitation starts only after opponent acceptance and lasts seven days', () => {
    const context = loadDuelsHook();

    const listing = context.call('GET', '/api/mtb/groups/duels');
    assert.equal(listing.status, 200);
    assert.deepEqual(listing.data.duels, []);

    const created = context.call('POST', '/api/mtb/groups/duels', {
        segmentId: 'segment-1',
        opponentId: 'user-2'
    });
    assert.equal(created.status, 200);
    assert.equal(created.data.status, 'pending');
    assert.equal(context.records.mtb_group_duels[0].values.startsAt, undefined);

    context.setUser('user-2');
    const accepted = context.call('POST', '/api/mtb/groups/duels/respond', {
        duelId: created.data.id,
        decision: 'accept'
    });

    assert.equal(accepted.status, 200);
    assert.equal(accepted.data.status, 'active');
    assert.equal(Date.parse(accepted.data.endsAt) - Date.parse(accepted.data.startsAt), 7 * 86400000);
});

test('duel endpoint rejects a rival outside the active group', () => {
    const context = loadDuelsHook();
    const result = context.call('POST', '/api/mtb/groups/duels', {
        segmentId: 'segment-1',
        opponentId: 'other-user'
    });
    assert.equal(result.status, 400);
    assert.match(result.data.message, /pertenecer a tu grupo/);
});
