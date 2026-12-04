'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'garage.js'), 'utf8');

function makeServer() {
    const records = new Map();
    return {
        records,
        async request(uid, method, body) {
            const record = records.get(uid) || { revision: 0, snapshot: null };
            if (method === 'GET') return { ...record };
            if (body.revision !== record.revision) {
                const error = new Error('conflict');
                error.status = 409;
                throw error;
            }
            const saved = { revision: record.revision + 1, snapshot: body.snapshot };
            records.set(uid, saved);
            return { revision: saved.revision };
        }
    };
}

function device(server, initial = {}) {
    const values = new Map(Object.entries(initial));
    const Cloud = { uid: 'alice', server: 'https://pb.example', authGeneration: 1, loggedIn: () => true,
        async getSessionToken() { return `token-${this.uid}`; } };
    const context = vm.createContext({
        Cloud, navigator: { onLine: true }, console: { warn() {} },
        localStorage: {
            getItem(key) { return values.has(key) ? values.get(key) : null; },
            setItem(key, value) { values.set(key, String(value)); },
            removeItem(key) { values.delete(key); }
        },
        cloudApi: async (_path, method, body, options) => server.request(options.authorization.slice(6), method, body),
        setTimeout() { return 1; }, clearTimeout() {},
        module: { exports: {} }
    });
    vm.runInContext(source, context);
    context.garageLoadState();
    context.garageSwitchAccount(Cloud.uid, Cloud.server);
    return { context, Cloud, values };
}

test('garage keeps account histories isolated on the same device', async () => {
    const server = makeServer();
    const { context, Cloud } = device(server);
    vm.runInContext("garageState.bikeName = 'Alice bike'; garagePersist()", context);
    assert.equal(await context.syncGarageMaintenance(), true);
    Cloud.uid = 'bob';
    Cloud.authGeneration++;
    context.garageSwitchAccount(Cloud.uid, Cloud.server);
    assert.equal(vm.runInContext('garageState.bikeName', context), '');
    vm.runInContext("garageState.bikeName = 'Bob bike'; garagePersist()", context);
    assert.equal(await context.syncGarageMaintenance(), true);
    Cloud.uid = 'alice';
    Cloud.authGeneration++;
    context.garageSwitchAccount(Cloud.uid, Cloud.server);
    assert.equal(vm.runInContext('garageState.bikeName', context), 'Alice bike');
    assert.equal(JSON.parse(server.records.get('bob').snapshot).bikes[0].bikeName, 'Bob bike');
    assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes[0].bikeName, 'Alice bike');
});

test('garage restores each bicycle and maintenance entry on another device', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext(`garageFleet.bikes.push({ id: 'bike-2', ...garageNormalizeState({ bikeName: 'Road', entries: [{ id: 'chain-1', type: 'chain', date: '2026-10-01', at: 1790812800000 }] }) }); garagePersist()`, first.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    const second = device(server);
    assert.equal(await second.context.syncGarageMaintenance(), true);
    assert.equal(vm.runInContext('garageFleet.bikes[1].bikeName', second.context), 'Road');
    assert.equal(vm.runInContext('garageFleet.bikes[1].entries[0].id', second.context), 'chain-1');
    assert.equal(vm.runInContext('garageFleet.bikes[1].usage', second.context), null);
});

test('concurrent garage edits preserve both local and remote versions', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.bikeName = 'Original'; garagePersist()", first.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    const second = device(server);
    assert.equal(await second.context.syncGarageMaintenance(), true);
    vm.runInContext("garageState.bikeName = 'First'; garagePersist()", first.context);
    vm.runInContext("garageState.bikeName = 'Second'; garagePersist()", second.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    assert.equal(await second.context.syncGarageMaintenance(), false);
    assert.equal(vm.runInContext('garageState.bikeName', second.context), 'Second');
    assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes[0].bikeName, 'First');
});

test('independent maintenance entries from two devices are merged', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.bikeName = 'MTB'; garagePersist()", first.context);
    await first.context.syncGarageMaintenance();
    const second = device(server);
    await second.context.syncGarageMaintenance();
    vm.runInContext("garageState.entries.push(garageNormalizeEntry({ id: 'chain', type: 'chain', date: '2026-10-01', at: 1790812800000 })); garagePersist()", first.context);
    vm.runInContext("garageState.entries.push(garageNormalizeEntry({ id: 'brakes', type: 'brakes', date: '2026-11-01', at: 1793491200000 })); garagePersist()", second.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    assert.equal(await second.context.syncGarageMaintenance(), true);
    assert.deepEqual(JSON.parse(server.records.get('alice').snapshot).bikes[0].entries.map(entry => entry.id).sort(), ['brakes', 'chain']);
    assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(garageState.entries.map(entry => entry.id).sort())', second.context)), ['brakes', 'chain']);
});

