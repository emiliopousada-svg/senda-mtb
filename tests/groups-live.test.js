'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function element() {
    const node = {
        children: [],
        listeners: {},
        dataset: {},
        style: {},
        classList: { toggle() {} },
        addEventListener(name, callback) { this.listeners[name] = callback; },
        append(...children) { this.children.push(...children); },
        appendChild(child) { this.children.push(child); },
        setAttribute() {}
    };
    Object.defineProperty(node, 'textContent', {
        get() { return this._textContent || ''; },
        set(value) {
            this._textContent = String(value);
            this.children = [];
        }
    });
    return node;
}

function groupsContext() {
    const elements = new Map();
    const storage = new Map();
    let context;
    const cloud = {
        uid: 'current-user',
        server: 'https://example.test',
        groupCode: 'group-1',
        nickname: 'Rider',
        authGeneration: 1,
        loggedIn() { return true; },
        invalidateProfileReads() {},
        setSession() {},
        async refreshSession() {
            const result = await context.cloudApi('/api/mtb/auth/session');
            return result ? result.record : null;
        }
    };
    context = vm.createContext({
        Cloud: cloud,
        navigator: { onLine: true },
        document: {
            visibilityState: 'visible',
            createElement: element,
            addEventListener() {}
        },
        window: { addEventListener() {} },
        $: id => {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        },
        console: { warn() {} },
        map: null,
        Date,
        setTimeout() { return 1; },
        clearTimeout() {},
        setInterval() { return 1; },
        clearInterval() {},
        localStorage: {
            getItem(key) { return storage.has(key) ? storage.get(key) : null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'groups.js'), 'utf8'),
        context
    );
    vm.runInContext('groupJoined = true; groupSyncAvailable = true;', context);
    return { context, elements, cloud, storage };
}

function prepareGroupRestore(context, cloud, { onDelete } = {}) {
    context.syncPendingGroupRankingDeletes = async () => true;
    context.loadMyGroup = async () => {};
    context.startFriendsTimer = () => {};
    context.cloudApi = async (path, method) => {
        if (path === '/api/mtb/auth/session') {
            return { record: { id: cloud.uid, groupCode: cloud.groupCode } };
        }
        if (path.startsWith('/api/collections/live_locations/records?')) {
            return { items: [{ id: 'own-live-location' }] };
        }
        if (method === 'DELETE') return onDelete ? onDelete() : null;
        throw new Error(`Unexpected request: ${method || 'GET'} ${path}`);
    };
}

test('friends without an uploaded avatar use the app icon', () => {
    const { context } = groupsContext();

    assert.equal(context.friendAvatarUrl({ owner: 'friend-1', publicAvatar: '' }), 'icon-512.png');
    assert.equal(
        context.friendAvatarUrl({ owner: 'friend-1', publicAvatar: 'avatar.jpg' }),
        'https://example.test/api/files/users/friend-1/avatar.jpg?thumb=96x96'
    );
    assert.equal(
        context.friendAvatarUrl({ owner: 'friend-1', avatar: 'private.jpg' }),
        'icon-512.png'
    );
});

test('group live-location cadence accepts only the 30 and 60 second privacy options', () => {
    const { context } = groupsContext();

    assert.equal(context.groupLiveLocationIntervalMs(), 30000);
    context.safetyGroupTrackingIntervalMs = () => 60000;
    assert.equal(context.groupLiveLocationIntervalMs(), 60000);
    context.safetyGroupTrackingIntervalMs = () => 120000;
    assert.equal(context.groupLiveLocationIntervalMs(), 30000);
});

test('pending live locations are stored separately for identical user IDs on different servers', async () => {
    const { context, cloud } = groupsContext();
    const records = new Map();
    context.DB = {
        kvGet: async key => records.get(key),
        kvSet: async (key, value) => records.set(key, { ...value }),
        kvDel: async key => records.delete(key)
    };
    context.lastLat = 40;
    context.lastLon = -3;
    context.lastAccuracy = 12;

    context.updatePendingLiveLocation('Rider');
    await context.persistPendingLiveLocation();
    const firstKey = `pendingLiveLocation:${encodeURIComponent(JSON.stringify([cloud.server, cloud.uid]))}`;
    assert.equal(records.get(firstKey).server, cloud.server);

    cloud.server = 'https://other.example';
    await context.loadPendingLiveLocation();
    assert.equal(vm.runInContext('pendingLiveLocation', context), null);
    context.updatePendingLiveLocation('Rider');
    await context.persistPendingLiveLocation();

    const secondKey = `pendingLiveLocation:${encodeURIComponent(JSON.stringify([cloud.server, cloud.uid]))}`;
    assert.notEqual(firstKey, secondKey);
    assert.equal(records.has(firstKey), true);
    assert.equal(records.get(secondKey).server, cloud.server);
});

test('live sharing is active only with a recent confirmed send and current GPS', () => {
    const { context } = groupsContext();
    context.recordingLiveLocationAllowed = () => true;
    context.isRecording = true;
    context.isPaused = false;
    context.lastPositionAt = Date.now();
    assert.equal(context.groupLiveSharingState(), 'pending');
    vm.runInContext('liveLocationConfirmedAt = Date.now(); liveLocationConfirmedKey = liveLocationIdentityKey()', context);
    assert.equal(context.groupLiveSharingState(), 'active');
    context.navigator.onLine = false;
    assert.equal(context.groupLiveSharingState(), 'pending');
    context.navigator.onLine = true;
    context.lastPositionAt = Date.now() - 120000;
    assert.equal(context.groupLiveSharingState(), 'pending');
    context.isPaused = true;
    assert.equal(context.groupLiveSharingState(), 'off');
});

test('a failed live-location refresh removes stale friends from the avatar roster', async () => {
    const { context, elements } = groupsContext();
    context.renderFriends([{
        id: 'old-record',
        owner: 'friend',
        groupCode: 'group-1',
        name: 'Friend',
        lat: 11,
        lon: 104,
        updated: new Date().toISOString()
    }]);
    assert.equal(elements.get('friends-group-status').children.length, 1);

    context.cloudApi = async url => {
        if (url.includes('/api/mtb/auth/session')) {
            return { record: { groupCode: 'group-1' } };
        }
        throw Object.assign(new Error('server unavailable'), { status: 500 });
    };
    await context.refreshFriends();

    assert.equal(elements.get('friends-group-status').children.length, 0);
    assert.match(elements.get('friends-group-status').textContent, /No se pudo verificar/);
});

test('live-location rendering trusts server freshness instead of the device clock', () => {
    const { context, elements } = groupsContext();
    context.renderFriends([
        {
            id: 'server-fresh-old-clock',
            owner: 'friend-old-clock',
            groupCode: 'group-1',
            name: 'Friend',
            lat: 11,
            lon: 104,
            updated: new Date(Date.now() - 180000).toISOString()
        },
        {
            id: 'server-fresh-future-clock',
            owner: 'friend-future-clock',
            groupCode: 'group-1',
            name: 'Friend',
            lat: 12,
            lon: 104,
            updated: new Date(Date.now() + 180000).toISOString()
        }
    ]);
    assert.equal(elements.get('friends-group-status').children.length, 2);
});

test('live-location refresh does not fall back to direct collection reads when the secure endpoint is unavailable', async () => {
    const { context, elements } = groupsContext();
    const requests = [];
    context.cloudApi = async url => {
        requests.push(url);
        if (url === '/api/mtb/auth/session') {
            return { record: { groupCode: 'group-1' } };
        }
        if (url === '/api/mtb/groups/my') return { activeGroupId: 'group-1' };
        throw Object.assign(new Error('not found'), { status: 404 });
    };

    await context.refreshFriends();

    assert.deepEqual(requests, [
        '/api/mtb/auth/session',
        '/api/mtb/groups/my',
        '/api/mtb/groups/live'
    ]);
    assert.match(elements.get('friends-group-status').textContent, /No se pudo verificar/);
});

test('a session refresh that clears the group revokes access in the same live refresh', async () => {
    const { context, cloud, storage } = groupsContext();
    let removed = 0;
    let reloaded = 0;
    let rendered = 0;
    let notified = '';
    context.removeMyLiveLocation = async () => { removed++; };
    context.loadMyGroup = async () => { reloaded++; };
    context.renderFriends = () => { rendered++; };
    context.toast = message => { notified = message; };
    cloud.refreshSession = async () => {
        cloud.groupCode = '';
        return { id: cloud.uid, groupCode: '' };
    };
    vm.runInContext('lastGroupAuthRefreshAt = 0;', context);

    await context.refreshFriends();

    assert.equal(vm.runInContext('groupJoined', context), false);
    assert.equal(removed, 1);
    assert.equal(reloaded, 1);
    assert.equal(rendered, 1);
    assert.equal(storage.has('mtb_pro_group_joined'), false);
    assert.match(notified, /revocado tu acceso/);
});

test('a revoked group stays disconnected when reloading the group fails', async () => {
    const { context, elements, cloud } = groupsContext();
    context.removeMyLiveLocation = async () => {};
    context.loadMyGroup = async () => { throw new Error('server unavailable'); };
    context.renderFriends = () => {};
    context.toast = () => {};
    cloud.refreshSession = async () => {
        cloud.groupCode = '';
        return { id: cloud.uid, groupCode: '' };
    };
    vm.runInContext('lastGroupAuthRefreshAt = 0;', context);

    await context.refreshFriends();

    assert.equal(elements.get('group-setup').style.display, 'block');
    assert.equal(elements.get('group-connected').style.display, 'none');
    assert.equal(vm.runInContext('groupJoined', context), false);
});

for (const [changedIdentity, changeIdentity] of [
    ['server', (cloud) => { cloud.server = 'https://other.example'; }],
    ['user', (cloud) => { cloud.uid = 'other-user'; }],
    ['auth generation', (cloud) => { cloud.authGeneration++; }]
]) {
    test(`a session refresh for a different ${changedIdentity} is ignored`, async () => {
        const { context, cloud } = groupsContext();
        let resolveRefresh;
        let removed = 0;
        context.removeMyLiveLocation = async () => { removed++; };
        cloud.refreshSession = () => new Promise(resolve => { resolveRefresh = resolve; });
        vm.runInContext('lastGroupAuthRefreshAt = 0;', context);

        const refreshing = context.refreshFriends();
        await Promise.resolve();
        changeIdentity(cloud);
        resolveRefresh({ id: cloud.uid, groupCode: '' });
        await refreshing;

        assert.equal(removed, 0);
        assert.equal(vm.runInContext('groupJoined', context), true);
    });
}

test('clicking a live friend avatar opens that friend position on the map', () => {
    const { context, elements } = groupsContext();
    let selectedPage = -1;
    let mapPosition = null;
    let openedPopup = false;
    context.goToPage = page => { selectedPage = page; };
    context.markerMock = { openPopup() { openedPopup = true; } };
    vm.runInContext('friendMarkersContext = liveLocationContextKey()', context);
    vm.runInContext("friendMarkers.set('friend-record', markerMock)", context);

    context.renderFriends([{
        id: 'friend-record',
        owner: 'friend',
        groupCode: 'group-1',
        nickname: 'Friend',
        lat: 11,
        lon: 104,
        updated: new Date().toISOString()
    }]);

    context.map = {
        getZoom() { return 14; },
        setView(position, zoom) { mapPosition = { position: JSON.stringify(position), zoom }; }
    };
    const avatar = elements.get('friends-group-status').children[0].children[1];
    avatar.listeners.click();

    assert.equal(selectedPage, 0);
    assert.equal(mapPosition.position, '[11,104]');
    assert.equal(mapPosition.zoom, 16);
    assert.equal(openedPopup, true);
});

test('a session opt-out prevents live-location publishing and retries', async () => {
    const { context } = groupsContext();
    let apiCalls = 0;
    context.recordingLiveLocationAllowed = () => false;
    context.isRecording = true;
    context.isPaused = false;
    context.lastLat = 40;
    context.lastLon = -3;
    context.lastPositionAt = Date.now();
    context.lastAccuracy = 5;
    context.cloudApi = async () => {
        apiCalls += 1;
        throw new Error('A disabled share should not reach PocketBase.');
    };

    await context.publishMyLocation(true);
    await context.retryPendingLiveLocation();

    assert.equal(apiCalls, 0);
});

test('live-location publishing fails closed without an active per-activity opt-in', async () => {
    const { context } = groupsContext();
    let apiCalls = 0;
    context.isRecording = true;
    context.isPaused = false;
    context.lastLat = 40;
    context.lastLon = -3;
    context.lastPositionAt = Date.now();
    context.lastAccuracy = 5;
    context.cloudApi = async () => { apiCalls++; };

    await context.publishMyLocation(true);

    assert.equal(apiCalls, 0);
});

test('per-activity live-location opt-in publishes only the selected active group', async () => {
    const { context, elements } = groupsContext();
    const writes = [];
    context.recordingLiveLocationAllowed = () => true;
    context.MAX_ACC_M = 100;
    context.isRecording = true;
    context.isPaused = false;
    context.lastLat = 40;
    context.lastLon = -3;
    context.lastPositionAt = Date.now();
    context.lastAccuracy = 5;
    context.DB = {
        async kvGet() { return null; },
        async kvDel() {},
        async kvSet() {}
    };
    context.refreshFriends = () => {};
    context.cloudApi = async (url, method, payload) => {
        if (method === 'POST') writes.push({ url, payload });
        if (method === 'POST') return { id: 'location-1' };
        if (url.includes('/api/collections/live_locations/records?')) return { items: [] };
        throw new Error(`Unexpected request: ${url}`);
    };

    context.updateGroupLiveSharingIndicator();
    assert.equal(elements.get('btn-start').dataset.groupSharing, 'pending');
    assert.equal(elements.get('map-panel-toggle').dataset.groupSharing, 'pending');
    await context.publishMyLocation(true);

    assert.equal(writes.length, 1);
    assert.match(writes[0].url, /\/api\/collections\/live_locations\/records$/);
    assert.equal(writes[0].payload.groupCode, 'group-1');
    assert.equal(writes[0].payload.lat, 40);
    assert.equal(writes[0].payload.lon, -3);
    assert.equal(elements.get('btn-start').dataset.groupSharing, 'active');
    assert.equal(elements.get('map-panel-toggle').dataset.groupSharing, 'active');

    context.cloudApi = async () => { throw Object.assign(new Error('offline'), { retryable: true }); };
    await context.publishMyLocation(true);
    assert.equal(elements.get('btn-start').dataset.groupSharing, 'pending');
    assert.equal(elements.get('map-panel-toggle').dataset.groupSharing, 'pending');
});

test('live-location publishing refreshes an expired session and retries once', async () => {
    const { context, cloud } = groupsContext();
    const requests = [];
    let refreshes = 0;
    context.recordingLiveLocationAllowed = () => true;
    context.MAX_ACC_M = 100;
    context.isRecording = true;
    context.isPaused = false;
    context.lastLat = 40;
    context.lastLon = -3;
    context.lastPositionAt = Date.now();
    context.lastAccuracy = 5;
    context.DB = {
        async kvGet() { return null; },
        async kvDel() {},
        async kvSet() {}
    };
    context.refreshFriends = () => {};
    cloud.refreshSession = async () => {
        refreshes++;
        return { id: cloud.uid, groupCode: cloud.groupCode };
    };
    context.cloudApi = async (url, method = 'GET', payload) => {
        requests.push({ url, method, payload });
        if (requests.length === 1) throw Object.assign(new Error('expired'), { status: 401 });
        if (method === 'GET') return { items: [] };
        if (method === 'POST') return { id: 'location-1' };
        throw new Error(`Unexpected request: ${method} ${url}`);
    };

    await context.publishMyLocation(true);

    assert.equal(refreshes, 1);
    assert.equal(requests.filter(request => request.method === 'POST').length, 1);
    assert.equal(vm.runInContext('liveLocationRetryBlockedKey', context), '');
});

test('live-location publishing blocks retries only when session refresh fails', async () => {
    const { context, cloud } = groupsContext();
    context.recordingLiveLocationAllowed = () => true;
    context.MAX_ACC_M = 100;
    context.isRecording = true;
    context.isPaused = false;
    context.lastLat = 40;
    context.lastLon = -3;
    context.lastPositionAt = Date.now();
    context.lastAccuracy = 5;
    context.DB = {
        async kvGet() { return null; },
        async kvDel() {},
        async kvSet() {}
    };
    context.cloudApi = async () => {
        throw Object.assign(new Error('expired'), { status: 401 });
    };
    cloud.refreshSession = async () => null;

    await context.publishMyLocation(true);

    assert.equal(
        vm.runInContext('liveLocationRetryBlockedKey', context),
        context.liveLocationIdentityKey()
    );
});

test('removing live location waits for an in-flight publish before deleting the final record', async () => {
    const { context } = groupsContext();
    let finishPost;
    let serverHasLocation = false;
    let deleteCount = 0;
    context.recordingLiveLocationAllowed = () => true;
    context.MAX_ACC_M = 100;
    context.isRecording = true;
    context.isPaused = false;
    context.lastLat = 40;
    context.lastLon = -3;
    context.lastPositionAt = Date.now();
    context.lastAccuracy = 5;
    context.DB = {
        async kvGet() { return null; },
        async kvDel() {},
        async kvSet() {}
    };
    context.refreshFriends = () => {};
    context.cloudApi = async (url, method = 'GET') => {
        if (method === 'GET' && url.includes('/api/collections/live_locations/records?')) {
            return { items: serverHasLocation ? [{ id: 'location-1' }] : [] };
        }
        if (method === 'POST') {
            return new Promise(resolve => {
                finishPost = () => {
                    serverHasLocation = true;
                    resolve({ id: 'location-1' });
                };
            });
        }
        if (method === 'DELETE') {
            deleteCount++;
            serverHasLocation = false;
            return {};
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
    };

    const publishing = context.publishMyLocation(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof finishPost, 'function');

    context.isPaused = true;
    let removed = false;
    const removing = context.removeMyLiveLocation({ waitForPendingPush: true })
        .then(result => { removed = result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(removed, false);
    assert.equal(deleteCount, 0);

    finishPost();
    await Promise.all([publishing, removing]);

    assert.equal(removed, true);
    assert.equal(deleteCount, 1);
    assert.equal(serverHasLocation, false);
});

test('stopping location sharing finds and removes a server record after app restart', async () => {
    const { context } = groupsContext();
    const requests = [];
    context.DB = {
        async kvDel() {},
        async kvGet() { return null; },
        async kvSet() {}
    };
    context.cloudApi = async (url, method = 'GET') => {
        requests.push({ url, method });
        if (url.includes('/api/collections/live_locations/records?')) {
            return { items: [{ id: 'old-location' }] };
        }
        if (method === 'DELETE') return {};
        throw new Error(`Unexpected request: ${url}`);
    };

    assert.equal(await context.removeMyLiveLocation(), true);
    assert.equal(requests.length, 2);
    assert.match(requests[0].url, /owner%20%3D%20%22current-user%22/);
    assert.equal(requests[1].url, '/api/collections/live_locations/records/old-location');
    assert.equal(requests[1].method, 'DELETE');
});

test('selecting a group stops before changing pending state when the account changes', async () => {
    const { context, cloud, storage } = groupsContext();
    context.removeMyLiveLocation = async () => {};
    const pendingKey = `mtb_pro_pending_group_leave_${encodeURIComponent(cloud.server)}_user-b`;
    storage.set(pendingKey, JSON.stringify({ groupId: 'group-2' }));
    context.cloudApi = async path => {
        if (path === '/api/mtb/groups/select') {
            cloud.uid = 'user-b';
            cloud.authGeneration++;
            return {};
        }
        throw new Error(`Unexpected request: ${path}`);
    };

    await context.selectGroup('group-2');

    assert.equal(storage.get(pendingKey), JSON.stringify({ groupId: 'group-2' }));
});

test('a session change queues a fresh group restoration after an older one finishes', async () => {
    const { context, cloud } = groupsContext();
    vm.runInContext('groupJoined = false;', context);
    let resolveOldSession;
    let signalOldSessionStarted;
    let refreshCount = 0;
    let groupLoadCount = 0;
    const oldSessionStarted = new Promise(resolve => { signalOldSessionStarted = resolve; });
    context.cloudApi = async path => {
        if (path === '/api/mtb/auth/session') {
            refreshCount++;
            if (refreshCount === 1) {
                signalOldSessionStarted();
                return new Promise(resolve => { resolveOldSession = resolve; });
            }
            return { record: { id: 'user-b', groupCode: '' } };
        }
        throw new Error(`Unexpected request: ${path}`);
    };
    context.syncPendingGroupRankingDeletes = async () => true;
    context.loadMyGroup = async () => { groupLoadCount++; };

    const oldRestore = context.restoreGroup();
    await oldSessionStarted;
    cloud.uid = 'user-b';
    cloud.authGeneration++;
    await context.restoreGroup();
    resolveOldSession({ record: { id: 'user-a', groupCode: '' } });
    await oldRestore;
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(refreshCount, 2);
    assert.equal(groupLoadCount, 1);
});

test('a concurrent profile refresh reconciles a newly selected group', async () => {
    const { context, cloud } = groupsContext();
    let refreshCount = 0;
    let groupLoadCount = 0;
    context.removeMyLiveLocation = async () => {};
    context.cloudApi = async path => {
        if (path === '/api/mtb/groups/select') return {};
        throw new Error(`Unexpected request: ${path}`);
    };
    cloud.refreshSession = async () => {
        refreshCount++;
        return refreshCount === 1 ? null : { id: cloud.uid, groupCode: 'group-2' };
    };
    context.syncPendingGroupRankingDeletes = async () => true;
    context.loadMyGroup = async () => { groupLoadCount++; };
    context.refreshFriends = async () => {};
    context.startFriendsTimer = () => {};

    await context.selectGroup('group-2');

    assert.equal(refreshCount, 2);
    assert.equal(groupLoadCount, 1);
});

test('restoring a paused group keeps the friends rendered before own-location cleanup', async () => {
    const { context, cloud } = groupsContext();
    const friend = { id: 'friend-1', owner: 'friend-user', groupCode: 'group-1', lat: 42, lon: -8 };
    const rendered = [];
    const warnings = [];
    context.console = { warn(...args) { warnings.push(args); } };
    context.isRecording = false;
    context.isPaused = false;
    context.renderFriends = items => { rendered.push(items); };
    context.refreshFriends = async () => context.renderFriends([friend]);
    context.clearPendingLiveLocation = async () => {};
    prepareGroupRestore(context, cloud);

    assert.equal(await context.restoreGroup(), true, warnings.flat().join(' '));
    assert.equal(rendered.length, 1);
    assert.deepEqual(rendered[0], [friend]);
});

test('group restore republishes location if recording resumes during cleanup', async () => {
    const { context, cloud } = groupsContext();
    const calls = [];
    const publishes = [];
    let resolvePendingPush;
    context.isRecording = true;
    context.isPaused = true;
    context.clearPendingLiveLocation = async () => {};
    context.refreshFriends = async () => {};
    context.pendingPush = new Promise(resolve => { resolvePendingPush = resolve; });
    context.pendingPush = context.pendingPush.finally(() => {
        vm.runInContext('livePushPromise = null;', context);
        calls.push('publish-finished');
    });
    vm.runInContext('livePushPromise = pendingPush;', context);
    context.publishMyLocation = async force => { publishes.push(force); calls.push('republish'); };
    prepareGroupRestore(context, cloud, {
        onDelete() {
            calls.push('delete');
            context.isPaused = false;
            return null;
        }
    });

    const restoring = context.restoreGroup();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.includes('delete'), false);
    context.isPaused = false;
    resolvePendingPush();
    assert.equal(await restoring, true);
    assert.deepEqual(publishes, [true]);
    assert.deepEqual(calls, ['publish-finished', 'delete', 'republish']);
});

test('group restore reports an unsuccessful live-location removal', async () => {
    const { context, cloud, elements } = groupsContext();
    context.isRecording = false;
    context.isPaused = false;
    context.clearPendingLiveLocation = async () => {};
    context.refreshFriends = async () => {};
    prepareGroupRestore(context, cloud, {
        onDelete() { throw new Error('delete failed'); }
    });

    assert.equal(await context.restoreGroup(), false);
    assert.match(elements.get('group-status').textContent, /No se pudo retirar la última posición/);
});
