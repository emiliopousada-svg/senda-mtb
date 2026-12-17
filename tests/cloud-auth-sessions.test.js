'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const cloudSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud.js'), 'utf8');
const cloudApiSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-api.js'), 'utf8');
const routeSyncSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-routes-sync.js'), 'utf8');

function sourceBetween(startMarker, endMarker, source = cloudSource) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start);
    assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
    assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
    return source.slice(start, end);
}

function sourceFrom(startMarker, source) {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
    return source.slice(start);
}

function loadCloudApi(context) {
    vm.runInContext(cloudApiSource, context);
}

function sessionToken(expiresAt) {
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor(expiresAt / 1000) })).toString('base64url');
    return `header.${payload}.signature`;
}

function cloudContext(cloudApi = async () => ({ record: { id: 'user-1' } }), storage = {}) {
    const values = storage.values || new Map([['mtb_pro_server', 'https://server.example']]);
    const sessionValues = storage.sessionValues || new Map();
    const context = vm.createContext({
        APP_CONFIG: storage.appConfig || {},
        DEFAULT_CLOUD_SERVER: 'https://server.example',
        ROUTE_NICKNAME_LIMIT: 32,
        TextDecoder,
        Uint8Array,
        atob: value => Buffer.from(value, 'base64').toString('binary'),
        cancelCloudSyncRetry() {},
        cancelCloudPreferencesSync() {},
        cloudApi,
        dashboardUpdateGreeting() {},
        localStorage: {
            getItem(key) { return values.get(key) || null; },
            setItem(key, value) { values.set(key, String(value)); },
            removeItem(key) { values.delete(key); }
        },
        sessionStorage: {
            getItem(key) { return sessionValues.get(key) || null; },
            setItem(key, value) { sessionValues.set(key, String(value)); },
            removeItem(key) { sessionValues.delete(key); }
        },
        normalizeServer(value) { return new URL(value).origin; },
        navigator: { onLine: true },
        renderAccountAvatar() {},
        resetAccountProfileCache() {},
        setTimeout() { return 1; },
        clearTimeout() {}
    });
    const start = cloudSource.indexOf('const Cloud = {');
    const end = cloudSource.indexOf('\n};', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(`${cloudSource.slice(start, end + 3)}\nglobalThis.Cloud = Cloud;`, context);
    return { context, values, sessionValues };
}

function routeSyncContext({
    routes = [],
    remote = [],
    deleteRoute,
    moveRouteToTrash,
    putLocal,
    fetchRemoteRoutes,
    cloudApi,
    pendingDeleteReadError,
    pendingDeletes = [],
    remoteDeletionConfirmed = true,
    remoteTrackData = [[0, 0], [1, 1]]
} = {}) {
    const accountOwnerIdentity = JSON.stringify(['https://server.example', 'user-a']);
    routes.forEach(route => {
        if (!route.accountOwnerIdentity && !route.garageOwnerIdentity
            && !(route.remoteOwnerId && route.remoteServer)) {
            route.accountOwnerIdentity = accountOwnerIdentity;
        }
    });
    let downloadedTrackCount = 0;
    const toasts = [];
    const remoteDeletionDialogs = [];
    const downloads = [];
    const localStorageValues = new Map();
    const pendingDeleteValues = Array.from(pendingDeletes);
    const cloud = {
        active: true,
        uid: 'user-a',
        server: 'https://server.example',
        nickname: 'Rider',
        groupCode: '',
        authGeneration: 1,
        loggedIn() { return this.active; },
        async refreshSession() { return { id: this.uid }; }
    };
    const context = vm.createContext({
        ACTIVITY_TYPES: { mtb: 'MTB' },
        AbortController,
        CLOUD_SYNC_RETRY_INITIAL_MS: 5000,
        Cloud: cloud,
        DB: {
            async kvGet(key) {
                if (pendingDeleteReadError) throw pendingDeleteReadError;
                return key === 'pendingDeletes' ? pendingDeleteValues.slice() : null;
            },
            async kvSet(key, value) {
                if (key === 'pendingDeletes') {
                    pendingDeleteValues.splice(0, pendingDeleteValues.length, ...value);
                }
            },
            async kvUpdate(key, update) {
                if (key !== 'pendingDeletes') throw new Error(`unexpected key: ${key}`);
                const value = update(pendingDeleteValues.slice());
                pendingDeleteValues.splice(0, pendingDeleteValues.length, ...value);
                return pendingDeleteValues.slice();
            },
            async deleteRoute(...args) {
                if (deleteRoute) return deleteRoute(...args);
            },
            async moveRouteToTrash(...args) {
                if (moveRouteToTrash) return moveRouteToTrash(...args);
                if (deleteRoute) await deleteRoute(args[0], null, args[2]);
                return true;
            }
        },
        FormData,
        ROUTE_FULL_AUDIT_INTERVAL_MS: 24 * 60 * 60 * 1000,
        ROUTE_NICKNAME_LIMIT: 32,
        clearCloudSyncRetryTimer() {},
        resetCloudSyncRetryDelay() {},
        getCloudSyncRetryGeneration() { return 0; },
        cloudSyncStorageKey(name) { return `sync-state-${name}`; },
        newestRemoteUpdate() { return '2026-11-26T19:00:00.000Z'; },
        cloudApi: cloudApi || (async () => ({ token: 'file-token' })),
        fetch: async () => {
            downloadedTrackCount++;
            return {
                ok: true,
                async text() { return JSON.stringify(remoteTrackData); }
            };
        },
        fetchRemoteRoutes: fetchRemoteRoutes || (async () => ({ records: remote, fullAudit: true })),
        garageRoutesChanged() { return true; },
        isRetryableCloudStatus: () => false,
        localStorage: {
            getItem(key) { return localStorageValues.get(key) || null; },
            setItem(key, value) { localStorageValues.set(key, String(value)); },
            removeItem(key) { localStorageValues.delete(key); }
        },
        navigator: { onLine: true },
        normalizeRemoteTrack: () => [[0, 0], [1, 1]],
        routeDataFromSync(trackData) {
            const points = Array.isArray(trackData) ? trackData : trackData && trackData.points;
            if (!Array.isArray(points)) return null;
            const hasPrivateMetadata = Boolean(trackData && !Array.isArray(trackData) && trackData.format === 2);
            return {
                points,
                hasPrivateMetadata,
                activityType: hasPrivateMetadata && Object.prototype.hasOwnProperty.call(
                    context.ACTIVITY_TYPES, trackData.activityType
                ) ? trackData.activityType : null,
                description: hasPrivateMetadata ? trackData.description : null,
                pois: hasPrivateMetadata ? trackData.pois : null
            };
        },
        routeForm: route => route,
        renderAccount() {},
        renderAccountProfile() {},
        renderSavedRoutes() {},
        refreshStats() {},
        setTimeout,
        clearTimeout,
        syncPendingGroupRankingDeletes: async () => true,
        toast(message) { toasts.push(message); },
        activityTypeForRoute: route => route.activityType,
        modal: async options => {
            remoteDeletionDialogs.push(options);
            return typeof remoteDeletionConfirmed === 'function'
                ? remoteDeletionConfirmed(options)
                : remoteDeletionConfirmed;
        },
        routesToGpx(routes) { return routes.map(route => route.name).join('|'); },
        async download(...args) { downloads.push(args); },
        activityTypeFromName: () => null,
        $: () => ({ textContent: '' }),
        console: { warn() {} },
        async putLocal(route) {
            if (putLocal) return putLocal(route);
        }
    });
    vm.runInContext(
        `let savedRoutes = [];
        let syncing = false, syncQueued = false, syncQueuedManual = false;
        let syncQueuedUid = '', syncQueuedServer = '', syncQueuedAuthGeneration = -1;
        let cloudSyncRetryDelayMs = CLOUD_SYNC_RETRY_INITIAL_MS;
        let cloudSyncRetryGeneration = 0;
        globalThis.setSavedRoutes = routes => { savedRoutes = routes; };
        globalThis.getSavedRoutes = () => savedRoutes.slice();
        ${sourceBetween('function routeBelongsToGarageAccount(', '\nfunction cloudSyncStorageKey', routeSyncSource)}
        ${sourceBetween('async function flushPendingDeletes(', '\nlet syncing =', routeSyncSource)}
        ${sourceFrom('async function syncRoutes(', routeSyncSource)}
        globalThis.syncRoutes = syncRoutes;`,
        context
    );
    context.setSavedRoutes(routes);
    return {
        context,
        cloud,
        getDownloadedTrackCount: () => downloadedTrackCount,
        toasts,
        remoteDeletionDialogs,
        downloads,
        localStorageValues,
        pendingDeleteValues
    };
}

function passwordResetContext({ online = true, cloudApi = async () => ({}) } = {}) {
    const values = new Map([
        ['acc-email', 'rider@example.com'],
        ['acc-password-reset-new', ''],
        ['acc-password-reset-confirmation', '']
    ]);
    const elements = new Map();
    const listeners = new Map();
    for (const id of [
        'acc-email',
        'acc-password-reset-request-status',
        'acc-password-reset-request',
        'acc-password-reset-confirm-status',
        'acc-password-reset-submit',
        'acc-password-reset-confirm',
        'acc-password-reset-new',
        'acc-password-reset-confirmation',
        'acc-password-reset-back',
        'acc-form',
        'acc-otp-panel',
        'acc-logged',
        'acc-nickname-setup',
        'acc-ready',
        'acc-account-nickname',
        'acc-nickname-summary',
        'acc-status'
    ]) {
        elements.set(id, {
            value: values.get(id) || '',
            hidden: id === 'acc-password-reset-confirm',
            disabled: false,
            textContent: '',
            style: { display: '' },
            checkValidity() { return true; },
            focus() {},
            addEventListener(type, callback) { listeners.set(`${id}:${type}`, callback); }
        });
    }
    const calls = [];
    const replacedUrls = [];
    const visitedPages = [];
    const context = vm.createContext({
        Cloud: {
            server: 'https://server.example',
            nickname: '',
            email: 'rider@example.com',
            groupCode: '',
            loggedIn() { return false; },
            getSessionValue() { return null; }
        },
        URL,
        URLSearchParams,
        cloudApi: async (...args) => {
            calls.push(args);
            return cloudApi(...args);
        },
        console: { warn() {} },
        goToPage: page => visitedPages.push(page),
        history: {
            state: null,
            replaceState(_state, _title, url) { replacedUrls.push(url); }
        },
        navigator: { onLine: online },
        document: { getElementById() { return null; } },
        getPendingAccountOtp() { return null; },
        renderAccountServer() {},
        renderProfileManualSyncButton() {},
        window: { location: { href: 'https://app.example/' } },
        $: id => elements.get(id) || null
    });
    vm.runInContext(
        `let profileAccountDetailsSessionState = null;\n` +
        sourceBetween('function renderAccount()', '\nlet profileAccountDetailsSessionState') +
        `\n` +
        `let accountPasswordResetInFlight = false;\n` +
        `let accountPasswordResetToken = '';\n` +
        `let accountPasswordResetMode = false;\n` +
        `let accountPasswordResetGeneration = 0;\n` +
        sourceBetween('async function requestAccountPasswordReset()', '\nasync function saveAccountNickname()'),
        context
    );
    return { context, calls, elements, replacedUrls, visitedPages };
}

function pendingDeleteContext(initialPendingDeletes) {
    let pendingDeletes = initialPendingDeletes.slice();
    const writes = [];
    const context = vm.createContext({
        DB: {
            async kvGet(key) {
                assert.equal(key, 'pendingDeletes');
                return pendingDeletes.slice();
            },
            async kvSet(key, value) {
                writes.push({ key, value: Array.from(value) });
                pendingDeletes = Array.from(value);
            },
            async kvUpdate(key, update) {
                assert.equal(key, 'pendingDeletes');
                const value = update(pendingDeletes.slice());
                writes.push({ key, value: Array.from(value) });
                pendingDeletes = Array.from(value);
                return pendingDeletes.slice();
            }
        },
        console: { warn() {} }
    });
    vm.runInContext(
        `${sourceBetween('async function flushPendingDeletes(', '\nlet syncing =', routeSyncSource)}\nglobalThis.flushPendingDeletes = flushPendingDeletes;`,
        context
    );
    return {
        context,
        writes,
        getPendingDeletes: () => pendingDeletes.slice(),
        setPendingDeletes: value => { pendingDeletes = Array.from(value); }
    };
}

test('stale session restoration cannot replace a newer login', async () => {
    let rejectRequest;
    const { context } = cloudContext(() => new Promise((_resolve, reject) => {
        rejectRequest = reject;
    }));
    context.localStorage.setItem('mtb_pro_token', 'old-token');
    const restoring = context.Cloud.restoreSession();

    context.Cloud.setSession({ id: 'new-user' });
    rejectRequest(Object.assign(new Error('expired session'), { status: 401 }));

    assert.equal(await restoring, null);
    assert.equal(context.Cloud.loggedIn(), true);
    assert.equal(context.Cloud.uid, 'new-user');
});

test('restoreSession preserves a current local account when auth refresh is offline', async () => {
    const networkError = Object.assign(new Error('offline'), {
        code: 'CLOUD_NETWORK_ERROR',
        retryable: true
    });
    const { context } = cloudContext(async () => { throw networkError; });
    context.Cloud.setSession({
        id: 'cached-user',
        email: 'cached@example.com',
        nickname: 'Cached rider',
        groupCode: 'cached-group'
    }, sessionToken(Date.now() + 60_000));
    context.Cloud.sessionActive = false;
    context.Cloud.sessionState = 'unknown';

    const restored = await context.Cloud.restoreSession();

    assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
        id: 'cached-user',
        email: 'cached@example.com',
        nickname: 'Cached rider',
        groupCode: 'cached-group'
    });
    assert.equal(context.Cloud.loggedIn(), true);
    assert.equal(context.Cloud.sessionState, 'offline-cached');
});