test('independent bicycle additions merge even when both devices change selection', async () => {
    const server = makeServer();
    const first = device(server);
    await first.context.syncGarageMaintenance();
    const second = device(server);
    await second.context.syncGarageMaintenance();
    vm.runInContext("garageFleet.bikes.push({ id: 'first', ...garageNormalizeState({ bikeName: 'First' }) }); garageFleet.activeBikeId = 'first'; garagePersist()", first.context);
    vm.runInContext("garageFleet.bikes.push({ id: 'second', ...garageNormalizeState({ bikeName: 'Second' }) }); garageFleet.activeBikeId = 'second'; garagePersist()", second.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    assert.equal(await second.context.syncGarageMaintenance(), true);
    const snapshot = JSON.parse(server.records.get('alice').snapshot);
    assert.deepEqual(snapshot.bikes.map(bike => bike.id).sort(), ['default', 'first', 'second']);
    assert.equal(snapshot.activeBikeId, 'second');
});

for (const choice of ['local', 'remote']) {
    test(`garage conflict can keep the ${choice} version with a backup`, async () => {
        const server = makeServer();
        const first = device(server);
        vm.runInContext("garageState.bikeName = 'Original'; garagePersist()", first.context);
        await first.context.syncGarageMaintenance();
        const second = device(server);
        await second.context.syncGarageMaintenance();
        vm.runInContext("garageState.bikeName = 'Account'; garagePersist()", first.context);
        vm.runInContext("garageState.bikeName = 'Phone'; garagePersist()", second.context);
        await first.context.syncGarageMaintenance();
        assert.equal(await second.context.syncGarageMaintenance(), false);
        second.context.modal = async () => true;
        assert.equal(await second.context.garageResolveSyncConflict(choice), true);
        const expected = choice === 'local' ? 'Phone' : 'Account';
        const backupName = choice === 'local' ? 'Account' : 'Phone';
        assert.equal(vm.runInContext('garageState.bikeName', second.context), expected);
        assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes[0].bikeName, expected);
        const backup = [...second.values.entries()].find(([key]) => key.startsWith('mtb_pro_garage_conflict_backup_'));
        assert.ok(backup);
        assert.equal(JSON.parse(backup[1]).bikes[0].bikeName, backupName);
    });
}

test('switching accounts while a request is pending cannot upload to the new account', async () => {
    const server = makeServer();
    const first = device(server);
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    first.context.cloudApi = async (_path, method, body, options) => {
        await wait;
        return server.request(options.authorization.slice(6), method, body);
    };
    vm.runInContext("garageState.bikeName = 'Alice'; garagePersist()", first.context);
    const pending = first.context.syncGarageMaintenance();
    await Promise.resolve();
    first.Cloud.uid = 'bob';
    first.Cloud.authGeneration++;
    first.context.garageSwitchAccount('bob', first.Cloud.server);
    release();
    assert.equal(await pending, false);
    assert.equal(server.records.has('bob'), false);
    assert.equal(vm.runInContext('garageState.bikeName', first.context), '');
});

test('an existing account and unrelated local data are not silently overwritten', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.bikeName = 'Account'; garagePersist()", first.context);
    await first.context.syncGarageMaintenance();
    const second = device(server, { mtb_pro_garage: JSON.stringify({ bikeName: 'Local', entries: [] }) });
    assert.equal(await second.context.syncGarageMaintenance(), false);
    assert.equal(vm.runInContext('garageState.bikeName', second.context), 'Local');
    assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes[0].bikeName, 'Account');
});

test('switching back to an account invalidates usage cached before new rides', () => {
    const { context, Cloud } = device(makeServer());
    vm.runInContext("garageState.usage = garageBuildUsage([], []); garagePersist()", context);
    Cloud.uid = 'bob';
    context.garageSwitchAccount('bob', Cloud.server);
    Cloud.uid = 'alice';
    context.garageSwitchAccount('alice', Cloud.server);
    assert.equal(vm.runInContext('garageState.usage', context), null);
});

test('merging beyond the maintenance limit keeps both versions in conflict', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.entries = Array.from({ length: 499 }, (_, index) => garageNormalizeEntry({ id: 'entry-' + index, type: 'chain', date: '2026-10-01', at: 1790812800000 })); garagePersist()", first.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    const second = device(server);
    assert.equal(await second.context.syncGarageMaintenance(), true);
    vm.runInContext("garageState.entries.push(garageNormalizeEntry({ id: 'first', type: 'chain', date: '2026-10-01', at: 1790812800000 })); garagePersist()", first.context);
    vm.runInContext("garageState.entries.push(garageNormalizeEntry({ id: 'second', type: 'chain', date: '2026-10-01', at: 1790812800000 })); garagePersist()", second.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    assert.equal(await second.context.syncGarageMaintenance(), false);
    assert.equal(vm.runInContext("garageState.entries.some(entry => entry.id === 'second')", second.context), true);
    assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes[0].entries.some(entry => entry.id === 'first'), true);
});

test('garage accepts valid snapshots with reordered object properties', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.bikeName = 'MTB'; garagePersist()", first.context);
    assert.equal(await first.context.syncGarageMaintenance(), true);
    const stored = server.records.get('alice');
    const snapshot = JSON.parse(stored.snapshot);
    const bike = snapshot.bikes[0];
    stored.snapshot = JSON.stringify({ bikes: [{ entries: bike.entries, intervalKm: bike.intervalKm, bikeName: bike.bikeName, id: bike.id }], activeBikeId: snapshot.activeBikeId, version: snapshot.version });
    const second = device(server);
    assert.equal(await second.context.syncGarageMaintenance(), true);
    assert.equal(vm.runInContext('garageState.bikeName', second.context), 'MTB');
});

