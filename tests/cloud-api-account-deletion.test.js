'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud-api.js'), 'utf8');

function createCloudApiContext(options = {}) {
    let fetchCalls = 0;
    const stored = new Map();
    const localStorage = options.localStorage || {
        getItem(key) { return stored.has(key) ? stored.get(key) : null; },
        setItem(key, value) { stored.set(key, String(value)); },
        removeItem(key) { stored.delete(key); }
    };
    const cloud = {
        server: 'http://127.0.0.1:8092',
        accountDeletionInProgress: false,
        async getSessionToken() { return ''; },
        async ensureFreshSession() {
            if (options.ensureFreshSession) await options.ensureFreshSession();
        }
    };
    const context = vm.createContext({
        APP_CONFIG: { allowLocalHttpServer: true },
        Cloud: cloud,
        localStorage,
        navigator: options.navigator,
        URL,
        FormData,
        AbortController,
        setTimeout,
        clearTimeout,
        dashboardSetServerStatus() {},
        fetch: (...args) => {
            fetchCalls++;
            return options.fetch(...args);
        }
    });
    vm.runInContext(source, context);
    return {
        context,
        cloud,
        localStorage,
        get fetchCalls() { return fetchCalls; }
    };
}

function createCrossTabLockManager() {
    let activeReaders = 0;
    let activeWriter = false;
    const queue = [];
    function pump() {
        if (activeWriter || !queue.length) return;
        if (queue[0].mode === 'exclusive') {
            if (activeReaders) return;
            const request = queue.shift();
            activeWriter = true;
            Promise.resolve().then(request.callback).then(request.resolve, request.reject).finally(() => {
                activeWriter = false;
                pump();
            });
            return;
        }
        while (queue.length && queue[0].mode === 'shared' && !activeWriter) {
            const request = queue.shift();
            activeReaders++;
            Promise.resolve().then(request.callback).then(request.resolve, request.reject).finally(() => {
                activeReaders--;
                pump();
            });
        }
    }
    return {
        request(name, options, callback) {
            return new Promise((resolve, reject) => {
                queue.push({ mode: options.mode, callback, resolve, reject });
                pump();
            });
        }
    };
}

test('a deletion marker in shared storage blocks cloud requests in another tab', async () => {
    const sharedStorage = createCloudApiContext({
        fetch: async () => ({ ok: true, status: 200, async json() { return {}; } })
    }).localStorage;
    const deletingTab = createCloudApiContext({
        localStorage: sharedStorage,
        fetch: async () => ({ ok: true, status: 200, async json() { return {}; } })
    });
    const otherTab = createCloudApiContext({
        localStorage: sharedStorage,
        fetch: async () => ({ ok: true, status: 200, async json() { return {}; } })
    });
    deletingTab.localStorage.setItem(
        'senda-mtb-account-delete-cleanup-v1',
        JSON.stringify({ server: 'http://127.0.0.1:8092', uid: 'user-1', status: 'requesting' })
    );

    await assert.rejects(
        otherTab.context.cloudApi('/api/collections/routes/records'),
        /se está eliminando/
    );
    assert.equal(otherTab.fetchCalls, 0);

    deletingTab.localStorage.removeItem('senda-mtb-account-delete-cleanup-v1');
    await otherTab.context.cloudApi('/api/collections/routes/records');
    assert.equal(otherTab.fetchCalls, 1);
});

test('exclusive account deletion waits for cloud requests already running in another tab', async () => {
    const locks = createCrossTabLockManager();
    let releaseRead;
    let readStarted;
    let deleteFetchCalls = 0;
    const readWasStarted = new Promise(resolve => { readStarted = resolve; });
    const inFlightTab = createCloudApiContext({
        navigator: { locks },
        fetch: () => {
            readStarted();
            return new Promise(resolve => { releaseRead = resolve; });
        }
    });
    const deletingTab = createCloudApiContext({
        navigator: { locks },
        fetch: async () => {
            deleteFetchCalls++;
            return { ok: true, status: 200, async json() { return {}; } };
        }
    });

    const readRequest = inFlightTab.context.cloudApi('/api/collections/routes/records');
    await readWasStarted;
    const deleteRequest = deletingTab.context.cloudApi(
        '/api/mtb/account/delete',
        'POST',
        { password: 'test' },
        { server: 'http://127.0.0.1:8092' }
    );
    await Promise.resolve();
    assert.equal(deleteFetchCalls, 0);

    releaseRead({ ok: true, status: 200, async json() { return {}; } });
    await Promise.all([readRequest, deleteRequest]);
    assert.equal(deleteFetchCalls, 1);
});