test('restoreSession does not preserve an expired local account offline', async () => {
    const networkError = Object.assign(new Error('offline'), {
        code: 'CLOUD_NETWORK_ERROR',
        retryable: true
    });
    const { context } = cloudContext(async () => { throw networkError; });
    context.Cloud.setSession({ id: 'expired-user' }, sessionToken(Date.now() - 60_000));
    context.Cloud.sessionActive = false;
    context.Cloud.sessionState = 'unknown';

    await assert.rejects(context.Cloud.restoreSession(), error => error === networkError);

    assert.equal(context.Cloud.loggedIn(), false);
    assert.equal(context.Cloud.sessionState, 'unknown');
});

test('native legacy session tokens are copied to secure storage before local removal', async () => {
    const secureValues = new Map();
    const { context, values } = cloudContext();
    context.MTBNativeApp = {
        isNativePlatform: () => true,
        async getSecureItem(key) { return secureValues.get(key) || null; },
        async setSecureItem(key, value) { secureValues.set(key, value); },
        async removeSecureItem(key) { secureValues.delete(key); }
    };
    values.set('mtb_pro_token', 'legacy-token');

    assert.equal(await context.Cloud.getSessionToken(), 'legacy-token');
    assert.equal(secureValues.get(context.Cloud.secureTokenKey), 'legacy-token');
    assert.equal(values.has('mtb_pro_token'), false);
});

test('web legacy session tokens migrate from localStorage to sessionStorage', async () => {
    const { context, values, sessionValues } = cloudContext();
    values.set('mtb_pro_token', 'legacy-web-token');
    values.set('mtb_pro_uid', 'legacy-user');
    values.set('mtb_pro_email', 'legacy@example.com');
    values.set('mtb_pro_nickname', 'Legacy Rider');
    values.set('mtb_pro_group_code', 'legacy-group');

    assert.equal(context.Cloud.getSessionToken(), 'legacy-web-token');
    assert.equal(sessionValues.get('mtb_pro_token'), 'legacy-web-token');
    assert.equal(sessionValues.get('mtb_pro_uid'), 'legacy-user');
    assert.equal(sessionValues.get('mtb_pro_session_server'), 'https://server.example');
    assert.equal(context.Cloud.email, 'legacy@example.com');
    assert.equal(context.Cloud.nickname, 'Legacy Rider');
    assert.equal(context.Cloud.groupCode, 'legacy-group');
    assert.equal(values.has('mtb_pro_token'), false);
    assert.equal(values.has('mtb_pro_uid'), false);
    assert.equal(values.has('mtb_pro_email'), false);
    assert.equal(values.has('mtb_pro_nickname'), false);
    assert.equal(values.has('mtb_pro_group_code'), false);
});

test('web sessions store and clear the token in sessionStorage', () => {
    const { context, values, sessionValues } = cloudContext();

    context.Cloud.setSession({
        id: 'user-1',
        email: 'rider@example.com',
        nickname: 'Rider',
        groupCode: 'group-1'
    }, 'web-token');
    assert.equal(sessionValues.get('mtb_pro_token'), 'web-token');
    assert.equal(sessionValues.get('mtb_pro_uid'), 'user-1');
    assert.equal(context.Cloud.email, 'rider@example.com');
    assert.equal(context.Cloud.nickname, 'Rider');
    assert.equal(context.Cloud.groupCode, 'group-1');
    assert.equal(values.has('mtb_pro_token'), false);
    assert.equal(values.has('mtb_pro_uid'), false);
    assert.equal(values.has('mtb_pro_email'), false);

    context.Cloud.clearSession();
    assert.equal(sessionValues.has('mtb_pro_token'), false);
    assert.equal(sessionValues.has('mtb_pro_uid'), false);
    assert.equal(sessionValues.has('mtb_pro_email'), false);
    assert.equal(sessionValues.has('mtb_pro_nickname'), false);
    assert.equal(sessionValues.has('mtb_pro_group_code'), false);
    assert.equal(sessionValues.has('mtb_pro_session_server'), false);
});

test('a tab without a session cannot clear another tab identity', async () => {
    const { context: firstTab, values } = cloudContext();
    firstTab.Cloud.setSession({
        id: 'user-1',
        email: 'first@example.com',
        nickname: 'First',
        groupCode: 'first-group'
    }, 'first-tab-token');
    const { context: secondTab } = cloudContext(undefined, { values });

    assert.equal(await secondTab.Cloud.restoreSession(), null);
    assert.equal(firstTab.Cloud.uid, 'user-1');
    assert.equal(firstTab.Cloud.email, 'first@example.com');
    assert.equal(firstTab.Cloud.nickname, 'First');
    assert.equal(firstTab.Cloud.groupCode, 'first-group');
    assert.equal(firstTab.Cloud.loggedIn(), true);
    secondTab.Cloud.setSession({
        id: 'user-2',
        email: 'second@example.com',
        nickname: 'Second',
        groupCode: 'second-group'
    }, 'second-tab-token');
    assert.equal(firstTab.Cloud.uid, 'user-1');
    assert.equal(firstTab.Cloud.email, 'first@example.com');
    assert.equal(firstTab.Cloud.nickname, 'First');
    assert.equal(firstTab.Cloud.groupCode, 'first-group');
    assert.equal(secondTab.Cloud.uid, 'user-2');
    assert.equal(secondTab.Cloud.email, 'second@example.com');
    assert.equal(secondTab.Cloud.nickname, 'Second');
    assert.equal(secondTab.Cloud.groupCode, 'second-group');
});

test('a session keeps its PocketBase server when another tab changes the shared preference', () => {
    const { context: firstTab, values } = cloudContext();
    firstTab.Cloud.setSession({ id: 'user-1' }, 'first-tab-token');
    const { context: secondTab } = cloudContext(undefined, { values });

    secondTab.Cloud.setServer('https://server-b.example');

    assert.equal(firstTab.Cloud.server, 'https://server.example');
    assert.equal(secondTab.Cloud.server, 'https://server-b.example');
});

test('production ignores saved staging servers from local and session storage', () => {
    const local = cloudContext(undefined, {
        appConfig: { isProduction: true },
        values: new Map([['mtb_pro_server', 'https://staging.example']])
    });
    const session = cloudContext(undefined, {
        appConfig: { isProduction: true },
        sessionValues: new Map([['mtb_pro_session_server', 'https://staging.example']])
    });

    assert.equal(local.context.Cloud.server, 'https://server.example');
    assert.equal(session.context.Cloud.server, 'https://server.example');
});

test('native legacy token remains available when secure migration fails', async () => {
    const { context, values } = cloudContext();
    context.MTBNativeApp = {
        isNativePlatform: () => true,
        async getSecureItem() { return null; },
        async setSecureItem() { throw new Error('secure storage unavailable'); },
        async removeSecureItem() {}
    };
    values.set('mtb_pro_token', 'legacy-token');

    await assert.rejects(context.Cloud.getSessionToken(), /secure storage unavailable/);
    assert.equal(values.get('mtb_pro_token'), 'legacy-token');
});

test('native session tokens are written and removed through secure storage', async () => {
    const secureValues = new Map();
    const { context, values } = cloudContext();
    context.MTBNativeApp = {
        isNativePlatform: () => true,
        async getSecureItem(key) { return secureValues.get(key) || null; },
        async setSecureItem(key, value) { secureValues.set(key, value); },
        async removeSecureItem(key) { secureValues.delete(key); }
    };

    await context.Cloud.setSession({ id: 'user-1' }, 'native-token', context.Cloud.authGeneration);
    assert.equal(secureValues.get(context.Cloud.secureTokenKey), 'native-token');
    assert.equal(values.has('mtb_pro_token'), false);
    assert.equal(context.Cloud.loggedIn(), true);

    await context.Cloud.clearSession();
    assert.equal(secureValues.has(context.Cloud.secureTokenKey), false);
    assert.equal(context.Cloud.loggedIn(), false);
});

test('clearing a session removes account-specific sync status', () => {
    const { context, values, sessionValues } = cloudContext();
    sessionValues.set('mtb_pro_uid', 'user-1');
    sessionValues.set('mtb_pro_lastsync', '1764892800000');
    sessionValues.set('mtb_pro_sync_failures', '3');

    context.Cloud.clearSession();

    assert.equal(values.has('mtb_pro_lastsync'), false);
    assert.equal(values.has('mtb_pro_sync_failures'), false);
    assert.equal(sessionValues.has('mtb_pro_lastsync'), false);
    assert.equal(sessionValues.has('mtb_pro_sync_failures'), false);
    assert.equal(context.Cloud.uid, '');
});

test('clearing a session retries draft recovery after the identity is removed', async () => {
    const { context } = cloudContext();
    let restoreCalls = 0;
    context.maybeRestoreDraft = () => {
        restoreCalls++;
        return Promise.resolve(false);
    };

    await context.Cloud.clearSession();

    assert.equal(restoreCalls, 1);
});

test('changing servers invalidates an in-flight session restoration', async () => {
    let resolveRequest;
    const { context } = cloudContext(() => new Promise(resolve => {
        resolveRequest = resolve;
    }));
    context.localStorage.setItem('mtb_pro_token', 'old-token');
    const restoring = context.Cloud.restoreSession();

    context.Cloud.setServer('https://other.example');
    resolveRequest({ record: { id: 'old-server-user' } });

    assert.equal(await restoring, null);
    assert.equal(context.Cloud.loggedIn(), false);
    assert.equal(context.Cloud.uid, '');
});

test('switching servers stops the active group before clearing local credentials', async () => {
    const calls = [];
    const { context } = cloudContext(async (requestPath, method, body, options) => {
        calls.push({ requestPath, method, server: options.server });
        return {};
    });
    context.Cloud.setServer('https://same.example:9443');
    context.Cloud.setSession({ id: 'user-a' });
    context.stopGroup = async () => { calls.push({ requestPath: 'stopGroup' }); };

    const nextServer = await context.Cloud.switchServer('https://same.example:9444');

    assert.equal(nextServer, 'https://same.example:9444');
    assert.deepEqual(calls, [{ requestPath: 'stopGroup' }]);
    assert.equal(context.Cloud.server, 'https://same.example:9444');
    assert.equal(context.Cloud.loggedIn(), false);
});