test('a stale tab cannot save its fleet after another tab switches accounts', () => {
    const { context, values } = device(makeServer());
    vm.runInContext("garageState.bikeName = 'Alice'; garagePersist()", context);
    const original = values.get('mtb_pro_garage_fleet_v1');
    values.set('mtb_pro_garage_account_owner', JSON.stringify(['https://pb.example', 'bob']));
    assert.equal(vm.runInContext("garageState.bikeName = 'Wrong'; garagePersist()", context), false);
    assert.equal(values.get('mtb_pro_garage_fleet_v1'), original);
});

test('a stale tab cannot overwrite account caches after another tab switches accounts', () => {
    const { context, Cloud, values } = device(makeServer());
    vm.runInContext("garageState.bikeName = 'Old Alice'; garagePersist()", context);
    const alice = JSON.stringify([Cloud.server, 'alice']);
    const bob = JSON.stringify([Cloud.server, 'bob']);
    const cacheKey = 'mtb_pro_garage_account_cache_' + encodeURIComponent(alice);
    const latestAlice = JSON.stringify({ ownerIdentity: alice, activeBikeId: 'default', bikes: [{ id: 'default', bikeName: 'Latest Alice', entries: [] }] });
    const latestBob = JSON.stringify({ ownerIdentity: bob, activeBikeId: 'default', bikes: [{ id: 'default', bikeName: 'Latest Bob', entries: [] }] });
    values.set(cacheKey, latestAlice);
    values.set('mtb_pro_garage_account_owner', bob);
    values.set('mtb_pro_garage_fleet_v1', latestBob);
    Cloud.uid = 'bob';
    context.garageSwitchAccount('bob', Cloud.server);
    assert.equal(values.get(cacheKey), latestAlice);
    assert.equal(vm.runInContext('garageState.bikeName', context), 'Latest Bob');
});

test('an interrupted account switch preserves the original account fleet', () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.bikeName = 'Alice'; garagePersist()", first.context);
    const setItem = first.context.localStorage.setItem;
    first.context.localStorage.setItem = (key, value) => {
        if (key === 'mtb_pro_garage_account_owner') throw new Error('storage full');
        setItem(key, value);
    };
    assert.throws(() => first.context.garageSwitchAccount('bob', first.Cloud.server), /storage full/);
    const reopened = device(server, Object.fromEntries(first.values));
    assert.equal(vm.runInContext('garageState.bikeName', reopened.context), 'Alice');
});

test('a failed account cache write does not leave the previous account visible', () => {
    const { context, Cloud, values } = device(makeServer());
    vm.runInContext("garageState.bikeName = 'Alice'; garagePersist()", context);
    const stored = values.get('mtb_pro_garage_fleet_v1');
    const setItem = context.localStorage.setItem;
    context.localStorage.setItem = (key, value) => {
        if (key.startsWith('mtb_pro_garage_account_cache_')) throw new Error('storage full');
        setItem(key, value);
    };
    Cloud.uid = 'bob';
    assert.throws(() => context.garageHandleAccountSession('bob', Cloud.server), /storage full/);
    assert.equal(vm.runInContext('garageState.bikeName', context), '');
    assert.equal(values.get('mtb_pro_garage_fleet_v1'), stored);
});

test('a failed switch restores the current primary fleet before an older account cache', () => {
    const { context, Cloud, values } = device(makeServer());
    const bob = JSON.stringify([Cloud.server, 'bob']);
    const fleet = name => JSON.stringify({ ownerIdentity: bob, activeBikeId: 'default', bikes: [{ id: 'default', bikeName: name, entries: [] }] });
    values.set('mtb_pro_garage_account_owner', bob);
    values.set('mtb_pro_garage_fleet_v1', fleet('Latest Bob'));
    values.set('mtb_pro_garage_account_cache_' + encodeURIComponent(bob), fleet('Old Bob'));
    const setItem = context.localStorage.setItem;
    context.localStorage.setItem = (key, value) => {
        if (key === 'mtb_pro_garage_fleet_v1') throw new Error('storage full');
        setItem(key, value);
    };
    Cloud.uid = 'bob';
    assert.throws(() => context.garageHandleAccountSession('bob', Cloud.server), /storage full/);
    assert.equal(vm.runInContext('garageState.bikeName', context), 'Latest Bob');
});

test('a failed secondary account cache does not report a saved change as failed', () => {
    const { context } = device(makeServer());
    const setItem = context.localStorage.setItem;
    context.localStorage.setItem = (key, value) => {
        if (key.startsWith('mtb_pro_garage_account_cache_')) throw new Error('storage full');
        setItem(key, value);
    };
    assert.equal(vm.runInContext("garageState.bikeName = 'Alice'; garagePersist()", context), true);
});