'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const garagePath = path.join(__dirname, '..', 'app', 'garage.js');
const PHOTO_KEY = 'mtb_pro_garage_photo';
const OWNER_KEY = 'mtb_pro_garage_photo_owner';
const PENDING_PREFIX = 'mtb_pro_garage_photo_pending_';
const REMOTE_PREFIX = 'mtb_pro_garage_photo_remote_';
const accountIdentity = JSON.stringify(['https://pb.example', 'user-1']);
const accountKey = encodeURIComponent(accountIdentity);
const pendingKey = `${PENDING_PREFIX}${accountKey}`;
const remoteKey = `${REMOTE_PREFIX}${accountKey}`;
const photoDataUrl = 'data:image/jpeg;base64,AA==';

function createStorage(entries = {}) {
    const values = new Map(Object.entries(entries));
    return {
        get length() { return values.size; },
        key(index) { return [...values.keys()][index] || null; },
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); }
    };
}

class TestFormData {
    constructor() { this.values = new Map(); }
    append(name, value, filename) { this.values.set(name, { value, filename }); }
    get(name) { return this.values.get(name)?.value; }
    getFileName(name) { return this.values.get(name)?.filename; }
}

class TestFileReader {
    readAsDataURL(blob) {
        blob.arrayBuffer().then(buffer => {
            this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`;
            this.onload();
        }, error => {
            this.error = error;
            this.onerror();
        });
    }
}

function createGarageContext({
    storageEntries = {},
    api,
    fetchFile,
    sessionRecord = { id: 'user-1', bikePhoto: '' }
} = {}) {
    const storage = createStorage(storageEntries);
    const Cloud = {
        uid: 'user-1',
        server: 'https://pb.example',
        authGeneration: 1,
        loggedIn() { return true; },
        async refreshSession() {
            return typeof sessionRecord === 'function' ? sessionRecord() : sessionRecord;
        }
    };
    const fetch = async (url, options) => {
        if (String(url).startsWith('data:image/jpeg;base64,')) {
            throw new Error('The CSP blocks data: fetches');
        }
        return fetchFile(url, options);
    };
    const module = { exports: {} };
    const context = vm.createContext({
        module,
        Cloud,
        localStorage: storage,
        navigator: { onLine: true },
        cloudApi: api,
        fetch,
        FormData: TestFormData,
        Blob,
        Uint8Array,
        atob,
        FileReader: TestFileReader,
        AbortController,
        setTimeout,
        clearTimeout,
        console
    });
    vm.runInContext(fs.readFileSync(garagePath, 'utf8'), context);
    return { garage: module.exports, storage, Cloud, context };
}

test('garage keeps the legacy history intact when saving the new fleet format', () => {
    const original = JSON.stringify({ bikeName: 'Original', entries: [{ id: 'service', type: 'chain', date: '2026-10-01' }] });
    const { storage, context } = createGarageContext({ storageEntries: { mtb_pro_garage: original } });
    vm.runInContext('garageLoadState(); garagePersist();', context);
    assert.equal(storage.getItem('mtb_pro_garage'), original);
    const fleet = JSON.parse(storage.getItem('mtb_pro_garage_fleet_v1'));
    assert.equal(fleet.bikes[0].bikeName, 'Original');
    assert.equal(fleet.bikes[0].entries[0].id, 'service');
});

test('garage schedules a tubeless reminder and deduplicates due maintenance alerts', async () => {
    const calls = [];
    const { garage, context } = createGarageContext();
    context.window = { Capacitor: {
        isNativePlatform: () => true,
        Plugins: { LocalNotifications: {
            async checkPermissions() { return { display: 'granted' }; },
            async cancel(value) { calls.push(['cancel', value]); },
            async schedule(value) { calls.push(['schedule', value]); }
        } }
    } };
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const usage = { version: 1, componentKm: { chain: 1500 } };
    const fleet = garage.garageNormalizeFleet({ bikes: [{
        id: 'bike-1', bikeName: 'MTB', usage,
        entries: [
            { id: 'tube', type: 'tubeless', date: iso, at: Date.now() },
            { id: 'chain', type: 'chain', date: iso, at: Date.now() }
        ]
    }] });
    assert.equal(await context.garageScheduleNotifications(fleet), true);
    assert.equal(calls.filter(call => call[0] === 'schedule').length, 2);
    assert.equal(await context.garageScheduleNotifications(fleet), true);
    assert.equal(calls.filter(call => call[0] === 'schedule').length, 3);
});

test('failed notification cleanup is retried before enabling notifications again', async () => {
    const { context, storage } = createGarageContext();
    let fail = true;
    let cancels = 0;
    context.window = { Capacitor: {
        isNativePlatform: () => true,
        Plugins: { LocalNotifications: {
            async requestPermissions() { return { display: 'granted' }; },
            async checkPermissions() { if (fail) throw new Error('schedule unavailable'); return { display: 'granted' }; },
            async cancel() { cancels++; if (fail) throw new Error('cancel unavailable'); },
            async schedule() {}
        } }
    } };
    context.garageShowStatus = () => {};
    context.garageRenderNotificationControl = () => {};
    context.garageLoadState();
    await context.garageEnableNotifications();
    assert.equal(storage.getItem('mtb_pro_garage_notifications'), null);
    assert.ok(JSON.parse(storage.getItem('mtb_pro_garage_notifications_cleanup')).length);
    fail = false;
    await context.garageEnableNotifications();
    assert.equal(storage.getItem('mtb_pro_garage_notifications_cleanup'), null);
    assert.equal(storage.getItem('mtb_pro_garage_notifications'), '1');
    assert.ok(cancels >= 2);
});

test('switching accounts waits to cancel notifications being enabled for the previous account', async () => {
    const { context, Cloud } = createGarageContext();
    const calls = [];
    let releasePermission;
    let enteredPermission;
    const entered = new Promise(resolve => { enteredPermission = resolve; });
    const pending = new Promise(resolve => { releasePermission = resolve; });
    context.window = { Capacitor: {
        isNativePlatform: () => true,
        Plugins: { LocalNotifications: {
            async requestPermissions() { return { display: 'granted' }; },
            async checkPermissions() { enteredPermission(); await pending; return { display: 'granted' }; },
            async cancel(value) { calls.push(['cancel', value.notifications.map(item => item.id)]); },
            async schedule(value) { calls.push(['schedule', value.notifications.map(item => item.id)]); }
        } }
    } };
    context.garageShowStatus = () => {};
    context.garageRenderNotificationControl = () => {};
    context.garageLoadState();
    context.garageSwitchAccount(Cloud.uid, Cloud.server);
    vm.runInContext("garageState.entries.push(garageNormalizeEntry({ id: 'tube', type: 'tubeless', date: garageTodayIso(), at: Date.now() })); garagePersist()", context);
    const oldId = context.garageNotificationId('default', 0);
    const enabling = context.garageEnableNotifications();
    await entered;
    Cloud.uid = 'other';
    context.garageSwitchAccount(Cloud.uid, Cloud.server);
    releasePermission();
    await enabling;
    await vm.runInContext('garageNotificationQueue', context);
    const scheduled = calls.findIndex(([type, ids]) => type === 'schedule' && ids.includes(oldId));
    assert.ok(scheduled >= 0);
    assert.ok(calls.slice(scheduled + 1).some(([type, ids]) => type === 'cancel' && ids.includes(oldId)));
});

test('an obsolete notification activation does not disable the current account preference', async () => {
    const { context, storage } = createGarageContext();
    let releaseQueue;
    context.pendingQueue = new Promise(resolve => { releaseQueue = resolve; });
    context.window = { Capacitor: {
        isNativePlatform: () => true,
        Plugins: { LocalNotifications: {
            async requestPermissions() { return { display: 'granted' }; },
            async checkPermissions() { return { display: 'granted' }; },
            async cancel() {},
            async schedule() {}
        } }
    } };
    context.garageShowStatus = () => {};
    context.garageRenderNotificationControl = () => {};
    context.garageLoadState();
    context.garageSwitchAccount('user-1', 'https://pb.example');
    vm.runInContext('garageNotificationQueue = pendingQueue', context);
    const enabling = context.garageEnableNotifications();
    await Promise.resolve();
    storage.setItem('mtb_pro_garage_account_owner', JSON.stringify(['https://pb.example', 'other']));
    storage.setItem('mtb_pro_garage_notifications', '1');
    releaseQueue();
    await enabling;
    assert.equal(storage.getItem('mtb_pro_garage_notifications'), '1');
});

test('garage photo sync converts the pending JPEG without fetching data URLs', async () => {
    let uploadedFile;
    const calls = [];
    const { garage, storage } = createGarageContext({
        storageEntries: { [PHOTO_KEY]: photoDataUrl },
        api: async (url, method, body) => {
            calls.push({ url, method });
            uploadedFile = body.get('bikePhoto');
            assert.equal(body.getFileName('bikePhoto'), 'bike-photo.jpg');
            return { id: 'user-1', bikePhoto: 'bike-photo_abc123.jpg' };
        },
        fetchFile: async () => { throw new Error('Unexpected remote file request'); }
    });

    assert.equal(await garage.syncPendingGaragePhoto({ id: 'user-1', bikePhoto: '' }), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'PATCH');
    assert.match(calls[0].url, /\/api\/collections\/users\/records\/user-1$/);
    assert.ok(uploadedFile instanceof Blob);
    assert.deepEqual([...new Uint8Array(await uploadedFile.arrayBuffer())], [0]);
    assert.equal(storage.getItem(PHOTO_KEY), photoDataUrl);
    assert.equal(storage.getItem(OWNER_KEY), accountIdentity);
    assert.equal(storage.getItem(remoteKey), 'bike-photo_abc123.jpg');
    assert.equal(storage.getItem(pendingKey), null);
});

test('queued photo sync refreshes the account record after an earlier upload', async () => {
    let remotePhoto = '';
    let refreshCount = 0;
    const { garage, storage } = createGarageContext({
        storageEntries: { [PHOTO_KEY]: photoDataUrl },
        sessionRecord: () => {
            refreshCount++;
            return { id: 'user-1', bikePhoto: remotePhoto };
        },
        api: async (_url, method) => {
            assert.equal(method, 'PATCH');
            remotePhoto = 'bike-photo_abc123.jpg';
            return { id: 'user-1', bikePhoto: remotePhoto };
        },
        fetchFile: async () => { throw new Error('Unexpected remote file request'); }
    });
    const staleRecord = { id: 'user-1', bikePhoto: '' };

    const results = await Promise.all([
        garage.syncPendingGaragePhoto(staleRecord),
        garage.syncPendingGaragePhoto(staleRecord)
    ]);

    assert.deepEqual(results, [true, true]);
    assert.equal(refreshCount, 2);
    assert.equal(storage.getItem(PHOTO_KEY), photoDataUrl);
    assert.equal(storage.getItem(remoteKey), remotePhoto);
});

test('garage photo sync downloads the protected file and caches it locally', async () => {
    const calls = [];
    const { garage, storage } = createGarageContext({
        sessionRecord: { id: 'user-1', bikePhoto: 'bike.jpg' },
        api: async (url, method) => {
            calls.push({ url, method });
            return { token: 'short-lived-token' };
        },
        fetchFile: async (url, options) => {
            calls.push({ url, options });
            return {
                ok: true,
                blob: async () => new Blob([Buffer.from([0])], { type: 'image/jpeg' })
            };
        }
    });

    assert.equal(await garage.syncPendingGaragePhoto({ id: 'user-1', bikePhoto: 'bike.jpg' }), true);
    assert.equal(calls[0].url, '/api/files/token');
    assert.match(calls[1].url, /\/api\/files\/users\/user-1\/bike\.jpg\?token=short-lived-token$/);
    assert.equal(calls[1].options.credentials, 'omit');
    assert.equal(storage.getItem(PHOTO_KEY), photoDataUrl);
    assert.equal(storage.getItem(OWNER_KEY), accountIdentity);
    assert.equal(storage.getItem(remoteKey), 'bike.jpg');
});

test('garage photo sync clears the remote file using PocketBase multipart empty-field syntax', async () => {
    let clearedField;
    const { garage, storage } = createGarageContext({
        sessionRecord: { id: 'user-1', bikePhoto: 'bike.jpg' },
        storageEntries: {
            [PHOTO_KEY]: photoDataUrl,
            [OWNER_KEY]: accountIdentity,
            [pendingKey]: JSON.stringify({ remove: true }),
            [remoteKey]: 'bike.jpg'
        },
        api: async (url, method, body) => {
            assert.equal(method, 'PATCH');
            clearedField = body.get('bikePhoto');
            return { id: 'user-1', bikePhoto: '' };
        },
        fetchFile: async () => { throw new Error('Unexpected remote file request'); }
    });

    assert.equal(await garage.syncPendingGaragePhoto({ id: 'user-1', bikePhoto: 'bike.jpg' }), true);
    assert.equal(clearedField, '');
    assert.equal(storage.getItem(PHOTO_KEY), null);
    assert.equal(storage.getItem(OWNER_KEY), null);
    assert.equal(storage.getItem(remoteKey), null);
    assert.equal(storage.getItem(pendingKey), null);
});

test('garage photo sync keeps the pending upload when the server rejects it', async () => {
    const { garage, storage } = createGarageContext({
        storageEntries: {
            [PHOTO_KEY]: photoDataUrl,
            [OWNER_KEY]: accountIdentity,
            [pendingKey]: JSON.stringify({ photo: photoDataUrl })
        },
        api: async () => {
            const error = new Error('Temporary server error');
            error.status = 503;
            throw error;
        },
        fetchFile: async () => { throw new Error('Unexpected remote file request'); }
    });

    await assert.rejects(
        garage.syncPendingGaragePhoto({ id: 'user-1', bikePhoto: '' }),
        /Temporary server error/
    );
    assert.equal(storage.getItem(PHOTO_KEY), photoDataUrl);
    assert.equal(storage.getItem(pendingKey), JSON.stringify({ photo: photoDataUrl }));
});

test('garage photo cache is cleared when another account signs in', () => {
    const { storage, context } = createGarageContext({
        storageEntries: {
            [PHOTO_KEY]: photoDataUrl,
            [OWNER_KEY]: accountIdentity
        },
        api: async () => { throw new Error('Unexpected API request'); },
        fetchFile: async () => { throw new Error('Unexpected file request'); }
    });

    context.garageHandleAccountSession('user-2', 'https://pb.example');
    assert.equal(storage.getItem(PHOTO_KEY), null);
    assert.equal(storage.getItem(OWNER_KEY), null);
});

test('garage limits offline pending photos to one account without deleting the pending upload', () => {
    const { context, storage } = createGarageContext({
        api: async () => { throw new Error('Unexpected API request'); },
        fetchFile: async () => { throw new Error('Unexpected file request'); }
    });
    const secondIdentity = JSON.stringify(['https://pb.example', 'user-2']);
    context.garageStorePendingPhoto(accountIdentity, { photo: photoDataUrl });

    assert.throws(
        () => context.garageStorePendingPhoto(secondIdentity, { photo: photoDataUrl }),
        /pendiente de sincronizar/
    );
    assert.equal(storage.getItem(pendingKey), JSON.stringify({ photo: photoDataUrl }));
    assert.equal(storage.getItem(`${PENDING_PREFIX}${encodeURIComponent(secondIdentity)}`), null);
});