test('switching servers does not depend on the old server being reachable', async () => {
    const { context } = cloudContext(async () => {
        throw Object.assign(new Error('old server unavailable'), { status: 503 });
    });
    context.Cloud.setServer('https://same.example:9443');
    context.Cloud.setSession({ id: 'user-a' });

    const server = await context.Cloud.switchServer('https://same.example:9444');

    assert.equal(server, 'https://same.example:9444');
    assert.equal(context.Cloud.server, 'https://same.example:9444');
    assert.equal(context.Cloud.loggedIn(), false);
});

test('switching servers does not contact an unavailable server after session absence is confirmed', async () => {
    let requestCount = 0;
    const { context } = cloudContext(async () => {
        requestCount++;
        throw new Error('The previous server is unavailable.');
    });
    context.Cloud.clearSession();

    const server = await context.Cloud.switchServer('https://new.example');

    assert.equal(server, 'https://new.example');
    assert.equal(context.Cloud.server, 'https://new.example');
    assert.equal(requestCount, 0);
});

test('refreshing a session cannot apply a response from a changed server', async () => {
    let resolveRequest;
    const { context } = cloudContext(() => new Promise(resolve => {
        resolveRequest = resolve;
    }));
    context.Cloud.setSession({ id: 'user-a' });
    const refreshing = context.Cloud.refreshSession();

    context.Cloud.clearSession();
    context.Cloud.setServer('https://other.example');
    resolveRequest({ record: { id: 'user-a' } });

    assert.equal(await refreshing, null);
    assert.equal(context.Cloud.loggedIn(), false);
    assert.equal(context.Cloud.uid, '');
});

test('concurrent session refreshes share one PocketBase request', async () => {
    let resolveRefresh;
    let requestCount = 0;
    const { context } = cloudContext(() => {
        requestCount++;
        return new Promise(resolve => { resolveRefresh = resolve; });
    });
    context.Cloud.setSession({ id: 'user-a' });

    const first = context.Cloud.refreshSession();
    const second = context.Cloud.refreshSession();
    assert.equal(requestCount, 1);
    resolveRefresh({ token: 'new-token', record: { id: 'user-a' } });

    assert.deepEqual(await Promise.all([first, second]), [
        { id: 'user-a' },
        { id: 'user-a' }
    ]);
});

test('an expiring bearer token is refreshed before protected requests continue', async () => {
    const oldToken = sessionToken(Date.now() + 60 * 1000);
    const newToken = sessionToken(Date.now() + 60 * 60 * 1000);
    const requests = [];
    const { context, sessionValues } = cloudContext(async path => {
        requests.push(path);
        return { token: newToken, record: { id: 'user-a' } };
    });
    context.Cloud.setSession({ id: 'user-a' }, oldToken);

    await context.Cloud.ensureFreshSession();

    assert.deepEqual(requests, ['/api/collections/users/auth-refresh']);
    assert.equal(sessionValues.get('mtb_pro_token'), newToken);
});

test('an unauthorized refresh clears the matching local session', async () => {
    const { context } = cloudContext(async () => {
        throw Object.assign(new Error('expired'), { status: 401 });
    });
    context.Cloud.setSession({ id: 'user-a' }, 'expired-token');

    await assert.rejects(context.Cloud.refreshSession(), error => error.status === 401);

    assert.equal(context.Cloud.loggedIn(), false);
    assert.equal(context.Cloud.uid, '');
});

test('a stale profile refresh cannot restore a previous group selection', async () => {
    let resolveRefresh;
    const { context } = cloudContext(() => new Promise(resolve => { resolveRefresh = resolve; }));
    context.Cloud.setSession({ id: 'user-a', groupCode: 'group-a' });
    const refreshing = context.Cloud.refreshSession();

    context.Cloud.setSession({ id: 'user-a', groupCode: 'group-b' });
    resolveRefresh({ record: { id: 'user-a', groupCode: 'group-a' } });

    assert.equal(await refreshing, null);
    assert.equal(context.Cloud.groupCode, 'group-b');
});

test('a stale unauthorized refresh cannot clear a newer session', async () => {
    let rejectRequest;
    const { context } = cloudContext(() => new Promise((_resolve, reject) => {
        rejectRequest = reject;
    }));
    context.Cloud.setSession({ id: 'user-a' });
    const refreshing = context.Cloud.refreshSession();

    context.Cloud.clearSession();
    context.Cloud.setServer('https://other.example');
    context.Cloud.setSession({ id: 'user-b' });
    rejectRequest(Object.assign(new Error('expired session'), { status: 401 }));

    assert.equal(await refreshing, null);
    assert.equal(context.Cloud.loggedIn(), true);
    assert.equal(context.Cloud.uid, 'user-b');
});

test('a late nickname 401 cannot clear a newer session', async () => {
    let rejectUpdate;
    const { context } = cloudContext(() => new Promise((_resolve, reject) => {
        rejectUpdate = reject;
    }));
    context.Cloud.setSession({ id: 'user-a' });
    const fields = new Map([
        ['acc-account-nickname', { value: 'Rider' }],
        ['acc-nickname-save', { disabled: false }]
    ]);
    context.$ = id => fields.get(id);
    context.renderAccount = () => {};
    context.toast = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('async function saveAccountNickname()', '\nasync function logoutCloudAccount()'),
        context
    );

    const saving = context.saveAccountNickname();
    context.Cloud.clearSession();
    context.Cloud.setServer('https://other.example');
    context.Cloud.setSession({ id: 'user-b' });
    rejectUpdate(Object.assign(new Error('expired session'), { status: 401 }));
    await saving;

    assert.equal(context.Cloud.loggedIn(), true);
    assert.equal(context.Cloud.uid, 'user-b');
});

test('a stale profile refresh cannot overwrite a saved nickname', async () => {
    let resolveSession;
    const { context } = cloudContext(requestPath => {
        if (requestPath === '/api/collections/users/auth-refresh') {
            return new Promise(resolve => { resolveSession = resolve; });
        }
        return Promise.resolve({ id: 'user-a', nickname: 'New name' });
    });
    context.Cloud.setSession({ id: 'user-a', nickname: 'Old name' });
    context.$ = id => new Map([
        ['acc-account-nickname', { value: 'New name' }],
        ['acc-nickname-save', { disabled: false }]
    ]).get(id);
    context.renderAccount = () => {};
    context.toast = () => {};
    context.syncRoutes = () => {};
    context.syncSharedPois = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('async function saveAccountNickname()', '\nasync function logoutCloudAccount()'),
        context
    );

    const refreshing = context.Cloud.refreshSession();
    const saving = context.saveAccountNickname();
    await saving;
    resolveSession({ record: { id: 'user-a', nickname: 'Old name' } });

    assert.equal(await refreshing, null);
    assert.equal(context.Cloud.nickname, 'New name');
});

test('cloud API requests can stay pinned to the server captured by a sync', async () => {
    const requests = [];
    const serverStatuses = [];
    let requestOptions;
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: { server: 'https://new.example', async getSessionToken() { return null; } },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        dashboardSetServerStatus: (...args) => serverStatuses.push(args),
        isRetryableCloudStatus: () => false,
        fetch: async (url, options) => {
            requests.push(String(url));
            requestOptions = options;
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    loadCloudApi(context);

    await context.cloudApi('/api/collections/routes/records', 'GET', null, { server: 'https://old.example' });
    assert.deepEqual(requests, ['https://old.example/api/collections/routes/records']);
    assert.equal(requestOptions.credentials, 'omit');
    assert.deepEqual(serverStatuses, [['connected', 'https://old.example']]);
});

test('a server error marks the server offline instead of connected', async () => {
    const statuses = [];
    const context = vm.createContext({
        APP_CONFIG: {}, CLOUD_TIMEOUT_MS: 1000, AbortController, FormData, URL, clearTimeout, setTimeout,
        Cloud: { server: 'https://server.example', async getSessionToken() { return null; } },
        dashboardSetServerStatus: (...args) => statuses.push(args),
        isRetryableCloudStatus: status => status >= 500,
        fetch: async () => ({ ok: false, status: 502, json: async () => ({ message: 'Bad Gateway' }) })
    });
    loadCloudApi(context);
    await assert.rejects(context.cloudApi('/api/test'), /Bad Gateway/);
    assert.deepEqual(statuses, [['offline', 'https://server.example']]);
});

test('cloud API labels timeout and network failures', async () => {
    for (const failure of [
        { error: Object.assign(new Error('timeout'), { name: 'TimeoutError' }), code: 'CLOUD_TIMEOUT' },
        { error: new TypeError('Failed to fetch'), code: 'CLOUD_NETWORK_ERROR' }
    ]) {
        const context = vm.createContext({
            APP_CONFIG: {}, CLOUD_TIMEOUT_MS: 1000, AbortController, FormData, URL, clearTimeout, setTimeout,
            Cloud: { server: 'https://server.example', async getSessionToken() { return null; } },
            fetch: async () => { throw failure.error; }
        });
        loadCloudApi(context);

        await assert.rejects(
            context.cloudApi('/api/test'),
            error => error.code === failure.code
        );
    }
});

test('cloud API refreshes active sessions before normal requests but not auth-refresh itself', async () => {
    const calls = [];
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server.example',
            async ensureFreshSession() { calls.push('refresh'); },
            async getSessionToken() { return 'token'; }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        dashboardSetServerStatus() {},
        isRetryableCloudStatus: () => false,
        fetch: async url => {
            calls.push(new URL(url).pathname);
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    loadCloudApi(context);

    await context.cloudApi('/api/collections/routes/records');
    await context.cloudApi('/api/collections/users/auth-refresh');

    assert.deepEqual(calls, [
        'refresh',
        '/api/collections/routes/records',
        '/api/collections/users/auth-refresh'
    ]);
});

test('cloud API sends new password credentials when the previous session cannot refresh', async () => {
    const calls = [];
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server.example',
            async ensureFreshSession() {
                calls.push('refresh');
                throw new Error('previous token expired');
            },
            async getSessionToken() { return 'old-token'; }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        dashboardSetServerStatus() {},
        isRetryableCloudStatus: () => false,
        fetch: async url => {
            calls.push(new URL(url).pathname);
            return { ok: true, status: 200, json: async () => ({ token: 'new-token' }) };
        }
    });
    loadCloudApi(context);

    const result = await context.cloudApi(
        '/api/collections/users/auth-with-password',
        'POST',
        { identity: 'rider@example.com', password: 'valid-password' }
    );

    assert.deepEqual(calls, ['/api/collections/users/auth-with-password']);
    assert.equal(result.token, 'new-token');
});

