'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'community-segments.js'), 'utf8');

function segmentContext() {
    const context = vm.createContext({
        $: () => null,
        CommunityRouteGeometry: {
            recordLines: segment => segment.geometry,
            distanceToRoute: (_position, geometry) => geometry[0].distanceMeters,
            distance: () => 0
        }
    });
    vm.runInContext(source, context);
    return context;
}

function segment(title, routeTitle, distanceMeters) {
    return {
        title,
        expand: { route: { title: routeTitle, locality: 'Galicia' } },
        geometry: [{ distanceMeters }]
    };
}

test('community segments are ordered by distance and retain their route name', () => {
    const context = segmentContext();
    const ordered = context.communityPrepareHubSegments([
        segment('Bajada', 'Ruta del valle', 1800),
        segment('Subida', 'Ruta del monte', 450)
    ], [42.4, -8.6]);

    assert.deepEqual(Array.from(ordered, item => [
        item.title, item.communityRouteTitle, item.communityRouteLocation, item.communityProximityMeters
    ]), [
        ['Subida', 'Ruta del monte', 'Galicia', 450],
        ['Bajada', 'Ruta del valle', 'Galicia', 1800]
    ]);
});

test('community segments fall back to route order without a GPS position', () => {
    const context = segmentContext();
    const ordered = context.communityPrepareHubSegments([
        segment('A', 'Ruta del valle', 100),
        segment('B', 'Ruta del monte', 900)
    ], null);

    assert.deepEqual(Array.from(ordered, item => [item.communityRouteTitle, item.communityProximityMeters]), [
        ['Ruta del monte', null],
        ['Ruta del valle', null]
    ]);
});

test('community segment distance labels use meters nearby and kilometers farther away', () => {
    const context = segmentContext();
    assert.equal(context.communityHubSegmentDistanceLabel(850), '850 m');
    assert.equal(context.communityHubSegmentDistanceLabel(1250), '1.3 km');
    assert.equal(context.communityHubSegmentDistanceLabel(null), '');
});

test('automatic scan reports uncertified matches and sends no activity track data', async () => {
    const context = segmentContext();
    const segments = [
        { id: 'segment-1', title: 'Bajada', geometry: [{ segmentId: 'segment-1' }] },
        { id: 'segment-2', title: 'Subida', geometry: [{ segmentId: 'segment-2' }] },
        { id: 'segment-3', title: 'Llanura', geometry: [{ segmentId: 'segment-3' }] }
    ];
    const calls = [];
    const stored = new Map();
    const messages = [];
    context.Cloud = {
        uid: 'user-1',
        server: 'https://cloud.example',
        authGeneration: 7,
        nickname: 'Ciclista',
        loggedIn: () => true
    };
    context.navigator = { onLine: true };
    context.savedRoutes = [{
        id: 42,
        remoteId: 'private-route-42',
        remoteServer: 'https://cloud.example',
        remoteOwnerId: 'user-1',
        points: [[40, -3, 100, 1_800_000_000_000], [40, -2.99, 100, 1_800_000_001_000]],
        segmentTimes: { 'segment-1': 50, 'segment-2': 80, 'segment-3': 120 }
    }, {
        id: 43,
        remoteId: 'private-route-43',
        remoteServer: 'https://cloud.example',
        remoteOwnerId: 'user-1',
        kind: 'imported',
        points: [[40, -3, 100, 1_700_000_000_000], [40, -2.99, 100, 1_700_000_001_000]],
        segmentTimes: { 'segment-1': 10, 'segment-2': 10, 'segment-3': 10 }
    }];
    context.MTBCommunityPerformance = {
        matchActivity(activity, lines) {
            const elapsedSeconds = activity.segmentTimes[lines[0].segmentId];
            return { elapsedSeconds };
        }
    };
    context.communityRecordCollectionUrl = (collection, filter) =>
        `/api/collections/${collection}/records?filter=${encodeURIComponent(filter)}`;
    context.localStorage = {
        getItem: key => stored.get(key) || null,
        setItem: (key, value) => stored.set(key, value)
    };
    context.toast = message => messages.push(message);
    context.cloudApi = async (url, method, payload) => {
        calls.push({ url, method, payload });
        if (url.startsWith('/api/collections/community_segments/records')) {
            return { items: segments, totalPages: 1 };
        }
        if (!method && url.startsWith('/api/collections/community_segment_efforts/records')) {
            return {
                items: [{ id: 'effort-1', owner: 'user-1', segment: 'segment-1', alias: 'Ciclista', elapsedSeconds: 60 },
                    { id: 'effort-3', owner: 'user-1', segment: 'segment-3', alias: 'Ciclista', elapsedSeconds: 100 }],
                totalPages: 1
            };
        }
        if (method === 'POST') return {
            id: `effort-${payload.targetId}`,
            segment: payload.targetId,
            alias: 'Ciclista',
            elapsedSeconds: payload.targetId === 'segment-1' ? 50 : 80,
            verified: false
        };
        throw new Error(`Unexpected request: ${method || 'GET'} ${url}`);
    };

    await context.communityScanAutomaticSegmentEfforts();

    const writes = calls.filter(call => call.method === 'POST');
    assert.equal(writes.length, 2);
    assert.ok(writes.every(call => call.url === '/api/mtb/community/efforts'));
    const payloads = writes.map(call => JSON.parse(JSON.stringify(call.payload)))
        .sort((a, b) => a.targetId.localeCompare(b.targetId));
    assert.deepEqual(payloads, [
        { kind: 'segment', targetId: 'segment-1', clientId: 42 },
        { kind: 'segment', targetId: 'segment-2', clientId: 42 }
    ]);
    assert.ok(writes.every(call => !JSON.stringify(call.payload).includes('points')));
    assert.ok(messages.some(message => /no están certificadas.*no se publicarán en los rankings/.test(message)));
    assert.ok(messages.every(message => !/¡Nuevo récord!/.test(message)));
});

