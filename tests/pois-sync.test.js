'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function setupPois(savedValue, warnings = []) {
    const pendingPoi = {
        id: 100,
        clientId: '100-local',
        type: 'bar',
        name: 'Bar local',
        createdBy: 'Rider',
        lat: 11,
        lng: 104,
        pendingShare: true
    };
    const storage = new Map([['mtb_pro_saved_fountains', savedValue ?? JSON.stringify([pendingPoi])]]);
    const context = vm.createContext({
        crypto: webcrypto,
        Cloud: {
            server: 'https://mtbpro.ddns.net',
            uid: 'user-1',
            nickname: 'Rider',
            loggedIn() { return true; }
        },
        navigator: { onLine: true },
        document: {
            visibilityState: 'visible',
            addEventListener() {},
            querySelectorAll() { return []; }
        },
        window: { addEventListener() {} },
        localStorage: {
            getItem(key) { return storage.has(key) ? storage.get(key) : null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        },
        $: () => ({ addEventListener() {} }),
        map: null,
        toast() {},
        console: { warn(...args) { warnings.push(args); } },
        setInterval() { return 1; }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'pois.js'), 'utf8'),
        context
    );
    return context;
}

test('invalid saved POI data falls back safely and reports the read error', () => {
    const warnings = [];
    const context = setupPois('{invalid', warnings);

    assert.equal(vm.runInContext('savedFountains.length', context), 0);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][0], /puntos guardados/);
});

test('POI display categories preserve existing and local point types', () => {
    const context = setupPois();
    assert.equal(context.poiDisplayCategory({ type: 'bar' }), 'bar');
    assert.equal(context.poiDisplayCategory({}), 'fountain');
    assert.equal(context.poiDisplayCategory({ localOnly: true, category: 'drinking_water' }), 'fountain');
    assert.equal(context.poiDisplayCategory({ localOnly: true, category: 'bicycle_repair_station' }), 'repair');
    assert.equal(context.poiDisplayCategory({ localOnly: true, category: 'shelter' }), 'other');
});

test('new POIs use the current GPS position and remain queued offline', async () => {
    const context = setupPois('[]');
    context.lastLat = 42.12;
    context.lastLon = -8.34;
    context.lastPositionAt = Date.now();
    context.currentPage = 0;
    context.navigator.onLine = false;
    context.modal = async () => 'Mirador de prueba';
    await context.addPoi('viewpoint');
    const point = vm.runInContext('savedFountains[0]', context);
    assert.equal(point.type, 'viewpoint');
    assert.equal(point.lat, 42.12);
    assert.equal(point.lng, -8.34);
    assert.equal(point.pendingShare, true);
    assert.equal(vm.runInContext("poiVisibleCategories.has('viewpoint')", context), true);
});

test('a point is not queued if the device cannot save it', async () => {
    const context = setupPois('[]');
    context.lastLat = 42.12;
    context.lastLon = -8.34;
    context.lastPositionAt = Date.now();
    context.currentPage = 0;
    context.modal = async () => 'Mirador de prueba';
    context.localStorage.setItem = () => { throw new Error('Storage full'); };
    await context.addPoi('viewpoint');
    assert.equal(vm.runInContext('savedFountains.length', context), 0);
    assert.equal(vm.runInContext('pendingSharedPoiCount()', context), 0);
});

test('a stale GPS position cannot be marked as a new point', async () => {
    const context = setupPois('[]');
    context.lastLat = 42.12;
    context.lastLon = -8.34;
    context.lastPositionAt = Date.now() - 61000;
    await context.addPoi('fountain');
    assert.equal(vm.runInContext('savedFountains.length', context), 0);
});

test('manual POI sync bypasses the automatic retry delay and uploads queued points', async () => {
    const context = setupPois();
    const calls = [];
    context.cloudApi = async (url, method = 'GET', body = null) => {
        calls.push({ url, method, body });
        if (method === 'POST') return { id: 'remote-1', owner: 'user-1' };
        return {
            items: [{
                id: 'remote-1',
                owner: 'user-1',
                clientId: '100-local',
                createdBy: 'Rider',
                type: 'bar',
                name: 'Bar local',
                lat: 11,
                lng: 104,
                created: new Date().toISOString(),
                updated: new Date().toISOString()
            }],
            totalPages: 1
        };
    };
    vm.runInContext('poiSyncRetryAfter = Date.now() + 60000', context);

    assert.equal(await context.syncSharedPois(), false);
    assert.equal(calls.length, 0);
    assert.equal(await context.syncSharedPois(true), true);
    assert.equal(calls.filter(call => call.method === 'POST').length, 1);
    assert.equal(vm.runInContext('savedFountains[0].remoteId', context), 'remote-1');
});

test('a rejected new category does not block uploading the following points', async () => {
    const points = [
        { id: 1, clientId: 'new-1', type: 'viewpoint', name: 'Mirador', lat: 42, lng: -8, pendingShare: true },
        { id: 2, clientId: 'old-2', type: 'bar', name: 'Bar', lat: 42, lng: -8, pendingShare: true }
    ];
    const context = setupPois(JSON.stringify(points));
    const uploaded = [];
    context.cloudApi = async (url, method = 'GET', body = null) => {
        if (method === 'POST') {
            uploaded.push(body.type);
            if (body.type === 'viewpoint') throw Object.assign(new Error('type: unsupported'), { status: 400 });
            return { id: 'remote-bar', owner: 'user-1' };
        }
        if (url.includes('perPage=1')) return { items: [] };
        return { items: [{ id: 'remote-bar', owner: 'user-1', createdBy: 'Rider', type: 'bar', name: 'Bar', lat: 42, lng: -8 }], totalPages: 1 };
    };
    assert.equal(await context.syncSharedPois(true), false);
    assert.deepEqual(uploaded, ['viewpoint', 'bar']);
    assert.equal(vm.runInContext('pendingSharedPoiCount()', context), 1);
    assert.match(context.poiSyncPendingMessage(), /viewpoint/);
    assert.equal(vm.runInContext("savedFountains.find(point => point.type === 'bar').remoteId", context), 'remote-bar');
});

test('failed POI sync retains points and reports the PocketBase error for retry', async () => {
    const context = setupPois();
    context.cloudApi = async () => {
        throw Object.assign(new Error('Forbidden'), { status: 403 });
    };

    assert.equal(await context.syncSharedPois(true), false);
    assert.equal(vm.runInContext('pendingSharedPoiCount()', context), 1);
    assert.match(context.poiSyncPendingMessage(), /Forbidden/);
});
