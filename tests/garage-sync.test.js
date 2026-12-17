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
            get length() { return values.size; },
            key(index) { return [...values.keys()][index] || null; },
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

function largeGarageSnapshot() {
    return JSON.stringify({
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

test('account deletion fails closed when IndexedDB garage storage cannot be initialized', async () => {
    const { context } = device(makeServer());
    context.DB = {
        db: {},
        async kvGet() { throw new Error('garage-idb-unavailable'); },
        async kvSet() {}
    };

    await assert.rejects(
        context.clearDeletedAccountGarageData('https://pb.example', 'alice'),
        /garage-storage-not-initialized/
    );
});

test('garage persistence cannot recreate account caches during account deletion', () => {
    const { context, Cloud } = device(makeServer());
    vm.runInContext("garageState.bikeName = 'Before deletion'; garagePersist()", context);
    Cloud.accountDeletionInProgress = true;

    assert.equal(vm.runInContext("garageState.bikeName = 'After deletion'; garagePersist()", context), false);
    assert.equal(vm.runInContext("garageFleet.bikes[0].bikeName", context), 'After deletion');
    assert.equal(context.garageWriteAccountCache('alice', JSON.stringify({ stale: true })), false);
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

test('garage merges snapshots above the former 250 KB limit', () => {
    const { context } = device(makeServer());
    const base = largeGarageSnapshot();
    const local = JSON.parse(base);
    const remote = JSON.parse(base);
    local.bikes[0].entries.push({
        id: 'local-entry', type: 'other', date: '2026-10-02', at: 1790899200000,
        cost: 0, notes: 'local'
    });
    remote.bikes[0].entries.push({
        id: 'remote-entry', type: 'other', date: '2026-10-03', at: 1790985600000,
        cost: 0, notes: 'remote'
    });

    assert.ok(base.length > 250000);
    const merged = context.garageMergeSnapshots(base, JSON.stringify(local), JSON.stringify(remote));
    assert.ok(merged);
    assert.ok(merged.length > 250000);
    assert.deepEqual(
        JSON.parse(merged).bikes[0].entries.map(entry => entry.id).filter(id => id.endsWith('-entry')).sort(),
        ['local-entry', 'remote-entry']
    );
});

test('garage sync uploads snapshots above the former 250 KB limit', async () => {
    const server = makeServer();
    const { context } = device(server);
    context.largeFleet = JSON.parse(largeGarageSnapshot());
    vm.runInContext(`
        garageFleet = garageNormalizeFleet(largeFleet);
        garageState = garageFleet.bikes.find(bike => bike.id === garageFleet.activeBikeId);
        garagePersist();
    `, context);

    assert.equal(await context.syncGarageMaintenance(), true);
    assert.ok(server.records.get('alice').snapshot.length > 250000);
    assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes.length, 100);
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

test('garage conflict resolution stops if the account changes while the backup is saved', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.bikeName = 'Account'; garagePersist()", first.context);
    await first.context.syncGarageMaintenance();
    const second = device(server);
    await second.context.syncGarageMaintenance();
    vm.runInContext("garageState.bikeName = 'Remote'; garagePersist()", first.context);
    vm.runInContext("garageState.bikeName = 'Local'; garagePersist()", second.context);
    await first.context.syncGarageMaintenance();
    assert.equal(await second.context.syncGarageMaintenance(), false);
    second.context.modal = async () => true;

    let backupStarted;
    const started = new Promise(resolve => { backupStarted = resolve; });
    let finishBackup;
    const backupWait = new Promise(resolve => { finishBackup = resolve; });
    second.context.garageStoreConflictBackup = async () => {
        backupStarted();
        await backupWait;
    };
    const resolving = second.context.garageResolveSyncConflict('remote');
    await started;
    second.Cloud.uid = 'bob';
    second.Cloud.authGeneration++;
    second.context.garageSwitchAccount('bob', second.Cloud.server);
    finishBackup();

    assert.equal(await resolving, false);
    assert.equal(vm.runInContext('garageState.bikeName', second.context), '');
    assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes[0].bikeName, 'Remote');
});

test('garage conflict resolution preserves edits made while the backup is saved', async () => {
    const server = makeServer();
    const first = device(server);
    vm.runInContext("garageState.bikeName = 'Account'; garagePersist()", first.context);
    await first.context.syncGarageMaintenance();
    const second = device(server);
    await second.context.syncGarageMaintenance();
    vm.runInContext("garageState.bikeName = 'Remote'; garagePersist()", first.context);
    vm.runInContext("garageState.bikeName = 'Local'; garagePersist()", second.context);
    await first.context.syncGarageMaintenance();
    assert.equal(await second.context.syncGarageMaintenance(), false);
    second.context.modal = async () => true;

    let backupStarted;
    const started = new Promise(resolve => { backupStarted = resolve; });
    let finishBackup;
    const backupWait = new Promise(resolve => { finishBackup = resolve; });
    second.context.garageStoreConflictBackup = async () => {
        backupStarted();
        await backupWait;
    };
    const resolving = second.context.garageResolveSyncConflict('remote');
    await started;
    vm.runInContext("garageState.bikeName = 'Edited during backup'; garagePersist()", second.context);
    finishBackup();

    assert.equal(await resolving, false);
    assert.equal(vm.runInContext('garageState.bikeName', second.context), 'Edited during backup');
    assert.equal(JSON.parse(server.records.get('alice').snapshot).bikes[0].bikeName, 'Remote');
});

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

test('garage snapshots above the local quota budget are rejected without replacing the saved fleet', () => {
    const { context, values } = device(makeServer());
    const key = 'mtb_pro_garage_fleet_v1';
    const previous = values.get(key);

    const saved = vm.runInContext("garageState.bikeName = 'x'.repeat(10000001); garagePersist()", context);

    assert.equal(saved, false);
    assert.equal(values.get(key), previous);
});

test('account cache retains only the two most recently used account snapshots', () => {
    const { context, values } = device(makeServer());
    for (const owner of ['one', 'two', 'three', 'four']) {
        assert.equal(context.garageWriteAccountCache(owner, JSON.stringify({ owner })), true);
    }

    assert.equal(values.has('mtb_pro_garage_account_cache_' + encodeURIComponent('one')), false);
    assert.equal(values.has('mtb_pro_garage_account_cache_' + encodeURIComponent('two')), false);
    assert.equal(values.has('mtb_pro_garage_account_cache_' + encodeURIComponent('three')), true);
    assert.equal(values.has('mtb_pro_garage_account_cache_' + encodeURIComponent('four')), true);
});

test('garage keeps only one conflict backup globally', async () => {
    const { context, values } = device(makeServer());
    for (const owner of ['one', 'two', 'three', 'four']) {
        await context.garageStoreConflictBackup(owner, JSON.stringify({ owner }));
    }
    const backups = [...values.keys()].filter(key => key.startsWith('mtb_pro_garage_conflict_backup_'));

    assert.equal(backups.length, 1);
    assert.equal(backups.some(key => key.includes(encodeURIComponent('one'))), false);
});

test('large garage conflict backups use IndexedDB instead of localStorage', async () => {
    const { context, values } = device(makeServer());
    const saved = [];
    context.DB = { async kvSet(key, value) { saved.push({ key, value }); } };
    vm.runInContext('garageStorageReady = true;', context);

    await context.garageStoreConflictBackup('owner', 'x'.repeat(300000));

    assert.equal(saved.length, 1);
    assert.equal(saved[0].key, 'garage:fleet:conflict-backup');
    assert.equal(saved[0].value.identity, 'owner');
    assert.equal(saved[0].value.snapshot.length, 300000);
    assert.equal([...values.keys()].some(key => key.startsWith('mtb_pro_garage_conflict_backup_')), false);
});

test('garage migrates fleet, account cache and sync baseline from localStorage to IndexedDB', async () => {
    const identity = JSON.stringify(['https://pb.example', 'alice']);
    const { context, values } = device(makeServer());
    const syncKey = 'mtb_pro_garage_account_sync_' + encodeURIComponent(identity);
    const oldSnapshot = values.get('mtb_pro_garage_fleet_v1');
    const syncMeta = JSON.stringify({ revision: 3, baseline: '{"version":1,"bikes":[]}' });
    values.set(syncKey, syncMeta);
    const records = new Map();
    context.DB = {
        db: {},
        async kvGet(key) { return records.get(key); },
        async kvSet(key, value) { records.set(key, value); },
        async kvDel(key) { records.delete(key); }
    };

    assert.equal(await context.garageInitializeStorage(), true);
    assert.equal(records.get('garage:fleet:primary'), oldSnapshot);
    assert.equal(records.get('garage:fleet:account:' + encodeURIComponent(identity)), oldSnapshot);
    assert.equal(records.get('garage:fleet:sync:' + encodeURIComponent(identity)), syncMeta);
    assert.equal(values.has('mtb_pro_garage_fleet_v1'), false);
    assert.equal(values.has('mtb_pro_garage_account_cache_' + encodeURIComponent(identity)), false);
    assert.equal(values.has(syncKey), false);

    assert.equal(vm.runInContext("garageState.bikeName = 'Updated in IndexedDB'; garagePersist()", context), true);
    await context.garageStorageWriteQueue;
    assert.match(records.get('garage:fleet:primary'), /Updated in IndexedDB/);
    context.garageSwitchAccount('bob', 'https://pb.example');
    await context.garageStorageWriteQueue;
    assert.equal(vm.runInContext('garageState.bikeName', context), '');
    context.garageSwitchAccount('alice', 'https://pb.example');
    assert.equal(vm.runInContext('garageState.bikeName', context), 'Updated in IndexedDB');

    const reopened = device(makeServer(), Object.fromEntries(values));
    reopened.context.DB = context.DB;
    assert.equal(await reopened.context.garageInitializeStorage(), true);
    assert.equal(vm.runInContext('garageState.bikeName', reopened.context), 'Updated in IndexedDB');
    reopened.context.garageSwitchAccount('bob', 'https://pb.example');
    await reopened.context.garageStorageWriteQueue;
    reopened.context.garageSwitchAccount('alice', 'https://pb.example');
    assert.equal(vm.runInContext('garageState.bikeName', reopened.context), 'Updated in IndexedDB');
});

test('interrupted garage migration keeps legacy keys and retries from the newest local snapshot', async () => {
    const { context, values } = device(makeServer());
    const identity = JSON.stringify(['https://pb.example', 'alice']);
    let failAccountCacheWrite = true;
    const records = new Map();
    context.DB = {
        db: {},
        async kvGet(key) { return records.get(key); },
        async kvSet(key, value) {
            if (failAccountCacheWrite && key.startsWith('garage:fleet:account:')) throw new Error('simulated IDB failure');
            records.set(key, value);
        },
        async kvDel(key) { records.delete(key); }
    };

    assert.equal(await context.garageInitializeStorage(), false);
    assert.equal(values.has('mtb_pro_garage_fleet_v1'), true);
    assert.equal(values.has('mtb_pro_garage_account_cache_' + encodeURIComponent(identity)), true);
    assert.equal(vm.runInContext('garageState.bikeName', context), '');

    values.set('mtb_pro_garage_fleet_v1', JSON.stringify({
        ownerIdentity: identity,
        bikeName: 'Latest legacy state',
        activeBikeId: 'default',
        bikes: [{ id: 'default', bikeName: 'Latest legacy state', entries: [] }]
    }));
    failAccountCacheWrite = false;
    assert.equal(await context.garageInitializeStorage(), true);
    assert.equal(vm.runInContext('garageState.bikeName', context), 'Latest legacy state');
    assert.match(records.get('garage:fleet:primary'), /Latest legacy state/);
    assert.equal(values.has('mtb_pro_garage_fleet_v1'), false);
});