test('a queued account deletion rechecks its marker before sending the request', async () => {
    const locks = createCrossTabLockManager();
    const sharedStorage = createCloudApiContext({
        fetch: async () => ({ ok: true, status: 200, async json() { return {}; } })
    }).localStorage;
    let releaseRead;
    let readStarted;
    let deleteFetchCalls = 0;
    const readWasStarted = new Promise(resolve => { readStarted = resolve; });
    const inFlightTab = createCloudApiContext({
        navigator: { locks },
        localStorage: sharedStorage,
        fetch: () => {
            readStarted();
            return new Promise(resolve => { releaseRead = resolve; });
        }
    });
    const deletingTab = createCloudApiContext({
        navigator: { locks },
        localStorage: sharedStorage,
        fetch: async () => {
            deleteFetchCalls++;
            return { ok: true, status: 200, async json() { return {}; } };
        }
    });
    const readRequest = inFlightTab.context.cloudApi('/api/collections/routes/records');
    await readWasStarted;
    sharedStorage.setItem(
        'senda-mtb-account-delete-cleanup-v1',
        JSON.stringify({ operationId: 'delete-op', status: 'requesting' })
    );
    const deleteRequest = deletingTab.context.cloudApi(
        '/api/mtb/account/delete',
        'POST',
        { password: 'test' },
        { server: 'http://127.0.0.1:8092', accountDeletionOperationId: 'delete-op' }
    );
    sharedStorage.removeItem('senda-mtb-account-delete-cleanup-v1');
    releaseRead({ ok: true, status: 200, async json() { return {}; } });

    await readRequest;
    await assert.rejects(
        deleteRequest,
        error => error.code === 'CLOUD_ACCOUNT_DELETION_CANCELLED'
            && error.requestNotSent === true
    );
    assert.equal(deleteFetchCalls, 0);
});

test('account deletion fails before fetch when cross-tab locks are unavailable', async () => {
    const client = createCloudApiContext({
        fetch: async () => ({ ok: true, status: 200, async json() { return {}; } })
    });

    await assert.rejects(
        client.context.cloudApi('/api/mtb/account/delete', 'POST', { password: 'test' }),
        error => error.code === 'CLOUD_CROSS_TAB_LOCK_UNAVAILABLE'
            && error.requestNotSent === true
    );
    assert.equal(client.fetchCalls, 0);
});

test('account deletion timeout cancels a pending cross-tab lock wait', async () => {
    let lockSignal;
    const client = createCloudApiContext({
        navigator: {
            locks: {
                request(name, options) {
                    lockSignal = options.signal;
                    return new Promise((resolve, reject) => {
                        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
                    });
                }
            }
        },
        fetch: async () => ({ ok: true, status: 200, async json() { return {}; } })
    });

    await assert.rejects(
        client.context.cloudApi(
            '/api/mtb/account/delete',
            'POST',
            { password: 'test' },
            { server: 'http://127.0.0.1:8092', timeoutMs: 1 }
        ),
        error => error.code === 'CLOUD_TIMEOUT' && error.requestNotSent === true
    );
    assert.ok(lockSignal instanceof AbortSignal);
    assert.equal(lockSignal.aborted, true);
    assert.equal(client.fetchCalls, 0);
});

test('account deletion waits for in-flight cloud responses to finish', async () => {
    let resolveFetch;
    let fetchStarted;
    const started = new Promise(resolve => { fetchStarted = resolve; });
    const client = createCloudApiContext({
        fetch: () => {
            fetchStarted();
            return new Promise(resolve => { resolveFetch = resolve; });
        }
    });

    const request = client.context.cloudApi('/api/collections/routes/records');
    await started;
    client.cloud.accountDeletionInProgress = true;
    let waitFinished = false;
    const waiting = client.context.cloudApiWaitForInFlightRequests().then(() => {
        waitFinished = true;
    });
    await Promise.resolve();
    assert.equal(waitFinished, false);

    resolveFetch({
        ok: true,
        status: 200,
        async json() { return { items: [] }; }
    });
    await request;
    await waiting;
    assert.equal(waitFinished, true);
    assert.equal(client.fetchCalls, 1);
});

test('a cloud request waiting for session refresh cannot start after deletion begins', async () => {
    let releaseRefresh;
    let refreshStarted;
    const started = new Promise(resolve => { refreshStarted = resolve; });
    const client = createCloudApiContext({
        ensureFreshSession: async () => {
            refreshStarted();
            await new Promise(resolve => { releaseRefresh = resolve; });
        },
        fetch: async () => ({ ok: true, status: 200, async json() { return {}; } })
    });

    const request = client.context.cloudApi('/api/collections/routes/records');
    await started;
    client.cloud.accountDeletionInProgress = true;
    releaseRefresh();
    await assert.rejects(request, /se está eliminando/);
    assert.equal(client.fetchCalls, 0);
});
