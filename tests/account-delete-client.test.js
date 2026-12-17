'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const cloudSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'cloud.js'), 'utf8');
const start = cloudSource.indexOf('const ACCOUNT_DELETE_CLEANUP_STORAGE_KEY');
const end = cloudSource.indexOf('function initSettings(', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);
const deleteAccountSource = cloudSource.slice(start, end);

function accountDeleteContext(cloudApi, confirmAccountDeletion = async () => true, options = {}) {
    const elements = new Map();
    for (const id of [
        'acc-delete-form', 'acc-delete-toggle', 'acc-delete-password', 'acc-delete-status',
        'acc-delete-submit', 'acc-delete-cleanup-status', 'acc-delete-cleanup-message',
        'acc-delete-cleanup-retry', 'acc-delete-cleanup-cancel'
    ]) {
        elements.set(id, {
            hidden: id === 'acc-delete-form',
            value: id === 'acc-delete-password' ? 'current password' : '',
            disabled: false,
            textContent: '',
            attributes: {},
            handlers: {},
            setAttribute(name, value) { this.attributes[name] = value; },
            addEventListener(name, handler) { this.handlers[name] = handler; },
            focus() {}
        });
    }
    const stored = new Map();
    const localStorage = {
        get length() { return stored.size; },
        getItem(key) { return stored.has(key) ? stored.get(key) : null; },
        setItem(key, value) { stored.set(key, String(value)); },
        removeItem(key) { stored.delete(key); },
        key(index) { return Array.from(stored.keys())[index] || null; }
    };
    const cloud = {
        active: true,
        server: 'https://server.example',
        uid: 'user-1',
        authGeneration: 1,
        serverSwitchInFlight: false,
        logoutInProgress: false,
        accountDeletionInProgress: false,
        clearSessionCalls: 0,
        loggedIn() { return this.active; },
        async clearSession() {
            this.clearSessionCalls++;
            this.active = false;
            this.authGeneration++;
            if (options.failSecureStorageOnce && this.clearSessionCalls === 1) {
                throw new Error('secure-storage-cleanup-failed');
            }
        }
    };
    const calls = [];
    const cleanupCalls = [];
    let localCleanupCalls = 0;
    const context = vm.createContext({
        Cloud: cloud,
        navigator: {
            onLine: true,
            locks: { async request(name, options, callback) { return callback(); } }
        },
        modal: options => confirmAccountDeletion(options),
        cloudApi: async (...args) => {
            calls.push(args);
            return cloudApi(...args);
        },
        cloudApiWaitForInFlightRequests: async () => {
            if (typeof options.waitForInFlightRequests === 'function') {
                await options.waitForInFlightRequests(cloud, localStorage);
            }
        },
        $: id => elements.get(id),
        toast() {},
        window: {
            async recordingPrepareForAccountDeletion(server, uid) {
                cleanupCalls.push(['gps-preparation', server, uid]);
                if (typeof options.recordingPrepare === 'function') {
                    await options.recordingPrepare(server, uid, localStorage);
                }
            },
            async clearLocalAccountDeletionData(server, uid) {
                localCleanupCalls++;
                cleanupCalls.push(['local-cleanup', server, uid]);
                if (options.failLocalCleanupOnce && localCleanupCalls === 1) {
                    throw new Error('indexeddb-cleanup-failed');
                }
            }
        },
        localStorage,
        renderFriends() {},
        renderAccount() {},
        runAutomaticCloudSync() {},
        renderAccountProfile() {},
        enqueueRestoredSessionSync() {},
        console: { error() {}, warn() {} },
        manualAccountSyncInFlight: false,
        accAuthInFlight: false,
        logoutInFlight: false,
        accountDeleteInFlight: false
    });
    vm.runInContext(deleteAccountSource, context);
    return { context, cloud, calls, elements, stored, cleanupCalls };
}