test('password recovery endpoints do not depend on an existing session', async () => {
    const calls = [];
    const requests = [];
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server.example',
            async ensureFreshSession() { calls.push('refresh'); throw new Error('revoked token'); },
            async getSessionToken() { calls.push('token'); throw new Error('revoked token'); }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        fetch: async (url, options) => {
            requests.push({ path: new URL(url).pathname, authorization: options.headers.Authorization });
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    loadCloudApi(context);

    await context.cloudApi('/api/collections/users/request-password-reset', 'POST', { email: 'rider@example.com' });
    await context.cloudApi('/api/collections/users/confirm-password-reset', 'POST', {
        token: 'reset-token',
        password: 'new-password',
        passwordConfirm: 'new-password'
    });

    assert.deepEqual(calls, []);
    assert.deepEqual(requests, [
        { path: '/api/collections/users/request-password-reset', authorization: undefined },
        { path: '/api/collections/users/confirm-password-reset', authorization: undefined }
    ]);
});

test('initial session refresh captures the user ID after it is stored', () => {
    const { context } = cloudContext();
    let scheduledUid = null;
    context.Cloud.scheduleSessionRefresh = function () {
        scheduledUid = this.uid;
    };

    context.Cloud.setSession({ id: 'first-login-user' }, 'new-session-token');

    assert.equal(scheduledUid, 'first-login-user');
});

test('cloud API authorization reads the token from the session storage abstraction', async () => {
    let requestOptions;
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server.example',
            async getSessionToken() { return 'secure-token'; }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        isRetryableCloudStatus: () => false,
        fetch: async (_url, options) => {
            requestOptions = options;
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    loadCloudApi(context);

    await context.cloudApi('/api/collections/routes/records');
    assert.equal(requestOptions.headers.Authorization, 'secure-token');
});

test('cloud API does not send a session token to another PocketBase server', async () => {
    let requestCount = 0;
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server-a.example',
            async getSessionToken() { return 'server-a-token'; }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        fetch: async () => {
            requestCount++;
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    loadCloudApi(context);

    await assert.rejects(
        context.cloudApi('/api/collections/users/auth-refresh', 'POST', null, { server: 'https://server-b.example' }),
        /La sesión no corresponde al servidor solicitado/
    );
    assert.equal(requestCount, 0);
});

test('cloud API rejects a token if the configured server changes while loading it', async () => {
    let resolveToken;
    let requestCount = 0;
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server-a.example',
            getSessionToken() {
                return new Promise(resolve => { resolveToken = resolve; });
            }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        fetch: async () => {
            requestCount++;
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    loadCloudApi(context);

    const request = context.cloudApi('/api/collections/users/auth-refresh', 'POST');
    context.Cloud.server = 'https://server-b.example';
    resolveToken('server-a-token');

    await assert.rejects(request, /La sesión no corresponde al servidor solicitado/);
    assert.equal(requestCount, 0);
});

test('remote route pagination stops when the captured sync context changes', async () => {
    const storage = new Map();
    const context = vm.createContext({
        localStorage: {
            getItem(key) { return storage.get(key) || null; },
            setItem(key, value) { storage.set(key, String(value)); }
        }
    });
    vm.runInContext(
        sourceBetween('function cloudSyncStorageKey(', '\nfunction newestRemoteUpdate(', routeSyncSource),
        context
    );
    let current = true;
    let requestCount = 0;

    const inventory = await context.fetchRemoteRoutes(
        true,
        '',
        async () => {
            requestCount++;
            current = false;
            return { items: [], totalPages: 3 };
        },
        () => current,
        'https://old.example',
        'user-1'
    );

    assert.equal(inventory, null);
    assert.equal(requestCount, 1);
    assert.equal(storage.size, 0);
});

test('completed local route deletion updates memory before stopping a stale sync', async () => {
    const { context, cloud } = routeSyncContext({
        routes: [{
            id: 1,
            remoteId: 'remote-1',
            remoteServer: 'https://server.example',
            kind: 'local',
            name: 'Local route'
        }],
        deleteRoute: async () => { cloud.active = false; }
    });

    await context.syncRoutes();

    assert.deepEqual(Array.from(context.getSavedRoutes()), []);
});

test('a missing remote route is exported once and moved to local trash after confirmation', async () => {
    const archived = [];
    const { context, remoteDeletionDialogs, downloads } = routeSyncContext({
        routes: [{
            id: 21,
            remoteId: 'remote-21',
            remoteServer: 'https://server.example',
            kind: 'recorded',
            name: 'Bosque',
            points: [[40, -3], [40.001, -3]],
            dirty: true
        }],
        moveRouteToTrash: async (...args) => {
            archived.push(args);
            return true;
        }
    });

    await context.syncRoutes();

    assert.equal(remoteDeletionDialogs.length, 1);
    assert.match(remoteDeletionDialogs[0].message, /Bosque/);
    assert.equal(downloads.length, 1);
    assert.match(downloads[0][0], /^rutas-papelera-\d{4}-\d{2}-\d{2}\.gpx$/);
    assert.equal(downloads[0][1], 'Bosque');
    assert.equal(archived.length, 1);
    assert.equal(archived[0][0], 21);
    assert.deepEqual(Array.from(context.getSavedRoutes()), []);
});

test('postponing a remote deletion keeps the local route and blocks automatic re-upload', async () => {
    const persisted = [];
    let archiveCount = 0;
    const { context, downloads } = routeSyncContext({
        routes: [{
            id: 22,
            remoteId: 'remote-22',
            remoteServer: 'https://server.example',
            kind: 'recorded',
            name: 'Ridge',
            dirty: true
        }],
        remoteDeletionConfirmed: false,
        putLocal: async route => persisted.push(route.remoteDeletionPending),
        moveRouteToTrash: async () => { archiveCount++; }
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.ok(route);
    assert.equal(route.remoteDeletionPending.server, 'https://server.example');
    assert.equal(route.remoteDeletionPending.remoteId, 'remote-22');
    assert.equal(persisted.length, 1);
    assert.equal(route.dirty, true);
    assert.equal(archiveCount, 0);
    assert.equal(downloads.length, 0);
});

test('a deferred deletion marker clears if the route reappears in the remote inventory', async () => {
    const persisted = [];
    const { context } = routeSyncContext({
        routes: [{
            id: 25,
            remoteId: 'remote-25',
            remoteServer: 'https://server.example',
            remoteDeletionPending: {
                server: 'https://server.example',
                remoteId: 'remote-25',
                detectedAt: Date.now()
            },
            kind: 'recorded',
            name: 'Ridge',
            dirty: false
        }],
        remote: [{ id: 'remote-25', clientId: 25, name: 'Ridge' }],
        putLocal: async route => persisted.push({ ...route })
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.equal(route.remoteDeletionPending, undefined);
    assert.equal(persisted.length, 1);
});

test('a 404 while updating a remote route defers re-upload until deletion is reviewed', async () => {
    const requests = [];
    const persisted = [];
    const { context } = routeSyncContext({
        routes: [{
            id: 24,
            remoteId: 'remote-24',
            remoteServer: 'https://server.example',
            remoteUpdated: '2026-11-20T10:00:00.000Z',
            kind: 'recorded',
            name: 'Ridge',
            dirty: true
        }],
        fetchRemoteRoutes: async () => ({
            records: [{
                id: 'remote-24',
                clientId: 24,
                name: 'Ridge',
                updated: '2026-11-20T10:00:00.000Z'
            }],
            fullAudit: false
        }),
        cloudApi: async (path, method) => {
            requests.push({ path, method });
            if (method === 'PATCH') throw Object.assign(new Error('not found'), { status: 404 });
            return { token: 'file-token' };
        },
        putLocal: async route => persisted.push({ ...route })
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.equal(route.remoteId, 'remote-24');
    assert.equal(route.remoteDeletionPending.remoteId, 'remote-24');
    assert.deepEqual(requests.map(request => request.method), ['PATCH']);
    assert.equal(persisted.length, 1);
});

test('a route recorded under another account is not uploaded by the active account', async () => {
    const requests = [];
    const { context } = routeSyncContext({
        routes: [{ id: 76, kind: 'recorded', name: 'Private ride', dirty: true,
            garageOwnerIdentity: JSON.stringify(['https://server.example', 'user-b']) }],
        cloudApi: async (path, method) => {
            requests.push({ path, method });
            return { id: 'remote-76', updated: '2026-12-01T10:00:00Z' };
        }
    });
    await context.syncRoutes();
    assert.equal(requests.some(request => request.method === 'POST' || request.method === 'PATCH'), false);
    assert.equal(context.getSavedRoutes()[0].remoteId, undefined);
});

test('a remote route changed on another device is kept alongside local edits instead of overwritten', async () => {
    const requests = [];
    const persisted = [];
    const baseline = '2026-11-20T10:00:00.000Z';
    const remoteVersion = '2026-11-21T10:00:00.000Z';
    const { context } = routeSyncContext({
        routes: [{
            id: 25,
            remoteId: 'remote-25',
            remoteServer: 'https://server.example',
            remoteUpdated: baseline,
            kind: 'recorded',
            name: 'Ridge',
            dirty: true
        }],
        fetchRemoteRoutes: async () => ({
            records: [{ id: 'remote-25', clientId: 25, name: 'Ridge', updated: remoteVersion }],
            fullAudit: false
        }),
        cloudApi: async (path, method) => {
            requests.push({ path, method });
            throw new Error('A conflict must not issue a remote write.');
        },
        putLocal: async route => persisted.push({ ...route })
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.equal(route.dirty, true);
    assert.equal(route.remoteUpdated, baseline);
    assert.equal(route.syncConflict.remoteUpdated, remoteVersion);
    assert.equal(persisted.length, 1);
    assert.deepEqual(requests, []);
});

test('a local edit made while downloading a remote update is preserved and marked conflicted', async () => {
    const persisted = [];
    const remoteVersion = '2026-11-21T10:00:00.000Z';
    const { context } = routeSyncContext({
        routes: [{
            id: 27,
            remoteId: 'remote-27',
            remoteServer: 'https://server.example',
            remoteUpdated: '2026-11-20T10:00:00.000Z',
            kind: 'recorded',
            name: 'Ridge',
            points: [[1, 1]],
            dirty: false
        }],
        remote: [{
            id: 'remote-27',
            clientId: 27,
            track: 'track.json',
            updated: remoteVersion,
            createdBy: 'Rider',
            kind: 'recorded',
            name: 'Ridge'
        }],
        remoteTrackData: [[2, 2]],
        putLocal: async route => persisted.push({ ...route })
    });
    let finishDownload;
    context.fetch = async () => new Promise(resolve => {
        finishDownload = () => resolve({
            ok: true,
            async text() { return JSON.stringify([[2, 2]]); }
        });
    });

    const syncing = context.syncRoutes();
    await new Promise(resolve => setImmediate(resolve));
    const [route] = context.getSavedRoutes();
    route.points = [[3, 3]];
    route.dirty = true;
    finishDownload();
    await syncing;

    assert.deepEqual(Array.from(route.points[0]), [3, 3]);
    assert.equal(route.dirty, true);
    assert.equal(route.syncConflict.remoteUpdated, remoteVersion);
    assert.equal(persisted.length, 1);
    assert.deepEqual(Array.from(persisted[0].points[0]), [3, 3]);
});

test('manual route conflict resolution confirms and rechecks the server version before replacing it', async () => {
    const requests = [];
    const persisted = [];
    const baseline = '2026-11-20T10:00:00.000Z';
    const remoteVersion = '2026-11-21T10:00:00.000Z';
    const { context, remoteDeletionDialogs } = routeSyncContext({
        remoteDeletionConfirmed: true,
        routes: [{
            id: 26,
            remoteId: 'remote-26',
            remoteServer: 'https://server.example',
            remoteUpdated: baseline,
            kind: 'recorded',
            name: 'Ridge',
            dirty: true
        }],
        fetchRemoteRoutes: async () => ({
            records: [{ id: 'remote-26', clientId: 26, name: 'Ridge', updated: remoteVersion }],
            fullAudit: false
        }),
        cloudApi: async (path, method) => {
            requests.push({ path, method });
            if (!method) return { id: 'remote-26', updated: remoteVersion };
            if (method === 'PATCH') return { id: 'remote-26', updated: remoteVersion };
            throw new Error(`Unexpected request: ${method}`);
        },
        putLocal: async route => persisted.push({ ...route })
    });

    await context.syncRoutes(true);

    const [route] = context.getSavedRoutes();
    assert.equal(remoteDeletionDialogs.length, 1);
    assert.match(remoteDeletionDialogs[0].message, /ha cambiado en este dispositivo y también en el servidor/);
    assert.deepEqual(requests.map(request => request.method), [undefined, 'PATCH']);
    assert.equal(route.dirty, false);
    assert.equal(route.remoteUpdated, remoteVersion);
    assert.equal(route.syncConflict, undefined);
    assert.equal(persisted.length, 1);
});

test('background sync defers remote deletion confirmation and keeps the route local', async () => {
    const { context, remoteDeletionDialogs, downloads } = routeSyncContext({
        routes: [{
            id: 23,
            remoteId: 'remote-23',
            remoteServer: 'https://server.example',
            kind: 'local',
            name: 'Forest'
        }]
    });
    context.document = { visibilityState: 'hidden' };

    await context.syncRoutes();

    assert.equal(remoteDeletionDialogs.length, 0);
    assert.equal(downloads.length, 0);
    assert.ok(context.getSavedRoutes()[0].remoteDeletionPending);
});

test('route sync does not contact the server without an active session', async () => {
    const requests = [];
    const { context, cloud } = routeSyncContext({
        routes: [{ id: 1, kind: 'imported', communityRouteId: 'community-1', dirty: true }],
        fetchRemoteRoutes: async () => {
            requests.push('fetch');
            return { records: [], fullAudit: true };
        },
        cloudApi: async () => {
            requests.push('api');
            return { items: [] };
        }
    });
    cloud.active = false;

    await context.syncRoutes();

    assert.deepEqual(requests, []);
});

test('pending route deletes clear successful and not-found entries for the active account', async () => {
    const pending = [
        { remoteId: 'deleted-route', server: 'https://server.example', ownerId: 'user-1' },
        { remoteId: 'already-gone', server: 'https://server.example', ownerId: 'user-1' }
    ];
    const { context, writes, getPendingDeletes } = pendingDeleteContext(pending);
    const requests = [];
    const failures = [];

    const skipped = await context.flushPendingDeletes({
        server: 'https://server.example',
        uid: 'user-1',
        isCurrentSync: () => true,
        async syncCloudApi(path, method) {
            requests.push({ path, method });
            if (path.endsWith('/already-gone')) {
                throw Object.assign(new Error('not found'), { status: 404 });
            }
        },
        noteSyncFailure(...failure) { failures.push(failure); }
    });

    assert.deepEqual(requests.map(request => request.method), ['DELETE', 'DELETE']);
    assert.deepEqual(getPendingDeletes(), []);
    assert.deepEqual(writes, [{ key: 'pendingDeletes', value: [] }]);
    assert.deepEqual(Array.from(skipped.skipRemoteIds), ['deleted-route', 'already-gone']);
    assert.deepEqual(Array.from(skipped.authorizedLocalDeleteIds), ['deleted-route', 'already-gone']);
    assert.deepEqual(failures, []);
});

test('pending route delete errors remain queued and are reported for retry', async () => {
    const pending = [{ remoteId: 'retry-route', server: 'https://server.example', ownerId: 'user-1' }];
    const { context, writes, getPendingDeletes } = pendingDeleteContext(pending);
    const failures = [];
    const retryableError = Object.assign(new Error('server unavailable'), {
        status: 503,
        retryable: true
    });

    await context.flushPendingDeletes({
        server: 'https://server.example',
        uid: 'user-1',
        isCurrentSync: () => true,
        async syncCloudApi() { throw retryableError; },
        noteSyncFailure(...failure) { failures.push(failure); }
    });

    assert.deepEqual(getPendingDeletes(), pending);
    assert.deepEqual(writes, [{ key: 'pendingDeletes', value: pending }]);
    assert.equal(failures.length, 1);
    assert.equal(failures[0][1], retryableError);
});

test('pending route deletes are retained for other origins and legacy entries are not sent', async () => {
    const pending = [
        { remoteId: 'other-server-route', server: 'https://other.example', ownerId: 'user-1' },
        { remoteId: 'other-account-route', server: 'https://server.example', ownerId: 'user-2' },
        'legacy-route'
    ];
    const { context, writes, getPendingDeletes } = pendingDeleteContext(pending);
    const requests = [];
    const failures = [];
    const warnings = [];

    const skipped = await context.flushPendingDeletes({
        server: 'https://server.example',
        uid: 'user-1',
        isCurrentSync: () => true,
        async syncCloudApi(path, method) { requests.push({ path, method }); },
        noteSyncFailure(...failure) { failures.push(failure); },
        noteSyncWarning(...warning) { warnings.push(warning); }
    });

    assert.deepEqual(requests, []);
    assert.deepEqual(getPendingDeletes(), pending);
    assert.deepEqual(writes, [{ key: 'pendingDeletes', value: pending }]);
    assert.deepEqual(failures, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][0], /sin servidor o cuenta de origen/);
    assert.deepEqual(Array.from(skipped.skipRemoteIds), ['legacy-route']);
    assert.deepEqual(Array.from(skipped.authorizedLocalDeleteIds), []);
});

test('pending route delete retries cannot restore an entry concurrently removed from the queue', async () => {
    const pending = [{
        remoteId: 'restored-route',
        server: 'https://server.example',
        ownerId: 'user-1'
    }];
    const { context, writes, getPendingDeletes, setPendingDeletes } = pendingDeleteContext(pending);
    const retryableError = Object.assign(new Error('server unavailable'), {
        status: 503,
        retryable: true
    });

    await context.flushPendingDeletes({
        server: 'https://server.example',
        uid: 'user-1',
        isCurrentSync: () => true,
        async syncCloudApi() {
            setPendingDeletes([]);
            throw retryableError;
        },
        noteSyncFailure() {}
    });

    assert.deepEqual(getPendingDeletes(), []);
    assert.deepEqual(writes, [{ key: 'pendingDeletes', value: [] }]);
});

test('unresolved legacy deletes skip remote downloads without blocking sync progress', async () => {
    const { context, getDownloadedTrackCount, localStorageValues, toasts } = routeSyncContext({
        pendingDeletes: ['legacy-route'],
        remote: [{
            id: 'legacy-route',
            clientId: 77,
            name: 'Deleted route',
            track: 'track.json'
        }]
    });

    const syncSucceeded = await context.syncRoutes(true);

    assert.equal(syncSucceeded, true);
    assert.equal(getDownloadedTrackCount(), 0);
    assert.ok(localStorageValues.has('sync-state-routes_sync_cursor'),
        `stored keys: ${Array.from(localStorageValues.keys()).join(', ')}; toasts: ${toasts.join(' | ')}`);
    assert.ok(localStorageValues.has('sync-state-routes_full_audit_at'));
    assert.equal(toasts.length, 1);
    assert.match(toasts[0], /Sincronizado/);
    assert.match(toasts[0], /Advertencia:/);
});

test('legacy pending delete IDs cannot authorize deleting local routes', async () => {
    let deleteCalls = 0;
    const { context } = routeSyncContext({
        routes: [{
            id: 88,
            name: 'Preserved route',
            activityType: 'mtb',
            kind: 'recorded',
            points: [[0, 0], [1, 1]],
            remoteId: 'legacy-route',
            remoteServer: 'https://server.example',
            remoteOwnerId: 'user-a'
        }],
        pendingDeletes: ['legacy-route'],
        remote: [{
            id: 'legacy-route',
            clientId: 88,
            name: 'Preserved route',
            track: 'track.json'
        }],
        deleteRoute() { deleteCalls++; }
    });

    await context.syncRoutes(true);

    assert.deepEqual(Array.from(context.getSavedRoutes()).map(route => route.id), [88]);
    assert.equal(deleteCalls, 0);
});

test('route sync does not redownload routes when the pending-delete queue cannot be read', async () => {
    const { context, getDownloadedTrackCount, toasts } = routeSyncContext({
        remote: [{
            id: 'deleted-remotely',
            clientId: 42,
            name: 'Deleted route',
            track: 'track.json'
        }],
        pendingDeleteReadError: new Error('storage unavailable')
    });

    await context.syncRoutes(true);

    assert.deepEqual(Array.from(context.getSavedRoutes()), []);
    assert.equal(getDownloadedTrackCount(), 0);
    assert.equal(toasts.length, 1);
    assert.match(toasts[0], /No se pudo leer la cola de borrados: storage unavailable/);
});

test('pending route deletes stop without persisting when the session changes', async () => {
    const pending = [
        { remoteId: 'route-one', server: 'https://server.example', ownerId: 'user-1' },
        { remoteId: 'route-two', server: 'https://server.example', ownerId: 'user-1' }
    ];
    const { context, writes, getPendingDeletes } = pendingDeleteContext(pending);
    let current = true;
    let requestCount = 0;

    const result = await context.flushPendingDeletes({
        server: 'https://server.example',
        uid: 'user-1',
        isCurrentSync: () => current,
        async syncCloudApi() {
            requestCount++;
            current = false;
        },
        noteSyncFailure() {}
    });

    assert.equal(result, null);
    assert.equal(requestCount, 1);
    assert.deepEqual(getPendingDeletes(), pending);
    assert.deepEqual(writes, []);
});

test('a full audit on another server does not delete a locally saved remote route', async () => {
    let deleteCount = 0;
    const { context } = routeSyncContext({
        routes: [{
            id: 4,
            remoteId: 'old-remote',
            remoteServer: 'https://old.example',
            kind: 'local',
            name: 'Local route',
            dirty: true
        }],
        deleteRoute: async () => { deleteCount++; }
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.equal(deleteCount, 0);
    assert.ok(route);
});

test('switching back to a server searches for its existing route before creating one', async () => {
    let createCount = 0;
    const { context } = routeSyncContext({
        routes: [{
            id: 5,
            remoteId: 'remote-b',
            remoteServer: 'https://other.example',
            kind: 'local',
            name: 'Existing route',
            activityType: 'mtb',
            createdBy: 'Rider',
            dirty: false
        }],
        fetchRemoteRoutes: async () => ({ records: [], fullAudit: false }),
        cloudApi: async path => {
            if (path.includes('filter=')) {
                return { items: [{ id: 'remote-a', clientId: 5, name: 'Existing route', createdBy: 'Rider' }] };
            }
            if (path === '/api/collections/routes/records') createCount++;
            return { token: 'file-token', id: 'remote-new' };
        }
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.equal(createCount, 0);
    assert.equal(route.remoteId, 'remote-a');
    assert.equal(route.remoteServer, 'https://server.example');
});

test('legacy routes with unknown remote server are not re-created without a match', async () => {
    let createCount = 0;
    const { context } = routeSyncContext({
        routes: [{
            id: 6,
            remoteId: 'unknown-remote',
            kind: 'local',
            name: 'Legacy route',
            dirty: true
        }],
        cloudApi: async path => {
            if (path === '/api/collections/routes/records') createCount++;
            return { token: 'file-token', id: 'remote-new' };
        }
    });

    await context.syncRoutes();

    assert.equal(createCount, 0);
    assert.equal(context.getSavedRoutes().length, 1);
});

test('manual recovery re-uploads legacy routes with unknown origins only after confirmation', async () => {
    let createCount = 0;
    let deleteCount = 0;
    const persistedRoutes = [];
    const route = {
        id: 61,
        remoteId: 'unknown-remote',
        kind: 'local',
        name: 'Legacy route',
        points: [[42, -8], [42.01, -8.01]],
        dirty: false
    };
    const { context, remoteDeletionDialogs } = routeSyncContext({
        routes: [route],
        putLocal: async saved => persistedRoutes.push({ ...saved }),
        deleteRoute: async () => { deleteCount++; },
        remoteDeletionConfirmed(options) {
            assert.equal(options.title, 'Servidor de origen desconocido');
            assert.match(options.message, /no borraré nada del servidor desconocido/);
            return true;
        },
        cloudApi: async path => {
            if (path === '/api/collections/routes/records') {
                createCount++;
                return { id: 'remote-current', updated: '2026-12-03 12:00:00.000Z' };
            }
            return { token: 'file-token' };
        }
    });

    await context.syncRoutes(true);

    assert.equal(remoteDeletionDialogs.length, 1);
    assert.equal(createCount, 1);
    assert.equal(deleteCount, 0);
    assert.equal(route.remoteId, 'remote-current');
    assert.equal(route.remoteServer, 'https://server.example');
    assert.equal(route.remoteOwnerId, 'user-a');
    assert.equal(route.dirty, false);
    assert.deepEqual(route.points, [[42, -8], [42.01, -8.01]]);
    assert.equal(persistedRoutes.length, 2);
    assert.equal(persistedRoutes[0].remoteId, null);
    assert.equal(persistedRoutes[0].dirty, true);
    assert.equal(persistedRoutes[1].remoteId, 'remote-current');
    assert.equal(persistedRoutes[1].dirty, false);
});

test('declining legacy route recovery preserves the unknown remote reference', async () => {
    let createCount = 0;
    const route = {
        id: 62,
        remoteId: 'unknown-remote',
        kind: 'local',
        name: 'Keep local route',
        points: [[42, -8], [42.01, -8.01]],
        dirty: false
    };
    const { context, remoteDeletionDialogs, toasts } = routeSyncContext({
        routes: [route],
        remoteDeletionConfirmed: false,
        cloudApi: async path => {
            if (path === '/api/collections/routes/records') createCount++;
            return { token: 'file-token', id: 'remote-new' };
        }
    });

    await context.syncRoutes(true);

    assert.equal(remoteDeletionDialogs.length, 1);
    assert.equal(createCount, 0);
    assert.equal(route.remoteId, 'unknown-remote');
    assert.equal(route.remoteServer, undefined);
    assert.equal(route.dirty, false);
    assert.match(toasts[0], /servidor de origen desconocido/);
});

test('completed route download updates memory before stopping a stale sync', async () => {
    const { context, cloud } = routeSyncContext({
        remote: [{
            id: 'remote-2',
            clientId: 2,
            track: 'track.json',
            kind: 'recorded',
            name: 'Remote route',
            activityType: 'mtb'
        }],
        putLocal: async () => { cloud.active = false; }
    });

    await context.syncRoutes();

    const routes = Array.from(context.getSavedRoutes());
    assert.equal(routes.length, 1);
    assert.equal(routes[0].id, 2);
    assert.equal(routes[0].remoteId, 'remote-2');
});

test('updated remote routes refresh private descriptions and photo POIs', async () => {
    const remoteUpdated = '2026-11-24 15:00:00.000Z';
    const { context, getDownloadedTrackCount } = routeSyncContext({
        routes: [{
            id: 9,
            remoteId: 'remote-9',
            remoteServer: 'https://server.example',
            remoteUpdated: '2026-11-23 15:00:00.000Z',
            kind: 'recorded',
            name: 'Old name',
            description: 'Old description',
            pois: [],
            points: [[0, 0]],
            dirty: false
        }],
        remote: [{
            id: 'remote-9',
            clientId: 9,
            track: 'track.json',
            updated: remoteUpdated,
            createdBy: 'Rider',
            kind: 'recorded',
            name: 'Old name',
            activityType: 'mtb'
        }],
        remoteTrackData: {
            format: 2,
            points: [[1, 2]],
            description: 'Updated description',
            pois: [{ lat: 1, lng: 2, caption: 'Foto', photoData: 'encoded' }]
        }
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.equal(getDownloadedTrackCount(), 1);
    assert.equal(route.remoteUpdated, remoteUpdated);
    assert.equal(route.description, 'Updated description');
    assert.deepEqual(Array.from(route.points[0]), [1, 2]);
    assert.equal(route.pois[0].caption, 'Foto');
});

test('legacy remote track updates preserve local private metadata', async () => {
    const remoteUpdated = '2026-11-24 15:00:00.000Z';
    let patchedRoute;
    const { context, getDownloadedTrackCount } = routeSyncContext({
        routes: [{
            id: 10,
            remoteId: 'remote-10',
            remoteServer: 'https://server.example',
            remoteUpdated: '2026-11-23 15:00:00.000Z',
            kind: 'recorded',
            name: 'Legacy route',
            description: 'Keep this description',
            pois: [{ lat: 1, lng: 2, caption: 'Local photo' }],
            points: [[0, 0]],
            dirty: false
        }],
        remote: [{
            id: 'remote-10',
            clientId: 10,
            track: 'legacy.json',
            updated: remoteUpdated,
            createdBy: 'Rider',
            kind: 'recorded',
            name: 'Legacy route'
        }],
        remoteTrackData: [[3, 4], [5, 6]],
        cloudApi: async (path, method, body) => {
            if (path.endsWith('/remote-10')) {
                patchedRoute = body;
                return { id: 'remote-10', updated: remoteUpdated };
            }
            return { token: 'file-token' };
        }
    });

    await context.syncRoutes();

    const [route] = context.getSavedRoutes();
    assert.equal(getDownloadedTrackCount(), 1);
    assert.equal(route.remoteUpdated, remoteUpdated);
    assert.equal(route.description, 'Keep this description');
    assert.equal(route.pois[0].caption, 'Local photo');
    assert.deepEqual(Array.from(route.points[0]), [3, 4]);
    assert.equal(patchedRoute.description, 'Keep this description');
});

test('missing routes without GPS points are excluded from GPX export', async () => {
    const trashedIds = [];
    const { context, downloads, remoteDeletionDialogs } = routeSyncContext({
        routes: [
            {
                id: 101,
                remoteId: 'remote-gps',
                remoteServer: 'https://server.example',
                name: 'GPS route',
                activityType: 'mtb',
                points: [[40, -3]]
            },
            {
                id: 102,
                remoteId: 'remote-unlocated',
                remoteServer: 'https://server.example',
                name: 'Unlocated route',
                activityType: 'mtb',
                points: [[null, null, null]]
            }
        ],
        moveRouteToTrash: async id => { trashedIds.push(id); return true; }
    });

    await context.syncRoutes();

    assert.equal(downloads.length, 1);
    assert.match(downloads[0][1], /GPS route/);
    assert.doesNotMatch(downloads[0][1], /Unlocated route/);
    assert.deepEqual(trashedIds, [101, 102]);
    assert.deepEqual(Array.from(context.getSavedRoutes()), []);
});

test('a queued sync does not run for a different account after its delay', async () => {
    let resolveInventory;
    let signalInventoryStarted;
    let inventoryCalls = 0;
    const inventoryStarted = new Promise(resolve => { signalInventoryStarted = resolve; });
    const { context, cloud } = routeSyncContext({
        fetchRemoteRoutes: () => {
            inventoryCalls++;
            if (inventoryCalls === 1) {
                signalInventoryStarted();
                return new Promise(resolve => { resolveInventory = resolve; });
            }
            return Promise.resolve({ records: [], fullAudit: true });
        }
    });
    let queuedCallback;
    context.setTimeout = callback => { queuedCallback = callback; return 1; };

    const firstSync = context.syncRoutes();
    await inventoryStarted;
    await context.syncRoutes(true);
    cloud.uid = 'user-b';
    cloud.authGeneration++;
    resolveInventory({ records: [], fullAudit: true });
    await firstSync;

    assert.equal(typeof queuedCallback, 'function');
    queuedCallback();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(inventoryCalls, 1);
});

test('a queued sync for the same account runs once after the current sync', async () => {
    let resolveFirstInventory;
    let signalFirstInventoryStarted;
    let signalSecondRender;
    let inventoryCalls = 0;
    let renderCalls = 0;
    const firstInventoryStarted = new Promise(resolve => { signalFirstInventoryStarted = resolve; });
    const secondRender = new Promise(resolve => { signalSecondRender = resolve; });
    const { context } = routeSyncContext({
        fetchRemoteRoutes: () => {
            inventoryCalls++;
            if (inventoryCalls === 1) {
                signalFirstInventoryStarted();
                return new Promise(resolve => { resolveFirstInventory = resolve; });
            }
            return Promise.resolve({ records: [], fullAudit: true });
        }
    });
    context.renderSavedRoutes = () => {
        renderCalls++;
        if (renderCalls === 2) signalSecondRender();
    };
    let queuedCallback;
    context.setTimeout = callback => { queuedCallback = callback; return 1; };

    const firstSync = context.syncRoutes();
    await firstInventoryStarted;
    await context.syncRoutes();
    resolveFirstInventory({ records: [], fullAudit: true });
    await firstSync;

    assert.equal(typeof queuedCallback, 'function');
    queuedCallback();
    await secondRender;
    assert.equal(inventoryCalls, 2);
});

test('registration creates the account and requests a six-digit OTP without starting a session', async () => {
    const calls = [];
    const { context } = cloudContext(async (requestPath, method, body) => {
        calls.push({ requestPath, method, body });
        if (requestPath === '/api/collections/users/records') return { id: 'user-1' };
        if (requestPath === '/api/collections/users/request-otp') return { otpId: 'otp-1' };
        throw new Error(`Unexpected request: ${requestPath}`);
    });
    const fields = new Map([
        ['acc-email', { value: 'rider@example.com' }],
        ['acc-pass', { value: 'secure-password' }],
        ['acc-otp-message', { textContent: '' }],
        ['acc-otp-resend', { disabled: false }]
    ]);
    context.$ = id => fields.get(id) || null;
    context.Cloud.clearSession = function () {
        this.sessionActive = false;
        this.authGeneration++;
    };
    context.renderAccount = () => {};
    context.toast = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
        context
    );

    await context.accAuth(true);

    assert.equal(calls.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].body)), {
        email: 'rider@example.com',
        password: 'secure-password',
        passwordConfirm: 'secure-password'
    });
    assert.equal(calls[1].requestPath, '/api/collections/users/request-otp');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[1].body)), { email: 'rider@example.com' });
    assert.equal(context.Cloud.loggedIn(), false);
    assert.equal(fields.get('acc-otp-message').textContent, 'Código enviado. Revisa también la carpeta de spam.');
});

test('authentication reports timeout, network and secure-storage failures separately', async () => {
    const cases = [
        { code: 'CLOUD_TIMEOUT', message: /tardó demasiado/ },
        { code: 'CLOUD_NETWORK_ERROR', message: /red.*certificado/ },
        { code: 'CLOUD_SECURE_STORAGE_ERROR', message: /almacenamiento seguro/ }
    ];

    for (const failure of cases) {
        const toasts = [];
        const { context } = cloudContext(async () => {
            const error = new Error('technical failure');
            error.code = failure.code;
            throw error;
        });
        context.$ = id => ({
            'acc-email': { value: 'rider@example.com' },
            'acc-pass': { value: 'secure-password' },
            'profile-location-input': { value: '' }
        })[id] || null;
        context.Cloud.clearSession = function () {
            this.sessionActive = false;
            this.authGeneration++;
        };
        context.toast = message => toasts.push(message);
        context.console = { warn() {} };
        vm.runInContext(
            sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
            context
        );

        await context.accAuth(false);

        assert.match(toasts[0], failure.message, failure.code);
    }

    const toasts = [];
    const { context } = cloudContext(async () => {
        throw new Error('cloud API should not be called');
    });
    context.MTBNativeApp = {
        isNativePlatform: () => true,
        async removeSecureItem() { throw new Error('keystore unavailable'); }
    };
    context.$ = id => ({
        'acc-email': { value: 'rider@example.com' },
        'acc-pass': { value: 'secure-password' },
        'profile-location-input': { value: '' }
    })[id] || null;
    context.toast = message => toasts.push(message);
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
        context
    );

    await context.accAuth(false);

    assert.match(toasts[0], /almacenamiento seguro/);
});

test('password reset request uses the standard endpoint without revealing whether the email exists', async () => {
    const { context, calls, elements } = passwordResetContext();

    await context.requestAccountPasswordReset();

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/api/collections/users/request-password-reset');
    assert.equal(calls[0][1], 'POST');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0][2])), { email: 'rider@example.com' });
    assert.equal(calls[0][3].server, 'https://server.example');
    assert.match(elements.get('acc-password-reset-request-status').textContent, /Si el correo está asociado a una cuenta/);
    assert.doesNotMatch(elements.get('acc-password-reset-request-status').textContent, /rider@example\.com/);
});

test('password reset request does not contact the server while offline', async () => {
    const { context, calls, elements } = passwordResetContext({ online: false });

    await context.requestAccountPasswordReset();

    assert.equal(calls.length, 0);
    assert.match(elements.get('acc-password-reset-request-status').textContent, /Conéctate a internet/);
});

test('password reset confirmation rejects mismatched passwords without sending a request', async () => {
    const { context, calls, elements } = passwordResetContext();
    vm.runInContext("accountPasswordResetToken = 'opaque-reset-token';", context);
    elements.get('acc-password-reset-new').value = 'new-password';
    elements.get('acc-password-reset-confirmation').value = 'different-password';
    let prevented = false;

    await context.confirmAccountPasswordReset({ preventDefault() { prevented = true; } });

    assert.equal(prevented, true);
    assert.equal(calls.length, 0);
    assert.match(elements.get('acc-password-reset-confirm-status').textContent, /no coinciden/);
});

test('password reset confirmation submits the token and replaces the login form on success', async () => {
    const { context, calls, elements } = passwordResetContext();
    vm.runInContext("accountPasswordResetToken = 'opaque-reset-token';", context);
    elements.get('acc-form').hidden = true;
    elements.get('acc-password-reset-new').value = 'new-password';
    elements.get('acc-password-reset-confirmation').value = 'new-password';

    await context.confirmAccountPasswordReset({ preventDefault() {} });

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/api/collections/users/confirm-password-reset');
    assert.equal(calls[0][1], 'POST');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0][2])), {
        token: 'opaque-reset-token',
        password: 'new-password',
        passwordConfirm: 'new-password'
    });
    assert.equal(elements.get('acc-password-reset-confirm').hidden, true);
    assert.equal(elements.get('acc-form').hidden, false);
    assert.equal(elements.get('acc-form').style.display, 'block');
    assert.equal(vm.runInContext('accountPasswordResetMode', context), false);
    assert.match(elements.get('acc-password-reset-request-status').textContent, /Contraseña actualizada/);
});

test('leaving password reset mode ignores a pending confirmation response', async () => {
    let finishRequest;
    const request = new Promise(resolve => { finishRequest = resolve; });
    const { context, elements } = passwordResetContext({ cloudApi: () => request });
    vm.runInContext(
        "accountPasswordResetToken = 'opaque-reset-token'; accountPasswordResetMode = true;",
        context
    );
    elements.get('acc-password-reset-new').value = 'new-password';
    elements.get('acc-password-reset-confirmation').value = 'new-password';

    const confirmation = context.confirmAccountPasswordReset({ preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    context.leaveAccountPasswordResetMode();
    finishRequest({});
    await confirmation;

    assert.equal(vm.runInContext('accountPasswordResetMode', context), false);
    assert.equal(elements.get('acc-password-reset-confirm').hidden, true);
    assert.equal(elements.get('acc-form').hidden, false);
    assert.equal(elements.get('acc-password-reset-submit').disabled, false);
    assert.equal(elements.get('acc-password-reset-request-status').textContent, '');
});

test('password reset token is read from the URL fragment and removed from browser history', () => {
    const { context, elements, replacedUrls, visitedPages } = passwordResetContext();
    context.window.location.href = 'https://app.example/profile?tab=account#password-reset=opaque-token';

    context.initializeAccountPasswordReset();

    assert.equal(elements.get('acc-password-reset-confirm').hidden, false);
    assert.equal(elements.get('acc-form').hidden, true);
    assert.deepEqual(replacedUrls, ['/profile?tab=account']);
    assert.deepEqual(visitedPages, [4]);
    assert.equal(vm.runInContext('accountPasswordResetToken', context), 'opaque-token');
});

test('password reset initialization ignores malformed URLs', () => {
    const { context, elements, replacedUrls, visitedPages } = passwordResetContext();

    assert.doesNotThrow(() => context.initializeAccountPasswordReset('not a valid URL'));

    assert.equal(elements.get('acc-password-reset-confirm').hidden, true);
    assert.equal(elements.get('acc-form').hidden, false);
    assert.deepEqual(replacedUrls, []);
    assert.deepEqual(visitedPages, []);
    assert.equal(vm.runInContext('accountPasswordResetToken', context), '');
});

test('Android password reset custom link opens the confirmation screen', () => {
    const { context, elements, replacedUrls, visitedPages } = passwordResetContext();

    context.initializeAccountPasswordReset('sendamtb://password-reset?token=android-token');

    assert.equal(elements.get('acc-password-reset-confirm').hidden, false);
    assert.equal(elements.get('acc-form').hidden, true);
    assert.deepEqual(replacedUrls, []);
    assert.deepEqual(visitedPages, [4]);
    assert.equal(vm.runInContext('accountPasswordResetToken', context), 'android-token');
});

test('Android App Link HTTPS URL opens the confirmation screen', () => {
    const { context, elements, replacedUrls, visitedPages } = passwordResetContext();

    context.initializeAccountPasswordReset('https://mtbpro.ddns.net/#password-reset=app-link-token');

    assert.equal(elements.get('acc-password-reset-confirm').hidden, false);
    assert.equal(elements.get('acc-form').hidden, true);
    assert.deepEqual(replacedUrls, []);
    assert.deepEqual(visitedPages, [4]);
    assert.equal(vm.runInContext('accountPasswordResetToken', context), 'app-link-token');
});

test('Android manifest declares the password reset custom URL', () => {
    const manifest = fs.readFileSync(
        path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        'utf8'
    );

    assert.match(manifest, /android\.intent\.action\.VIEW/);
    assert.match(manifest, /android\.intent\.category\.BROWSABLE/);
    assert.match(manifest, /android:scheme="sendamtb"/);
    assert.match(manifest, /android:host="password-reset"/);
    assert.match(manifest, /android:autoVerify="true"/);
    assert.match(manifest, /android:scheme="https"/);
    assert.match(manifest, /android:host="mtbpro\.ddns\.net"/);
});

test('registration does not require profile or avatar controls', async () => {
    const calls = [];
    const { context } = cloudContext(async (requestPath, method, body) => {
        calls.push({ requestPath, method, body });
        if (requestPath === '/api/collections/users/records') return { id: 'user-1' };
        if (requestPath === '/api/collections/users/request-verification') return {};
        if (requestPath === '/api/collections/users/auth-with-password') {
            return { token: 'bearer-token', record: { id: 'user-1', email: 'rider@example.com', nickname: '' } };
        }
        throw new Error(`Unexpected request: ${requestPath}`);
    });
    const fields = new Map([
        ['acc-email', { value: 'rider@example.com' }],
        ['acc-pass', { value: 'secure-password' }]
    ]);
    context.$ = id => fields.get(id) || null;
    context.Cloud.clearSession = function () {
        this.sessionActive = false;
        this.authGeneration++;
    };
    context.renderAccountProfile = () => {};
    context.syncPendingAccountAvatar = async () => {};
    context.syncCloudPreferences = async () => {};
    context.renderAccount = () => {};
    context.restoreGroup = async () => {};
    context.syncRoutes = () => {};
    context.syncSharedPois = async () => true;
    context.pendingSharedPoiCount = () => 0;
    context.poiSyncPendingMessage = () => '';
    context.toast = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
        context
    );

    await context.accAuth(true);

    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].body)), {
        email: 'rider@example.com',
        password: 'secure-password',
        passwordConfirm: 'secure-password'
    });
});

