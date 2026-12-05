'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadHook() {
    const routes = new Map();
    const records = new Map();
    class Record {
        constructor() { this.values = {}; }
        set(key, value) { this.values[key] = value; }
        getInt(key) { return this.values[key] || 0; }
        getString(key) { return this.values[key] || ''; }
    }
    const app = {
        findRecordsByFilter(_collection, _filter, _sort, _limit, _offset, params) {
            return records.has(params.owner) ? [records.get(params.owner)] : [];
        },
        findCollectionByNameOrId() { return {}; },
        save(record) { records.set(record.values.owner, record); },
        runInTransaction(callback) { callback(this); }
    };
    const context = vm.createContext({
        $app: app, Record, $apis: { requireAuth: () => 'auth' },
        DynamicModel: class { constructor(value) { Object.assign(this, value); } },
        routerAdd(method, route, handler, middleware) { routes.set(method, { route, handler, middleware }); },
        console: { error() {} }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'pb_hooks', 'garage.pb.js'), 'utf8'), context);
    const request = (method, owner, body = {}) => {
        const handler = vm.runInNewContext(`(${routes.get(method).handler.toString()})`, {
            $app: app, Record,
            DynamicModel: class { constructor(value) { Object.assign(this, value); } },
            console: { error() {} }
        });
        return handler({
            auth: { id: owner }, bindBody(model) { Object.assign(model, body); },
            json(status, value) { return { status, value }; }
        });
    };
    return { request, routes };
}

test('garage snapshots are isolated per account and reject stale updates', () => {
    const { request, routes } = loadHook();
    const snapshot = JSON.stringify({ version: 1, activeBikeId: 'bike-1', bikes: [{ id: 'bike-1', bikeName: '', intervalKm: 1000, entries: [] }] });
    assert.equal(routes.get('GET').middleware, 'auth');
    assert.equal(routes.get('POST').middleware, 'auth');
    assert.equal(request('POST', 'alice', { snapshot }).status, 400);
    assert.equal(request('POST', 'alice', { revision: 0, snapshot }).value.revision, 1);
    assert.equal(request('GET', 'bob').value.snapshot, null);
    assert.equal(request('GET', 'alice').value.snapshot, snapshot);
    assert.equal(request('POST', 'alice', { revision: 0, snapshot }).status, 409);
    assert.equal(request('POST', 'alice', { revision: 1, snapshot }).value.revision, 2);
});

test('garage snapshots reject malformed data', () => {
    const { request } = loadHook();
    assert.equal(request('POST', 'alice', { revision: 0, snapshot: '{' }).status, 400);
    assert.equal(request('POST', 'alice', { revision: 0, snapshot: JSON.stringify({ bikes: [] }) }).status, 400);
    assert.equal(request('POST', 'alice', { revision: 0, snapshot: JSON.stringify({ version: 1, activeBikeId: 'bike-1', bikes: [{ id: 'bike-1', entries: [] }] }) }).status, 400);
    const duplicate = JSON.stringify({ version: 1, activeBikeId: 'bike-1', bikes: [{ id: 'bike-1', entries: [{ id: 'entry' }, { id: 'entry' }] }] });
    assert.equal(request('POST', 'alice', { revision: 0, snapshot: duplicate }).status, 400);
    assert.equal(request('GET', 'alice').value.revision, 0);
});

test('garage snapshots reject years the client cannot restore', () => {
    const { request } = loadHook();
    const snapshot = JSON.stringify({ version: 1, activeBikeId: 'bike-1', bikes: [{
        id: 'bike-1', bikeName: '', intervalKm: 1000,
        entries: [{ id: 'entry', type: 'chain', date: '0099-12-31', at: 1, cost: 0, notes: '' }]
    }] });
    assert.equal(request('POST', 'alice', { revision: 0, snapshot }).status, 400);
});

test('garage hook accepts valid snapshots above the former 250 KB limit', () => {
    const { request } = loadHook();
    const snapshot = JSON.stringify({
        version: 1,
        activeBikeId: 'bike-0',
        bikes: Array.from({ length: 100 }, (_, bikeIndex) => ({
            id: `bike-${bikeIndex}`,
            bikeName: '',
            intervalKm: 1000,
            entries: Array.from({ length: 10 }, (_, entryIndex) => ({
                id: `entry-${bikeIndex}-${entryIndex}`,
                type: 'other',
                date: '2026-10-01',
                at: 1790812800000 - entryIndex,
                cost: 0,
                notes: 'n'.repeat(200)
            }))
        }))
    });

    assert.ok(snapshot.length > 250000);
    assert.equal(request('POST', 'alice', { revision: 0, snapshot }).status, 200);
});

test('garage hook still rejects snapshots above the increased size limit', () => {
    const { request } = loadHook();

    assert.equal(request('POST', 'alice', {
        revision: 0, snapshot: 'x'.repeat(10000001)
    }).status, 400);
});

test('garage snapshot limit migration expands the existing PocketBase field', () => {
    let up;
    let saveCount = 0;
    const snapshot = { max: 250000, type() { return 'text'; } };
    const collection = { fields: { getByName: name => name === 'snapshot' ? snapshot : null } };
    const app = {
        findCollectionByNameOrId: name => name === 'mtb_garages' ? collection : null,
        save(value) { assert.equal(value, collection); saveCount++; }
    };
    vm.runInContext(fs.readFileSync(
        path.join(__dirname, '..', 'pb_migrations', '1796400002_increase_mtb_garage_snapshot_limit.js'),
        'utf8'
    ), vm.createContext({ migrate(callback) { up = callback; } }));

    up(app);
    up(app);
    assert.equal(snapshot.max, 10000000);
    assert.equal(saveCount, 1);
});