test('account deletion cleans account-owned local data and preserves device-only routes', async () => {
    let confirmation;
    const { context, cloud, calls, elements, stored, cleanupCalls } = accountDeleteContext(
        async () => ({ ok: true }),
        async options => {
            confirmation = options;
            return true;
        }
    );
    let prevented = false;

    await context.deleteCloudAccount({ preventDefault() { prevented = true; } });

    assert.equal(prevented, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/api/mtb/account/delete');
    assert.equal(calls[0][1], 'POST');
    assert.equal(calls[0][2].password, 'current password');
    assert.equal(confirmation.title, 'Eliminar cuenta');
    assert.equal(confirmation.ok, 'Eliminar cuenta');
    assert.equal(confirmation.cancel, 'Cancelar');
    assert.match(confirmation.message, /datos vinculados a ella/);
    assert.equal(cloud.active, false);
    assert.deepEqual(cleanupCalls, [
        ['gps-preparation', 'https://server.example', 'user-1'],
        ['local-cleanup', 'https://server.example', 'user-1']
    ]);
    assert.equal(stored.has('senda-mtb-account-delete-cleanup-v1'), false);
    assert.equal(cloud.accountDeletionInProgress, false);
    assert.equal(elements.get('acc-delete-form').hidden, true);
});

test('the shared deletion marker is written before GPS preparation begins', async () => {
    const { context, calls, stored: storage } = accountDeleteContext(
        async () => ({ ok: true }),
        async () => true,
        {
            recordingPrepare: async (server, uid, localStorage) => {
                const marker = JSON.parse(localStorage.getItem('senda-mtb-account-delete-cleanup-v1'));
                assert.equal(marker.status, 'preparing');
                assert.equal(marker.server, server);
                assert.equal(marker.uid, uid);
            }
        }
    );

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(calls.length, 1);
    assert.equal(storage.has('senda-mtb-account-delete-cleanup-v1'), false);
});

test('a cancel from another tab prevents the prepared deletion request from being sent', async () => {
    const { context, cloud, calls, stored } = accountDeleteContext(
        async () => ({ ok: true }),
        async () => true,
        {
            waitForInFlightRequests: async (currentCloud, localStorage) => {
                assert.equal(currentCloud.accountDeletionInProgress, true);
                localStorage.removeItem('senda-mtb-account-delete-cleanup-v1');
            }
        }
    );

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(calls.length, 0);
    assert.equal(cloud.accountDeletionInProgress, false);
    assert.equal(stored.has('senda-mtb-account-delete-cleanup-v1'), false);
});

test('cancelling account deletion does not contact the server or clear the session', async () => {
    const { context, cloud, calls, elements } = accountDeleteContext(
        async () => ({ ok: true }),
        async () => false
    );

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(calls.length, 0);
    assert.equal(cloud.active, true);
    assert.equal(cloud.accountDeletionInProgress, false);
    assert.equal(elements.get('acc-delete-password').value, 'current password');
});

test('a server refusal keeps the session and displays its message', async () => {
    const { context, cloud, elements } = accountDeleteContext(async () => {
        throw Object.assign(new Error('Transfiere la administración primero.'), { status: 409 });
    });

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(cloud.active, true);
    assert.equal(elements.get('acc-delete-status').textContent, 'Transfiere la administración primero.');
    assert.equal(elements.get('acc-delete-password').value, '');
    assert.equal(elements.get('acc-delete-submit').disabled, false);
    assert.equal(cloud.accountDeletionInProgress, false);
});

test('account deletion waits for in-flight cloud requests before contacting the server', async () => {
    let releaseWait;
    let waitEntered;
    const waitStarted = new Promise(resolve => { waitEntered = resolve; });
    const { context, calls } = accountDeleteContext(
        async () => ({ ok: true }),
        async () => true,
        {
            waitForInFlightRequests: async currentCloud => {
                assert.equal(currentCloud.accountDeletionInProgress, true);
                waitEntered();
                await new Promise(resolve => { releaseWait = resolve; });
            }
        }
    );

    const deletion = context.deleteCloudAccount({ preventDefault() {} });
    await waitStarted;
    assert.equal(calls.length, 0);
    releaseWait();
    await deletion;
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/api/mtb/account/delete');
});

test('a session generation change releases only the unpersisted local deletion lock', async () => {
    const { context, cloud, calls, stored } = accountDeleteContext(
        async () => ({ ok: true }),
        async () => true,
        {
            waitForInFlightRequests: async currentCloud => {
                currentCloud.uid = 'user-2';
                currentCloud.authGeneration++;
            }
        }
    );

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(calls.length, 0);
    assert.equal(cloud.uid, 'user-2');
    assert.equal(cloud.active, true);
    assert.equal(cloud.accountDeletionInProgress, false);
    assert.equal(stored.has('senda-mtb-account-delete-cleanup-v1'), false);
});

test('account cleanup does not clear a different current account session', async () => {
    const { context, cloud, stored } = accountDeleteContext(async () => ({ ok: true }));
    cloud.uid = 'user-2';
    const marker = {
        server: 'https://server.example',
        uid: 'user-1',
        status: 'server-deleted'
    };

    assert.equal(await context.completeAccountDeletionLocalCleanup(marker), true);

    assert.equal(cloud.active, true);
    assert.equal(cloud.uid, 'user-2');
    assert.equal(cloud.clearSessionCalls, 0);
    assert.equal(stored.has('senda-mtb-account-delete-cleanup-v1'), false);
});

test('a stale cleanup marker is rejected by operation identity', () => {
    const { context } = accountDeleteContext(async () => ({ ok: true }));

    assert.equal(context.accountDeletionMarkersMatch(
        { operationId: 'old-op', server: 'https://server.example', uid: 'user-1' },
        { operationId: 'new-op', server: 'https://server.example', uid: 'user-1' }
    ), false);
    assert.equal(context.accountDeletionMarkersMatch(
        { operationId: 'same-op', server: 'https://server.example', uid: 'user-1' },
        { operationId: 'same-op', server: 'https://server.example', uid: 'user-1' }
    ), true);
});

test('writing a cleanup marker cannot overwrite another deletion operation', async () => {
    const { context, stored } = accountDeleteContext(async () => ({ ok: true }));
    stored.set('senda-mtb-account-delete-cleanup-v1', JSON.stringify({
        operationId: 'old-op', server: 'https://server.example', uid: 'user-1', status: 'requesting'
    }));

    await assert.rejects(context.accountDeletionWriteMarker({
        operationId: 'new-op', server: 'https://server.example', uid: 'user-1', status: 'preparing'
    }), /cambió en otra pestaña/);
    assert.equal(JSON.parse(stored.get('senda-mtb-account-delete-cleanup-v1')).operationId, 'old-op');
});

test('cleanup marker retry can fall back when Web Locks is unavailable', async () => {
    const { context, stored } = accountDeleteContext(async () => ({ ok: true }));
    context.navigator.locks = undefined;
    const marker = {
        operationId: 'old-op',
        server: 'https://server.example',
        uid: 'user-1',
        status: 'server-deleted'
    };

    await context.accountDeletionWriteMarker(marker, { allowWithoutLocks: true });

    assert.equal(JSON.parse(stored.get('senda-mtb-account-delete-cleanup-v1')).status, 'server-deleted');
});

test('requesting transition rejects a marker canceled during the lock wait', async () => {
    const { context, stored } = accountDeleteContext(async () => ({ ok: true }));
    const marker = {
        operationId: 'delete-op',
        server: 'https://server.example',
        uid: 'user-1',
        status: 'preparing'
    };
    stored.set('senda-mtb-account-delete-cleanup-v1', JSON.stringify(marker));
    context.navigator.locks.request = async (name, options, callback) => {
        stored.delete('senda-mtb-account-delete-cleanup-v1');
        return callback();
    };

    await assert.rejects(context.accountDeletionWriteMarker({
        ...marker,
        status: 'requesting'
    }, { requireCurrentStatus: 'preparing' }), /cancelado/);
});

test('server deletion confirmation accepts a same-operation unknown marker', async () => {
    const { context, stored } = accountDeleteContext(async () => ({ ok: true }));
    const marker = {
        operationId: 'delete-op', server: 'https://server.example', uid: 'user-1', status: 'unknown'
    };
    stored.set('senda-mtb-account-delete-cleanup-v1', JSON.stringify(marker));

    await context.accountDeletionWriteMarker({ ...marker, status: 'server-deleted' }, {
        requireCurrentStatuses: ['requesting', 'unknown']
    });

    assert.equal(JSON.parse(stored.get('senda-mtb-account-delete-cleanup-v1')).status, 'server-deleted');
});

test('opening and closing the delete form updates its accessible state and clears the password', () => {
    const { context, elements } = accountDeleteContext(async () => ({ ok: true }));
    const form = elements.get('acc-delete-form');
    const toggle = elements.get('acc-delete-toggle');
    const password = elements.get('acc-delete-password');

    context.toggleAccountDeleteForm(true);
    assert.equal(form.hidden, false);
    assert.equal(toggle.attributes['aria-expanded'], 'true');
    assert.equal(password.value, '');

    password.value = 'temporary';
    context.toggleAccountDeleteForm(false);
    assert.equal(form.hidden, true);
    assert.equal(toggle.attributes['aria-expanded'], 'false');
    assert.equal(password.value, '');
});

test('a failed IndexedDB cleanup remains marked and can be retried after server deletion', async () => {
    const { context, cloud, stored, elements } = accountDeleteContext(
        async () => ({ ok: true }),
        async () => true,
        { failLocalCleanupOnce: true }
    );

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(cloud.active, false);
    assert.equal(cloud.accountDeletionInProgress, true);
    assert.equal(elements.get('acc-delete-cleanup-status').hidden, false);
    assert.match(elements.get('acc-delete-cleanup-message').textContent, /El servidor ya eliminó la cuenta/);
    assert.equal(JSON.parse(stored.get('senda-mtb-account-delete-cleanup-v1')).status, 'server-deleted');

    const marker = JSON.parse(stored.get('senda-mtb-account-delete-cleanup-v1'));
    assert.equal(await context.completeAccountDeletionLocalCleanup(marker), true);
    assert.equal(cloud.accountDeletionInProgress, false);
    assert.equal(stored.has('senda-mtb-account-delete-cleanup-v1'), false);
});

test('a SecureStorage failure leaves account cleanup retryable', async () => {
    const { context, cloud, stored, elements } = accountDeleteContext(
        async () => ({ ok: true }),
        async () => true,
        { failSecureStorageOnce: true }
    );

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(cloud.clearSessionCalls, 1);
    assert.equal(cloud.accountDeletionInProgress, true);
    assert.match(elements.get('acc-delete-cleanup-message').textContent, /secure-storage-cleanup-failed/);
    const marker = JSON.parse(stored.get('senda-mtb-account-delete-cleanup-v1'));
    assert.equal(marker.status, 'server-deleted');
    assert.equal(marker.sessionCleanupPending, true);

    cloud.uid = '';
    assert.equal(await context.completeAccountDeletionLocalCleanup(marker), true);
    assert.equal(cloud.clearSessionCalls, 2);
    assert.equal(cloud.accountDeletionInProgress, false);
    assert.equal(stored.has('senda-mtb-account-delete-cleanup-v1'), false);
});

test('an uncertain server response blocks sync until the user resolves it', async () => {
    const { context, cloud, stored, elements } = accountDeleteContext(async () => {
        throw new Error('network-timeout');
    });

    await context.deleteCloudAccount({ preventDefault() {} });

    assert.equal(cloud.active, true);
    assert.equal(cloud.accountDeletionInProgress, true);
    assert.equal(JSON.parse(stored.get('senda-mtb-account-delete-cleanup-v1')).status, 'unknown');
    assert.equal(elements.get('acc-delete-cleanup-status').hidden, false);

    await context.cancelUnknownAccountDeletion();
    assert.equal(cloud.accountDeletionInProgress, false);
    assert.equal(stored.has('senda-mtb-account-delete-cleanup-v1'), false);
});