test('registration remains pending and reports OTP delivery failure without logging in', async () => {
    const calls = [];
    const { context } = cloudContext(async (requestPath, method, body) => {
        calls.push({ requestPath, method, body });
        if (requestPath === '/api/collections/users/records') return { id: 'user-1' };
        if (requestPath === '/api/collections/users/request-otp') {
            throw Object.assign(new Error('SMTP unavailable'), { status: 500 });
        }
        throw new Error(`Unexpected request: ${requestPath}`);
    });
    const fields = new Map([
        ['acc-email', { value: 'rider@example.com' }],
        ['acc-pass', { value: 'secure-password' }],
        ['acc-otp-message', { textContent: '' }],
        ['acc-otp-resend', { disabled: false }]
    ]);
    context.$ = id => fields.get(id) || null;
    context.renderAccount = () => {};
    context.toast = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
        context
    );

    await context.accAuth(true);

    assert.deepEqual(calls.map(call => call.requestPath), [
        '/api/collections/users/records',
        '/api/collections/users/request-otp'
    ]);
    assert.equal(context.Cloud.loggedIn(), false);
    assert.match(fields.get('acc-otp-message').textContent, /cuenta fue creada/i);
    assert.match(fields.get('acc-otp-message').textContent, /Reenviar código/i);
    assert.equal(fields.get('acc-otp-resend').disabled, false);
    assert.ok(context.localStorage.getItem('senda_pending_account_otp'));
});