test('automatic scan submits synchronized non-record times for active duels', async () => {
    const context = segmentContext();
    const start = Date.parse('2026-11-15T08:30:00.000Z');
    const segment = { id: 'segment-1', title: 'Bajada', geometry: [{ segmentId: 'segment-1' }] };
    const calls = [];
    context.Cloud = {
        uid: 'user-1',
        groupCode: 'group-1',
        server: 'https://cloud.example',
        authGeneration: 7,
        nickname: 'Ciclista',
        loggedIn: () => true
    };
    context.navigator = { onLine: true };
    context.savedRoutes = [{
        id: 42,
        remoteId: 'private-route-42',
        remoteServer: 'https://cloud.example',
        remoteOwnerId: 'user-1',
        points: [[40, -3, 100, start], [40, -2.99, 100, start + 100_000]],
        segmentTimes: { 'segment-1': 90 }
    }];
    context.MTBCommunityPerformance = {
        matchActivity(activity, lines) {
            return { elapsedSeconds: activity.segmentTimes[lines[0].segmentId] };
        }
    };
    context.communityRecordCollectionUrl = (collection, filter) =>
        `/api/collections/${collection}/records?filter=${encodeURIComponent(filter)}`;
    context.localStorage = { getItem: () => null, setItem() {} };
    context.toast = () => {};
    context.cloudApi = async (url, method, payload) => {
        calls.push({ url, method, payload });
        if (url.startsWith('/api/collections/community_segment_efforts/records')) {
            return {
                items: [{ id: 'effort-1', owner: 'user-1', segment: 'segment-1', alias: 'Ciclista', elapsedSeconds: 60 }],
                totalPages: 1
            };
        }
        if (url === '/api/mtb/groups/duels') {
            return {
                duels: [{
                    id: 'duel-1',
                    segmentId: 'segment-1',
                    challengerId: 'user-1',
                    status: 'active',
                    startsAt: new Date(start - 1000).toISOString(),
                    endsAt: new Date(start + 7 * 86400000).toISOString()
                }]
            };
        }
        if (method === 'POST') return { id: 'effort-1', verified: false };
        throw new Error(`Unexpected request: ${method || 'GET'} ${url}`);
    };

    await context.communityScanAutomaticSegmentEfforts([segment]);

    const writes = calls.filter(call => call.method === 'POST');
    assert.equal(writes.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(writes[0].payload)), {
        kind: 'segment',
        targetId: 'segment-1',
        clientId: 42
    });
});