test('login does not report success when the session changes during outbox flush', async () => {
    let signalFlush;
    let finishFlush;
    const flushStarted = new Promise(resolve => { signalFlush = resolve; });
    const flushGate = new Promise(resolve => { finishFlush = resolve; });
    const toasts = [];
    const { context } = cloudContext(async requestPath => {
        assert.equal(requestPath, '/api/collections/users/auth-with-password');
        return {
            token: 'bearer-token',
            record: { id: 'user-1', email: 'rider@example.com', nickname: 'Rider' }
        };
    });
    const fields = new Map([
        ['acc-email', { value: 'rider@example.com' }],
        ['acc-pass', { value: 'secure-password' }]
    ]);
    context.$ = id => fields.get(id) || null;
    context.syncOutboxEnqueue = () => {};
    context.syncOutboxFlush = async () => {
        signalFlush();
        await flushGate;
    };
    context.renderAccountProfile = () => {};
    context.renderAccount = () => {};
    context.toast = message => toasts.push(message);
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
        context
    );

    const login = context.accAuth(false);
    await flushStarted;
    await context.Cloud.clearSession();
    finishFlush();
    await login;

    assert.equal(toasts.some(message => /Sesión iniciada/.test(message)), false);
    assert.match(toasts[0], /cambió durante el inicio de sesión/i);
});

test('session refresh picks up a completed email verification', async () => {
    const { context } = cloudContext(async requestPath => {
        assert.equal(requestPath, '/api/collections/users/auth-refresh');
        return {
            token: 'refreshed-token',
            record: { id: 'user-1', email: 'rider@example.com', verified: true }
        };
    });
    context.Cloud.setSession({ id: 'user-1', email: 'rider@example.com', verified: false }, 'token');

    await context.Cloud.refreshSession();

    assert.equal(context.Cloud.emailVerified, true);
    await context.Cloud.clearSession();
    assert.equal(context.Cloud.emailVerified, false);
});

test('unverified account can request another verification email', async () => {
    const calls = [];
    const { context } = cloudContext(async (requestPath, method, body, options) => {
        calls.push({ requestPath, method, body, options });
        return {};
    });
    const fields = new Map([
        ['acc-resend-verification', { disabled: false }],
        ['acc-verification-message', { textContent: '' }]
    ]);
    context.$ = id => fields.get(id) || null;
    context.Cloud.setSession({ id: 'user-1', email: 'rider@example.com', verified: false }, 'token');
    vm.runInContext(
        sourceBetween('async function resendAccountVerification()', '\nasync function refreshAccountVerification()'),
        context
    );

    await context.resendAccountVerification();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].requestPath, '/api/collections/users/request-verification');
    assert.equal(calls[0].body.email, 'rider@example.com');
    assert.equal(calls[0].options.server, 'https://server.example');
    assert.match(fields.get('acc-verification-message').textContent, /Correo enviado/);
});

test('manual account sync shows progress and returns to the ready state when complete', async () => {
    const { context } = cloudContext();
    const classes = new Set();
    const label = { textContent: 'Sincronizar' };
    const attributes = {};
    const button = {
        disabled: true,
        title: '',
        classList: {
            toggle(name, enabled) {
                if (enabled) classes.add(name);
                else classes.delete(name);
            },
            contains(name) { return classes.has(name); }
        },
        querySelector(selector) {
            return selector === '.profile-manual-sync-label' ? label : null;
        },
        setAttribute(name, value) { attributes[name] = value; }
    };
    context.$ = id => id === 'profile-manual-sync' ? button : null;
    context.navigator = { onLine: true };
    context.toast = () => {};
    context.pendingSharedPoiCount = () => 0;
    context.poiSyncPendingMessage = () => '';
    let outboxStatus = { inFlight: false };
    context.syncOutboxStatus = () => outboxStatus;
    vm.runInContext(
        sourceBetween('let manualAccountSyncInFlight = false;', '\nfunction renderAccount()'),
        context
    );

    context.renderProfileManualSyncButton();
    assert.equal(button.disabled, true);
    assert.equal(button.title, 'Inicia sesión para sincronizar');
    context.Cloud.setSession({ id: 'user-1', nickname: 'Rider' }, 'token');
    context.renderProfileManualSyncButton();
    assert.equal(button.disabled, false);
    assert.equal(label.textContent, 'Sincronizar ahora');

    outboxStatus = { inFlight: true };
    context.renderProfileManualSyncButton();
    assert.equal(button.disabled, true);
    assert.equal(label.textContent, 'Sincronizando automáticamente…');
    outboxStatus = { inFlight: false };
    context.renderProfileManualSyncButton();

    let finishPreferences;
    let signalStarted;
    const started = new Promise(resolve => { signalStarted = resolve; });
    const calls = [];
    context.syncCloudPreferences = () => {
        calls.push('preferences');
        signalStarted();
        return new Promise(resolve => { finishPreferences = resolve; });
    };
    context.syncRoutes = async manual => { calls.push(manual ? 'routes-manual' : 'routes'); };
    context.restoreGroup = async () => { calls.push('group'); };
    context.syncSharedPois = async () => { calls.push('pois'); return true; };

    const sync = context.syncAccountManually();
    await started;
    assert.equal(button.disabled, true);
    assert.equal(button.title, 'Sincronizando…');
    assert.equal(label.textContent, 'Sincronizando…');
    assert.equal(attributes['aria-busy'], 'true');
    assert.equal(classes.has('is-syncing'), true);

    finishPreferences(true);
    await sync;

    assert.deepEqual(calls, ['preferences', 'routes-manual', 'group', 'pois']);
    assert.equal(button.disabled, false);
    assert.equal(button.title, 'Sincronizar ahora');
    assert.equal(label.textContent, 'Sincronizar ahora');
    assert.equal(attributes['aria-busy'], 'false');
    assert.equal(classes.has('is-syncing'), false);
});