test('automatic scan is scheduled after routes are downloaded or synchronized', () => {
    const routeSync = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-routes-sync.js'), 'utf8');
    assert.match(routeSync, /if \(\(pulled > 0 \|\| pushed > 0\) && typeof communityScheduleAutomaticSegmentEffortScan === 'function'\)\s*\{\s*communityScheduleAutomaticSegmentEffortScan\(\);/);
});

test('automatic scan is scheduled after local route history is restored', () => {
    const cloud = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud.js'), 'utf8');
    assert.match(cloud, /savedRoutes = \(await DB\.all\(\)\)\.sort\(\(a, b\) => b\.id - a\.id\);\s*if \(typeof schedulePendingRouteElevationCorrections === 'function'\)\s*\{\s*void schedulePendingRouteElevationCorrections\(savedRoutes\);\s*\}\s*if \(typeof communityScheduleAutomaticSegmentEffortScan === 'function'\)\s*\{\s*communityScheduleAutomaticSegmentEffortScan\(\);/);
});

test('hub restarts its catalog load rather than mixing pages after a server change', async () => {
    const makeElement = () => ({
        children: [],
        listeners: {},
        classList: { add() {}, remove() {} },
        append(...elements) { this.children.push(...elements); },
        appendChild(element) { this.children.push(element); return element; },
        replaceChildren(...elements) { this.children = elements; },
        setAttribute() {},
        addEventListener(type, callback) { this.listeners[type] = callback; }
    });
    const elements = new Map([
        ['community-hub-segment-list', makeElement()],
        ['community-hub-segments-status', makeElement()],
        ['community-hub-segments-refresh', makeElement()]
    ]);
    let firstResponse;
    let calls = 0;
    let selectedSegment = null;
    const context = vm.createContext({
        $: id => elements.get(id) || null,
        document: {
            createElement: makeElement,
            createDocumentFragment: makeElement
        },
        Cloud: { server: 'https://server-a.example', uid: 'user-1', nickname: 'Rider' },
        navigator: { onLine: true },
        lastLat: null,
        lastLon: null,
        openCommunitySegmentMap: segment => { selectedSegment = segment; },
        requestCurrentGpsFix() {},
        CommunityRouteGeometry: {
            recordLines: segment => segment.geometry,
            distanceToRoute: (_position, geometry) => geometry[0].distanceMeters,
            distance: () => 0
        }
    });
    vm.runInContext(source, context);
    context.communityLoadHubSegmentRankings = () => {};
    context.communityScheduleAutomaticSegmentEffortScan = () => {};
    context.cloudApi = () => {
        calls++;
        if (calls === 1) return new Promise(resolve => { firstResponse = resolve; });
        return Promise.resolve({
            items: [segment('Actual', 'Ruta actual', 300)],
            totalPages: 1
        });
    };

    const oldLoad = context.communityLoadHubSegments();
    context.Cloud.server = 'https://server-b.example';
    firstResponse({
        items: [segment('Obsoleto', 'Ruta anterior', 100)],
        totalPages: 2
    });
    await oldLoad;
    await new Promise(resolve => setImmediate(resolve));

    assert.ok(calls >= 2);
    assert.match(elements.get('community-hub-segments-status').textContent, /^1 segmentos/);
    const list = elements.get('community-hub-segment-list');
    assert.equal(list.children[0].children.length, 1);
    const findMapButton = node => {
        if (node.className === 'community-hub-segment-title-button') return node;
        for (const child of node.children || []) {
            const found = findMapButton(child);
            if (found) return found;
        }
        return null;
    };
    const mapButton = findMapButton(list);
    assert.ok(mapButton);
    assert.equal(mapButton.textContent, 'Actual');
    mapButton.listeners.click();
    assert.equal(selectedSegment && selectedSegment.title, 'Actual');
});