test('login discards a bearer token after the configured server changes', async () => {
    let resolvePassword;
    const calls = [];
    const { context } = cloudContext((requestPath) => {
        calls.push(requestPath);
        if (requestPath.includes('auth-with-password')) {
            return new Promise(resolve => { resolvePassword = resolve; });
        }
        throw new Error('Unexpected request');
    });
    const fields = new Map([
        ['acc-nickname', { value: '' }],
        ['acc-email', { value: 'rider@example.com' }],
        ['acc-pass', { value: 'password' }],
        ['acc-weight', { value: '' }],
        ['acc-height', { value: '' }],
        ['acc-age', { value: '' }],
        ['acc-register-avatar-file', { files: [{ type: 'image/png', size: 10 }], value: 'avatar.png' }]
    ]);
    context.$ = id => fields.get(id);
    context.accountAvatarToJpeg = () => { throw new Error('Login must not process the registration avatar'); };
    context.toast = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
        context
    );

    const login = vm.runInContext('accAuth(false)', context);
    context.Cloud.setServer('https://other.example');
    const auth = { token: 'bearer-token', record: { id: 'user-a' } };
    resolvePassword(auth);
    await login;

    assert.equal(context.localStorage.getItem('mtb_pro_token'), null);
    assert.deepEqual(calls, ['/api/collections/users/auth-with-password']);
});

test('login discards an authentication response after the configured server changes', async () => {
    let resolvePassword;
    const { context } = cloudContext(requestPath => {
        if (requestPath.includes('auth-with-password')) return new Promise(resolve => { resolvePassword = resolve; });
        throw new Error('Unexpected request');
    });
    const fields = new Map([
        ['acc-nickname', { value: '' }],
        ['acc-email', { value: 'rider@example.com' }],
        ['acc-pass', { value: 'password' }],
        ['acc-weight', { value: '' }],
        ['acc-height', { value: '' }],
        ['acc-age', { value: '' }]
    ]);
    context.$ = id => fields.get(id);
    context.toast = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        sourceBetween('function ensureAuthServer(server, generation)', '\nasync function saveAccountNickname()'),
        context
    );

    const login = vm.runInContext('accAuth(false)', context);
    context.Cloud.setServer('https://other.example');
    resolvePassword({ token: 'bearer-token', record: { id: 'user-a' } });
    await login;

    assert.equal(context.Cloud.loggedIn(), false);
    assert.equal(context.Cloud.uid, '');
    assert.equal(context.localStorage.getItem('mtb_pro_token'), null);
});

test('restoring a session on reconnect precedes authenticated syncs', async () => {
    const { context } = cloudContext();
    const events = [];
    context.Cloud.sessionActive = false;
    context.Cloud.loggedIn = () => context.Cloud.sessionActive;
    context.Cloud.restoreSession = async () => {
        events.push('restore');
        context.Cloud.sessionActive = true;
        return { id: 'user-1' };
    };
    context.renderAccountProfile = () => events.push('profile');
    context.renderAccount = () => events.push('account');
    context.syncCloudPreferences = () => events.push('preferences');
    context.restoreGroup = () => events.push('group');
    context.syncing = false;
    context.syncRoutes = async () => events.push('routes');
    context.syncSharedPois = () => events.push('pois');
    context.accAuthInFlight = false;
    vm.runInContext(sourceBetween('async function syncWhenOnline()', '\nfunction initAccount()'), context);

    await context.syncWhenOnline();
    assert.deepEqual(events, ['restore', 'profile', 'account', 'group', 'preferences', 'routes', 'pois']);
});

test('automatic account sync polls while visible, online, and authenticated', async () => {
    const { context } = cloudContext();
    let intervalCallback;
    const calls = [];
    context.window = {
        setInterval(callback, delay) {
            intervalCallback = callback;
            assert.equal(delay, 2 * 60 * 1000);
        }
    };
    context.document = { visibilityState: 'visible' };
    context.Cloud.loggedIn = () => true;
    context.syncWhenOnline = async () => { calls.push('sync'); };
    vm.runInContext(
        sourceBetween('const CLOUD_AUTO_SYNC_INTERVAL_MS', '\nfunction enqueueRestoredSessionSync(record)'),
        context
    );

    context.startAutomaticCloudSync();
    intervalCallback();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['sync']);

    context.document.visibilityState = 'hidden';
    intervalCallback();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['sync']);
});

test('cold-start session restoration queues every sync domain including shared POIs', () => {
    const { context } = cloudContext();
    const queued = [];
    context.syncOutboxEnqueue = item => queued.push(item);
    context.syncOutboxFlush = async () => {};
    context.enqueueActiveAccountAvatarIfPending = () => {
        queued.push({ type: 'account-avatar' });
    };
    context.syncPendingGaragePhoto = async () => {};
    context.syncGarageMaintenance = async () => {};
    vm.runInContext(
        sourceBetween('function enqueueRestoredSessionSync(record)', '\nfunction initAccount()'),
        context
    );

    assert.equal(context.enqueueRestoredSessionSync({ id: 'user-1' }), true);
    assert.deepEqual(queued.map(item => item.type), [
        'account-avatar',
        'garage-photo',
        'preferences',
        'routes',
        'garage-maintenance',
        'group-restore',
        'shared-pois'
    ]);
});

test('reconnect does not restore a session while login is in progress', async () => {
    const { context } = cloudContext();
    let restoreCount = 0;
    context.Cloud.loggedIn = () => false;
    context.Cloud.restoreSession = async () => {
        restoreCount++;
        return null;
    };
    context.accAuthInFlight = true;
    context.syncSharedPois = () => {};
    vm.runInContext(sourceBetween('async function syncWhenOnline()', '\nfunction initAccount()'), context);

    await context.syncWhenOnline();
    assert.equal(restoreCount, 0);
});

test('logout clears only the local device session without calling the server', async () => {
    const calls = [];
    const { context } = cloudContext(async (...args) => {
        calls.push(args);
        return { ok: true };
    });
    const toasts = [];
    context.Cloud.setSession({ id: 'user-1' });
    context.stopGroup = async () => {};
    context.renderFriends = () => {};
    context.renderAccount = () => {};
    context.toast = message => toasts.push(message);
    vm.runInContext(
        `let logoutInFlight = false;\n${sourceBetween('async function logoutCloudAccount()', 'function toggleAccountDeleteForm(')}`,
        context
    );

    await context.logoutCloudAccount();

    assert.deepEqual(calls, []);
    assert.equal(context.Cloud.loggedIn(), false);
    assert.equal(context.Cloud.uid, '');
    assert.match(toasts[0], /cerrada en este dispositivo/i);
    assert.match(toasts[0], /datos siguen guardados/i);
});

test('logout works offline because it does not depend on remote revocation', async () => {
    const { context } = cloudContext(async () => {
        throw new Error('network unavailable');
    });
    context.Cloud.setSession({ id: 'user-1' });
    context.stopGroup = async () => {};
    context.renderFriends = () => {};
    context.renderAccount = () => {};
    context.toast = () => {};
    vm.runInContext(
        `let logoutInFlight = false;\n${sourceBetween('async function logoutCloudAccount()', 'function toggleAccountDeleteForm(')}`,
        context
    );

    await context.logoutCloudAccount();
    assert.equal(context.Cloud.loggedIn(), false);
});

test('a late group stop does not clear a session created on another server', async () => {
    let resolveStop;
    const groupStopStarted = new Promise(resolve => { resolveStop = resolve; });
    const { context } = cloudContext();
    context.Cloud.setSession({ id: 'user-a' });
    context.stopGroup = () => groupStopStarted;
    context.renderFriends = () => {};
    context.renderAccount = () => {};
    context.toast = () => {};
    vm.runInContext(
        `let logoutInFlight = false;\n${sourceBetween('async function logoutCloudAccount()', '\nfunction initSettings(')}`,
        context
    );

    const logout = context.logoutCloudAccount();
    await new Promise(resolve => setImmediate(resolve));
    context.Cloud.clearSession();
    context.Cloud.setServer('https://other.example');
    context.Cloud.setSession({ id: 'user-b' });
    resolveStop();
    await logout;

    assert.equal(context.Cloud.loggedIn(), true);
    assert.equal(context.Cloud.uid, 'user-b');
});

test('only one logout can wait for group shutdown at a time', async () => {
    let resolveStop;
    let stopCount = 0;
    const groupStopStarted = new Promise(resolve => { resolveStop = resolve; });
    const { context } = cloudContext();
    context.Cloud.setSession({ id: 'user-a' });
    context.stopGroup = () => {
        stopCount++;
        return groupStopStarted;
    };
    context.renderFriends = () => {};
    context.renderAccount = () => {};
    context.toast = () => {};
    vm.runInContext(
        `let logoutInFlight = false;\n${sourceBetween('async function logoutCloudAccount()', '\nfunction initSettings(')}`,
        context
    );

    const firstLogout = context.logoutCloudAccount();
    await new Promise(resolve => setImmediate(resolve));
    await context.logoutCloudAccount();
    assert.equal(stopCount, 1);
    resolveStop();
    await firstLogout;
});

test('a failed group shutdown does not block device-local logout', async () => {
    const { context } = cloudContext();
    context.Cloud.setSession({ id: 'user-a', groupCode: 'group-a' });
    context.localStorage.setItem('mtb_pro_group_joined', 'group-a');
    context.stopGroup = async () => { throw new Error('group unavailable'); };
    context.renderFriends = () => {};
    context.renderAccount = () => {};
    context.toast = () => {};
    context.console = { warn() {} };
    vm.runInContext(
        `let logoutInFlight = false;\n${sourceBetween('async function logoutCloudAccount()', 'function toggleAccountDeleteForm(')}`,
        context
    );

    await context.logoutCloudAccount();

    assert.equal(context.Cloud.loggedIn(), false);
});


test('cloud API OTP endpoints do not refresh or attach an existing session', async () => {
    const calls = [];
    const requests = [];
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server.example',
            async ensureFreshSession() { calls.push('refresh'); throw new Error('stale session'); },
            async getSessionToken() { calls.push('token'); throw new Error('stale session'); }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        fetch: async (url, options) => {
            requests.push({ path: new URL(url).pathname, authorization: options.headers.Authorization });
            return { ok: true, status: 200, json: async () => ({ otpId: 'otp-id', token: 'auth-token', record: { id: 'user-1' } }) };
        }
    });
    loadCloudApi(context);

    await context.cloudApi('/api/collections/users/request-otp', 'POST', { email: 'rider@example.com' });
    await context.cloudApi('/api/collections/users/auth-with-otp', 'POST', { otpId: 'otp-id', password: '123456' });

    assert.deepEqual(calls, []);
    assert.deepEqual(requests, [
        { path: '/api/collections/users/request-otp', authorization: undefined },
        { path: '/api/collections/users/auth-with-otp', authorization: undefined }
    ]);
});

test('auth-refresh keeps its bearer token while skipping recursive session refresh', async () => {
    const calls = [];
    let requestOptions;
    const context = vm.createContext({
        APP_CONFIG: {},
        CLOUD_TIMEOUT_MS: 1000,
        Cloud: {
            server: 'https://server.example',
            async ensureFreshSession() { calls.push('refresh'); },
            async getSessionToken() { calls.push('token'); return 'current-token'; }
        },
        AbortController,
        FormData,
        URL,
        clearTimeout,
        localStorage: { getItem() { return null; } },
        setTimeout,
        fetch: async (_url, options) => {
            requestOptions = options;
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    loadCloudApi(context);

    await context.cloudApi('/api/collections/users/auth-refresh', 'POST');

    assert.deepEqual(calls, ['token']);
    assert.equal(requestOptions.headers.Authorization, 'current-token');
});
