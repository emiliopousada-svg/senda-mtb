'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function createVmContext(bindings) {
    return vm.createContext({ crypto: webcrypto, ...bindings });
}

test('sync outbox coalesces by type and key and flushes in priority order', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let clock = 1000;
    const executed = [];
    const states = [];
    const outbox = createSyncOutbox({
        now: () => clock,
        onStateChange: status => states.push(status)
    });

    outbox.registerHandler('routes', async entry => {
        executed.push(`${entry.type}:${entry.key}`);
        return true;
    });
    outbox.registerHandler('preferences', async entry => {
        executed.push(`${entry.type}:${entry.key}:${entry.payload.theme}`);
        return true;
    });

    outbox.enqueue({ type: 'routes', key: 'r1', priority: 30 });
    outbox.enqueue({ type: 'preferences', key: 'user-1', payload: { theme: 'light' }, priority: 20 });
    outbox.enqueue({ type: 'preferences', key: 'user-1', payload: { theme: 'dark' }, priority: 20 });

    assert.equal(outbox.list().length, 2);
    const result = await outbox.flush();
    assert.deepEqual(executed, ['preferences:user-1:dark', 'routes:r1']);
    assert.deepEqual(result, { processed: 2, succeeded: 2, deferred: 0, failed: 0, remaining: 0 });
    assert.equal(outbox.getStatus().pendingCount, 0);
    assert.equal(outbox.getStatus().inFlight, false);
    assert.equal(outbox.getStatus().lastSyncedAt, 1000);
    assert.ok(states.some(s => s.inFlight === true));
    assert.equal(states.at(-1).pendingCount, 0);
});

test('enqueuing while online and authenticated schedules an automatic flush', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const scheduled = [];
    const calls = [];
    const kv = new Map();
    const context = createVmContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB: {
            async kvGet(key) { return kv.get(key); },
            async kvUpdate(key, update) {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            }
        },
        Cloud: { loggedIn: () => true },
        navigator: { onLine: true },
        setTimeout(callback) { scheduled.push(callback); return scheduled.length; },
        syncOutboxFlush: async options => calls.push(options),
        console
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8'),
        context
    );
    context.syncOutboxFlush = async options => calls.push(options);

    context.syncOutboxEnqueue({ type: 'routes', key: 'local-change', priority: 30 });
    assert.equal(scheduled.length, 1);
    await scheduled[0]();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].manual, false);
});

test('concurrent forced flushes serialize handlers and process newly queued work', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let activeHandlers = 0;
    let maxActiveHandlers = 0;
    let releaseFirst;
    let startedFirst;
    const firstStarted = new Promise(resolve => { startedFirst = resolve; });
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const outbox = createSyncOutbox();

    outbox.registerHandler('routes', async entry => {
        activeHandlers++;
        maxActiveHandlers = Math.max(maxActiveHandlers, activeHandlers);
        if (entry.key === 'first') {
            startedFirst();
            await firstGate;
            outbox.enqueue({ type: 'routes', key: 'second', priority: 30 });
        }
        activeHandlers--;
        return true;
    });
    outbox.enqueue({ type: 'routes', key: 'first', priority: 30 });

    const firstFlush = outbox.flush({ force: true });
    await firstStarted;
    const secondFlush = outbox.flush({ force: true });
    const thirdFlush = outbox.flush({ force: true });
    releaseFirst();
    await Promise.all([firstFlush, secondFlush, thirdFlush]);

    assert.equal(maxActiveHandlers, 1);
    assert.equal(outbox.list().length, 0);
    assert.equal(outbox.getStatus().inFlight, false);
});

test('a concurrent flush runs its own onlyTypes filter after the active pass', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let releaseRoutes;
    let signalRoutesStarted;
    const routesStarted = new Promise(resolve => { signalRoutesStarted = resolve; });
    const routesGate = new Promise(resolve => { releaseRoutes = resolve; });
    const executed = [];
    const outbox = createSyncOutbox();
    outbox.registerHandler('routes', async () => {
        signalRoutesStarted();
        await routesGate;
        executed.push('routes');
        return true;
    });
    outbox.registerHandler('preferences', async () => {
        executed.push('preferences');
        return true;
    });
    outbox.registerHandler('shared-pois', async () => {
        executed.push('shared-pois');
        return true;
    });
    outbox.enqueue({ type: 'routes', key: 'r1', priority: 30 });

    const routeFlush = outbox.flush({ force: true, onlyTypes: ['routes'] });
    await routesStarted;
    outbox.enqueue({ type: 'preferences', key: 'u1', priority: 20 });
    outbox.enqueue({ type: 'shared-pois', key: 'p1', priority: 60 });
    const preferenceFlush = outbox.flush({ onlyTypes: ['preferences'] });
    releaseRoutes();
    await Promise.all([routeFlush, preferenceFlush]);

    assert.deepEqual(executed, ['routes', 'preferences']);
    assert.deepEqual(outbox.list().map(entry => `${entry.type}:${entry.key}`), ['shared-pois:p1']);
});

test('a reentrant flush from a state subscriber waits for the active pass', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let outbox;
    let requested = false;
    let handlerCalls = 0;
    let reentrantFlush;
    outbox = createSyncOutbox({
        onStateChange(status) {
            if (status.inFlight && !requested) {
                requested = true;
                reentrantFlush = outbox.flush({ force: true });
            }
        }
    });
    outbox.registerHandler('routes', async () => { handlerCalls++; return true; });
    outbox.enqueue({ type: 'routes', key: 'r1' });

    await outbox.flush({ force: true });
    assert.ok(requested);
    assert.ok(reentrantFlush && typeof reentrantFlush.then === 'function');
    await reentrantFlush;

    assert.equal(handlerCalls, 1);
    assert.equal(outbox.getStatus().inFlight, false);
});

test('sync outbox applies exponential backoff on failures and honors force flush', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let clock = 10000;
    let shouldFail = true;
    let calls = 0;
    const outbox = createSyncOutbox({
        now: () => clock,
        baseRetryMs: 2000,
        maxRetryMs: 16000
    });

    outbox.registerHandler('garage-photo', async () => {
        calls++;
        if (shouldFail) throw new Error('network-down');
        return true;
    });

    outbox.enqueue({ type: 'garage-photo', key: 'bike-1', priority: 15 });

    const first = await outbox.flush();
    assert.equal(first.failed, 1);
    assert.equal(first.remaining, 1);
    assert.equal(outbox.list()[0].attempts, 1);
    assert.equal(outbox.list()[0].nextRetryAt, 12000);
    assert.equal(outbox.getStatus().lastError, 'network-down');

    // Before nextRetryAt, non-forced flush defers without calling handler.
    clock = 11000;
    const skipped = await outbox.flush();
    assert.equal(calls, 1);
    assert.equal(skipped.deferred, 1);

    // Forced flush bypasses retry delay.
    shouldFail = false;
    const forced = await outbox.flush({ force: true });
    assert.equal(calls, 2);
    assert.equal(forced.succeeded, 1);
    assert.equal(outbox.list().length, 0);
    assert.equal(outbox.getStatus().lastError, '');
});

test('a same-key enqueue during a handler is retained even within the same millisecond', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let clock = 1000;
    let calls = 0;
    const outbox = createSyncOutbox({
        now: () => clock,
        save: async () => {}
    });

    outbox.registerHandler('routes', async () => {
        calls++;
        if (calls === 1) outbox.enqueue({ type: 'routes', key: 'same', priority: 30 });
        return true;
    });
    outbox.enqueue({ type: 'routes', key: 'same', priority: 30 });

    const first = await outbox.flush();
    assert.equal(first.succeeded, 1);
    assert.equal(first.remaining, 1);
    assert.equal(outbox.list()[0].revision, 2);

    clock++;
    const second = await outbox.flush();
    assert.equal(second.succeeded, 1);
    assert.equal(second.remaining, 0);
});

test('sync outbox keeps deferred items without incrementing attempts and persists state', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let persisted = [
        { type: 'routes', key: 'pending-deletes', priority: 30, createdAt: 100, updatedAt: 100, attempts: 0 }
    ];
    let savedCount = 0;
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async entries => {
            savedCount++;
            persisted = entries;
        }
    });

    outbox.registerHandler('routes', async () => false);

    const res = await outbox.flush();
    assert.equal(res.deferred, 1);
    assert.equal(res.remaining, 1);
    assert.equal(outbox.list()[0].attempts, 0);
    assert.equal(outbox.list()[0].lastError, '');
    assert.ok(savedCount > 0);
    assert.deepEqual(persisted.map(entry => `${entry.type}:${entry.key}`), ['routes:pending-deletes']);

    assert.equal(outbox.remove('routes', 'pending-deletes'), true);
    assert.equal(outbox.list().length, 0);
});

test('outbox removes only the exact entry handled when the key is removed and recreated', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let releaseHandler;
    let signalStarted;
    const started = new Promise(resolve => { signalStarted = resolve; });
    const handlerGate = new Promise(resolve => { releaseHandler = resolve; });
    const outbox = createSyncOutbox({ save: async () => {} });
    outbox.registerHandler('routes', async () => {
        signalStarted();
        await handlerGate;
        return true;
    });
    outbox.enqueue({ type: 'routes', key: 'same', priority: 30 });

    const flush = outbox.flush({ force: true });
    await started;
    assert.equal(outbox.remove('routes', 'same'), true);
    const recreated = outbox.enqueue({ type: 'routes', key: 'same', priority: 30 });
    releaseHandler();
    const result = await flush;

    assert.equal(result.succeeded, 1);
    assert.equal(outbox.list().length, 1);
    assert.equal(outbox.list()[0].revision, 1);
    assert.equal(outbox.list()[0].operationId, recreated.operationId);
});

test('removing an unsaved replacement also removes the persisted operation it replaced', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let persisted = [{
        id: JSON.stringify(['routes', 'same']),
        operationId: 'original-operation',
        type: 'routes',
        key: 'same',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        attempts: 0,
        nextRetryAt: 0
    }];
    let signalSave;
    let releaseSave;
    const saveStarted = new Promise(resolve => { signalSave = resolve; });
    const saveGate = new Promise(resolve => { releaseSave = resolve; });
    let replacementWriteFailed = false;
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async (entries, metadata = {}) => {
            if (entries.some(entry => entry.operationId !== 'original-operation')
                && !replacementWriteFailed) {
                replacementWriteFailed = true;
                signalSave();
                await saveGate;
                throw new Error('replacement-write-failed');
            }
            const stored = new Map(persisted.map(entry => [entry.id, entry]));
            for (const { id, operationId } of metadata.removals || []) {
                if (stored.get(id)?.operationId === operationId) stored.delete(id);
            }
            for (const { id, observedOperationId } of metadata.replacements || []) {
                if (stored.get(id)?.operationId === observedOperationId) stored.delete(id);
            }
            for (const entry of entries) stored.set(entry.id, entry);
            persisted = [...stored.values()];
        }
    });
    await outbox.ready();
    const replacement = outbox.enqueue({ type: 'routes', key: 'same' });
    await saveStarted;
    assert.equal(outbox.remove('routes', 'same'), true);
    releaseSave();
    await outbox.flush({ onlyTypes: ['not-registered'] });

    assert.equal(outbox.list().length, 0);
    assert.equal(persisted.some(entry => entry.operationId === 'original-operation'), false);
    assert.equal(persisted.some(entry => entry.operationId === replacement.operationId), false);
});

test('outbox requires an explicit true result from every handler', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const outbox = createSyncOutbox({ save: async () => {} });
    for (const [type, result] of [
        ['undefined', undefined],
        ['null', null],
        ['zero', 0],
        ['object', {}],
        ['false', false],
        ['deferred', { deferred: true }]
    ]) {
        outbox.registerHandler(type, async () => result);
        outbox.enqueue({ type, key: 'pending' });
    }

    const result = await outbox.flush({ force: true });

    assert.equal(result.succeeded, 0);
    assert.equal(result.deferred, 6);
    assert.equal(result.remaining, 6);
});

test('outbox does not call handlers until the pre-drain snapshot is persisted', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let failSave = false;
    let handlerCalls = 0;
    const outbox = createSyncOutbox({
        load: async () => [
            { type: 'routes', key: 'pending', priority: 30, createdAt: 1, updatedAt: 1, attempts: 0 }
        ],
        save: async () => {
            if (failSave) throw new Error('pre-drain-save-failed');
        }
    });
    await outbox.ready();
    outbox.registerHandler('routes', async () => { handlerCalls++; return true; });
    failSave = true;

    await assert.rejects(outbox.flush({ force: true }), /pre-drain-save-failed/);

    assert.equal(handlerCalls, 0);
    assert.equal(outbox.list().length, 1);
});

test('enqueue before loading preserves older persisted entries', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let persisted = [
        { type: 'routes', key: 'pending-delete', priority: 30, createdAt: 1, updatedAt: 1, attempts: 0 }
    ];
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async entries => { persisted = entries; }
    });

    outbox.enqueue({ type: 'preferences', key: 'user-1', priority: 20 });
    await outbox.ready();

    assert.deepEqual(outbox.list().map(entry => `${entry.type}:${entry.key}`).sort(), [
        'preferences:user-1',
        'routes:pending-delete'
    ]);
    assert.deepEqual(persisted.map(entry => `${entry.type}:${entry.key}`).sort(), [
        'preferences:user-1',
        'routes:pending-delete'
    ]);
});

test('remove before loading removes persisted item without losing other entries', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let persisted = [
        { type: 'routes', key: 'pending-delete', priority: 30, createdAt: 1, updatedAt: 1, attempts: 0 },
        { type: 'preferences', key: 'user-1', priority: 20, createdAt: 2, updatedAt: 2, attempts: 0 }
    ];
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async entries => { persisted = entries; }
    });

    outbox.remove('routes', 'pending-delete');
    await outbox.ready();

    assert.deepEqual(outbox.list().map(entry => `${entry.type}:${entry.key}`), ['preferences:user-1']);
    assert.deepEqual(persisted.map(entry => `${entry.type}:${entry.key}`), ['preferences:user-1']);
});

test('outbox reports persistence failures and retains queued work in memory', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const outbox = createSyncOutbox({
        load: async () => [],
        save: async () => { throw new Error('storage-quota'); }
    });

    outbox.enqueue({ type: 'routes', key: 'pending-delete', priority: 30 });
    await assert.rejects(outbox.ready(), /storage-quota/);
    assert.equal(outbox.list().length, 1);
    assert.equal(outbox.getStatus().persistenceError, 'storage-quota');
});

test('outbox automatically retries a transient storage failure', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let persisted = [];
    let failNextSave = false;
    let handlerCalls = 0;
    const timers = [];
    let resolveHandler;
    const handlerCompleted = new Promise(resolve => { resolveHandler = resolve; });
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async entries => {
            if (failNextSave) {
                failNextSave = false;
                throw new Error('temporary-storage-failure');
            }
            persisted = entries;
        },
        baseRetryMs: 1,
        setTimeout(callback, delay) {
            const timer = { callback, delay, cancelled: false, fired: false, unref() {} };
            timers.push(timer);
            return timer;
        },
        clearTimeout(timer) { timer.cancelled = true; }
    });
    await outbox.ready();
    outbox.enqueue({ type: 'routes', key: 'retry-storage' });
    await outbox.ready();
    await outbox.flush({ onlyTypes: ['not-registered'] });
    outbox.registerHandler('routes', async () => {
        handlerCalls++;
        resolveHandler();
        return true;
    });

    failNextSave = true;
    await assert.rejects(outbox.flush(), /temporary-storage-failure/);
    const activeTimer = timers.find(timer => !timer.cancelled && !timer.fired);
    assert.ok(activeTimer);
    activeTimer.fired = true;
    activeTimer.callback();
    await handlerCompleted;
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(handlerCalls, 1);
    assert.equal(outbox.getStatus().pendingCount, 0);
});

test('outbox preserves an expired backoff retry through a filtered flush', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let clock = 100;
    const timers = [];
    const outbox = createSyncOutbox({
        now: () => clock,
        setTimeout(callback, delay) {
            const timer = { callback, delay, cancelled: false, fired: false };
            timers.push(timer);
            return timer;
        },
        clearTimeout(timer) { timer.cancelled = true; },
        load: async () => [{
            type: 'routes',
            key: 'expired',
            operationId: 'expired-operation',
            attempts: 1,
            nextRetryAt: 50
        }],
        save: async entries => ({ persistedEntries: entries, supersededIds: [] })
    });

    let calls = 0;
    outbox.registerHandler('routes', async () => {
        calls++;
        return true;
    });

    clock = 200;
    await outbox.flush({ force: true, onlyTypes: ['preferences'] });

    assert.equal(calls, 0);
    const retryTimer = timers.find(timer => !timer.cancelled);
    assert.ok(retryTimer);
    assert.ok(retryTimer.delay <= 1);
    const [entry] = outbox.list();
    assert.equal(entry.type, 'routes');
    assert.equal(entry.key, 'expired');
    assert.equal(entry.nextRetryAt, 50);
});

test('outbox immediately retries backoff work whose deadline passes during a drain', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let clock = 0;
    let persisted = [
        { type: 'routes', key: 'delayed', priority: 10, operationId: 'delayed-op', createdAt: 1, updatedAt: 1, attempts: 1, nextRetryAt: 10 },
        { type: 'preferences', key: 'slow', priority: 20, operationId: 'slow-op', createdAt: 2, updatedAt: 2, attempts: 0, nextRetryAt: 0 }
    ];
    const timers = [];
    let delayedCalls = 0;
    let resolveDelayed;
    const delayedCompleted = new Promise(resolve => { resolveDelayed = resolve; });
    const outbox = createSyncOutbox({
        now: () => clock,
        load: async () => persisted,
        save: async entries => { persisted = entries; },
        setTimeout(callback, delay) {
            const timer = { callback, delay, cancelled: false, fired: false, unref() {} };
            timers.push(timer);
            return timer;
        },
        clearTimeout(timer) { timer.cancelled = true; }
    });
    outbox.registerHandler('routes', async () => {
        delayedCalls++;
        resolveDelayed();
        return true;
    });
    outbox.registerHandler('preferences', async () => {
        clock = 20;
        return true;
    });

    const first = await outbox.flush();
    assert.equal(first.deferred, 1);
    assert.equal(first.succeeded, 1);
    const activeTimer = timers.find(timer => !timer.cancelled && !timer.fired);
    assert.ok(activeTimer);
    assert.equal(activeTimer.delay, 1);

    activeTimer.fired = true;
    activeTimer.callback();
    await delayedCompleted;
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(delayedCalls, 1);
    assert.equal(outbox.getStatus().pendingCount, 0);
});

test('outbox does not rerun completed work when persisting its deletion fails', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let saveCalls = 0;
    let handlerCalls = 0;
    let persisted = [
        { type: 'routes', key: 'pending-delete', priority: 30, createdAt: 1, updatedAt: 1, attempts: 0 }
    ];
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async entries => {
            saveCalls++;
            if (saveCalls === 2) throw new Error('storage-quota');
            persisted = entries;
        }
    });
    await outbox.ready();
    outbox.registerHandler('routes', async () => { handlerCalls++; return true; });

    await assert.rejects(outbox.flush(), /storage-quota/);
    assert.equal(outbox.list().length, 0);
    assert.equal(outbox.getStatus().persistenceError, 'storage-quota');

    const retried = await outbox.flush({ force: true });
    assert.equal(retried.succeeded, 0);
    assert.equal(handlerCalls, 1);
    assert.deepEqual(persisted, []);
});

test('outbox retries a failed completion save without repeating the handler', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let saveCalls = 0;
    let handlerCalls = 0;
    let resolveRetry;
    const retryDone = new Promise(resolve => { resolveRetry = resolve; });
    const timers = [];
    let persisted = [
        { type: 'routes', key: 'completion-retry', priority: 30, createdAt: 1, updatedAt: 1, attempts: 0 }
    ];
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async entries => {
            saveCalls++;
            if (saveCalls === 2) throw new Error('temporary-storage-failure');
            persisted = entries;
            if (saveCalls >= 3) resolveRetry();
        },
        baseRetryMs: 1,
        setTimeout(callback, delay) {
            const timer = { callback, delay, cancelled: false, fired: false, unref() {} };
            timers.push(timer);
            return timer;
        },
        clearTimeout(timer) { timer.cancelled = true; }
    });
    outbox.registerHandler('routes', async () => { handlerCalls++; return true; });

    await assert.rejects(outbox.flush(), /temporary-storage-failure/);
    assert.equal(outbox.getStatus().persistenceError, 'temporary-storage-failure');
    const activeTimer = timers.find(timer => !timer.cancelled && !timer.fired);
    assert.ok(activeTimer);
    activeTimer.fired = true;
    activeTimer.callback();
    await retryDone;

    assert.equal(handlerCalls, 1);
    assert.deepEqual(persisted, []);
});

test('a failed final save schedules the earlier entry retry deadline', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let loadCalls = 0;
    let saveCalls = 0;
    let signalBackgroundSave;
    const backgroundSave = new Promise(resolve => { signalBackgroundSave = resolve; });
    const timers = [];
    const outbox = createSyncOutbox({
        load: async () => {
            if (loadCalls++ === 0) throw new Error('temporary-load-failure');
            return [];
        },
        save: async () => {
            saveCalls++;
            if (saveCalls === 1) signalBackgroundSave();
            if (saveCalls === 3) throw new Error('final-save-failure');
        },
        now: () => 10000,
        baseRetryMs: 1000,
        maxRetryMs: 8000,
        setTimeout(callback, delay) {
            const timer = { callback, delay, cancelled: false, unref() {} };
            timers.push(timer);
            return timer;
        },
        clearTimeout(timer) { timer.cancelled = true; }
    });

    await assert.rejects(outbox.flush(), /temporary-load-failure/);
    await outbox.ready();
    outbox.registerHandler('routes', async () => { throw new Error('temporary-network-failure'); });
    outbox.enqueue({ type: 'routes', key: 'earlier-retry', priority: 30 });
    await backgroundSave;

    await assert.rejects(outbox.flush(), /final-save-failure/);

    const activeTimers = timers.filter(timer => !timer.cancelled);
    assert.equal(activeTimers.length, 1);
    assert.equal(activeTimers[0].delay, 1000);
});

test('outbox retries a failed initial load without discarding in-memory mutations', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let attempts = 0;
    let persisted = [
        { type: 'routes', key: 'pending-delete', priority: 30, createdAt: 1, updatedAt: 1, attempts: 0 }
    ];
    const outbox = createSyncOutbox({
        load: async () => {
            attempts++;
            if (attempts === 1) throw new Error('database-not-ready');
            return persisted;
        },
        save: async entries => { persisted = entries; }
    });

    outbox.enqueue({ type: 'preferences', key: 'user-1', priority: 20 });
    await assert.rejects(outbox.ready(), /database-not-ready/);
    assert.equal(outbox.getStatus().loadError, 'database-not-ready');
    await outbox.ready();

    assert.equal(outbox.getStatus().loadError, '');
    assert.deepEqual(outbox.list().map(entry => `${entry.type}:${entry.key}`).sort(), [
        'preferences:user-1',
        'routes:pending-delete'
    ]);
});

test('sync outbox validates handler and item arguments', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const outbox = createSyncOutbox();
    assert.throws(() => outbox.registerHandler('', () => {}), /sync-outbox-type-required/);
    assert.throws(() => outbox.registerHandler('routes', null), /sync-outbox-handler-required/);
    assert.throws(() => outbox.enqueue(null), /sync-outbox-item-type-required/);
});

test('outbox distinguishes type and key pairs containing the delimiter', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const outbox = createSyncOutbox();
    const executed = [];
    outbox.registerHandler('job:a', async () => { executed.push('first'); return true; });
    outbox.registerHandler('job', async () => { executed.push('second'); return true; });
    outbox.enqueue({ type: 'job:a', key: 'b' });
    outbox.enqueue({ type: 'job', key: 'a:b' });

    const result = await outbox.flush({ force: true });

    assert.equal(result.succeeded, 2);
    assert.deepEqual(executed, ['first', 'second']);
});

test('outbox type status safely counts inherited property names', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const outbox = createSyncOutbox();
    outbox.enqueue({ type: 'constructor', key: 'one' });
    outbox.enqueue({ type: '__proto__', key: 'two' });

    assert.equal(outbox.getStatus().types.constructor, 1);
    assert.equal(outbox.getStatus().types.__proto__, 1);
});

test('ready retries a synchronous load failure', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let loadCalls = 0;
    const outbox = createSyncOutbox({
        load() {
            loadCalls++;
            if (loadCalls === 1) throw new Error('sync-load-failed');
            return [];
        }
    });

    await assert.rejects(outbox.ready(), /sync-load-failed/);
    await outbox.ready();

    assert.equal(loadCalls, 2);
});

test('ready retries an initial persistence failure without reloading', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let loadCalls = 0;
    let saveCalls = 0;
    const outbox = createSyncOutbox({
        load: async () => { loadCalls++; return []; },
        save: async () => {
            saveCalls++;
            if (saveCalls === 1) throw new Error('initial-save-failed');
        }
    });
    outbox.enqueue({ type: 'routes', key: 'early' });

    await assert.rejects(outbox.ready(), /initial-save-failed/);
    await outbox.ready();

    assert.equal(loadCalls, 1);
    assert.equal(saveCalls, 2);
    assert.equal(outbox.list().length, 1);
});

test('outbox claim IDs use cryptographic randomness instead of Math.random', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    let randomCalls = 0;
    let saved = [{ type: 'routes', key: 'r1', operationId: 'operation-1' }];
    const context = createVmContext({
        Math: { random() { throw new Error('Math.random must not be used'); } },
        crypto: {
            getRandomValues(bytes) {
                randomCalls++;
                bytes.fill(randomCalls);
                return bytes;
            }
        },
        MTBSyncOutbox: { createSyncOutbox },
        DB: {
            async kvUpdate(_key, update) {
                saved = update(saved);
                return saved;
            }
        }
    });

    vm.runInContext(adapterSource, context);
    const claim = await context.syncOutboxClaim({
        id: JSON.stringify(['routes', 'r1']),
        operationId: 'operation-1'
    }, { force: true });

    assert.match(claim.token, /:claim:[a-f0-9]{32}$/);
    assert.equal(randomCalls, 2);
});

test('app/sync-outbox.js adapter wires persistence, appStateUpdate and domain handlers', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    const stateUpdates = [];
    const called = [];

    const context = createVmContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB: {
            async kvGet(key) { return kv.get(key); },
            async kvUpdate(key, update) {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            }
        },
        appStateUpdate(patch) { stateUpdates.push(patch); },
        async syncCloudPreferences() { called.push('preferences'); return true; },
        async syncRoutes(manual) { called.push(manual ? 'routes-manual' : 'routes'); return true; },
        async syncPendingGroupRankingDeletes() { called.push('group-ranking-deletes'); return true; },
        async syncPendingGroupLeave() { called.push('group-leave'); return true; },
        async syncSharedPois(manual) { called.push(manual ? 'pois-manual' : 'pois'); return true; },
        console
    });

    vm.runInContext(adapterSource, context);
    context.syncOutboxEnqueue({ type: 'preferences', key: 'u1', priority: 20 });
    context.syncOutboxEnqueue({ type: 'routes', key: 'r1', priority: 30 });
    context.syncOutboxEnqueue({ type: 'group-ranking-deletes', key: 'pending', priority: 35 });
    context.syncOutboxEnqueue({ type: 'group-leave', key: 'u1', priority: 45 });
    context.syncOutboxEnqueue({ type: 'shared-pois', key: 'p1', priority: 60 });

    const summary = await context.syncOutboxFlush({ manual: true, force: true });
    assert.equal(summary.succeeded, 5);
    assert.deepEqual(called, ['preferences', 'routes-manual', 'group-ranking-deletes', 'group-leave', 'pois-manual']);
    assert.ok(stateUpdates.some(u => u.syncOutbox && u.syncOutbox.pendingCount === 0));
});

test('app outbox handlers defer routes and ranking deletes unless sync explicitly succeeds', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const kv = new Map();
    const context = createVmContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB: {
            async kvGet(key) { return kv.get(key); },
            async kvUpdate(key, update) {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            }
        },
        async syncRoutes() {},
        async syncPendingGroupRankingDeletes() { return false; },
        async syncGarageMaintenance() { return false; },
        async restoreGroup() { return false; },
        console
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8'),
        context
    );
    context.syncOutboxEnqueue({ type: 'routes', key: 'pending', priority: 30 });
    context.syncOutboxEnqueue({ type: 'group-ranking-deletes', key: 'pending', priority: 35 });
    context.syncOutboxEnqueue({ type: 'garage-maintenance', key: 'pending', priority: 40 });
    context.syncOutboxEnqueue({ type: 'group-restore', key: 'pending', priority: 50 });

    const result = await context.syncOutboxFlush({ force: true });

    assert.equal(result.succeeded, 0);
    assert.equal(result.deferred, 4);
    assert.equal(result.remaining, 4);
});

test('avatar and bike-photo jobs require matching server and UID', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let avatarCalls = 0;
    let photoCalls = 0;
    const kv = new Map();
    const context = createVmContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB: {
            async kvGet(key) { return kv.get(key); },
            async kvUpdate(key, update) {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            }
        },
        Cloud: { uid: 'user-b', server: 'server-b', loggedIn: () => true },
        async syncPendingAccountAvatar() { avatarCalls++; return true; },
        async syncPendingGaragePhoto() { photoCalls++; return true; },
        console
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8'),
        context
    );
    for (const [server, uid] of [['server-a', 'user-b'], ['server-b', 'user-a']]) {
        const otherAccountKey = JSON.stringify([server, uid]);
        context.syncOutboxEnqueue({ type: 'account-avatar', key: otherAccountKey });
        context.syncOutboxEnqueue({ type: 'garage-photo', key: otherAccountKey });
    }

    const result = await context.syncOutboxFlush({ force: true, record: { id: 'user-b' } });

    assert.equal(result.deferred, 4);
    assert.equal(avatarCalls, 0);
    assert.equal(photoCalls, 0);
});

test('separate app instances merge outbox writes atomically in shared IndexedDB storage', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    const createContext = calls => {
        const context = createVmContext({
            MTBSyncOutbox: { createSyncOutbox },
            DB,
            async syncRoutes() { calls.push('routes'); return true; },
            console
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    const firstCalls = [];
    const secondCalls = [];
    const first = createContext(firstCalls);
    const second = createContext(secondCalls);
    first.syncOutboxEnqueue({ type: 'routes', key: 'first', priority: 30 });
    second.syncOutboxEnqueue({ type: 'routes', key: 'second', priority: 30 });

    await Promise.all([
        first.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] }),
        second.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] })
    ]);

    assert.deepEqual(Array.from(kv.get('syncOutbox'), entry => entry.key).sort(), ['first', 'second']);
    const reopenedCalls = [];
    const reopened = createContext(reopenedCalls);
    const result = await reopened.syncOutboxFlush({ force: true });

    assert.equal(result.succeeded, 2);
    assert.deepEqual(reopenedCalls, ['routes', 'routes']);
});

test('separate app instances claim a pending operation before running its handler', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    const createContext = (syncRoutes, timers = null) => {
        const context = createVmContext({
            MTBSyncOutbox: { createSyncOutbox },
            DB,
            syncRoutes,
            console,
            ...(timers ? {
                setTimeout(callback, delay) {
                    const timer = { callback, delay, cancelled: false, fired: false };
                    timers.push(timer);
                    return timer;
                },
                clearTimeout(timer) { timer.cancelled = true; }
            } : {})
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    let releaseFirst;
    let signalFirst;
    const firstStarted = new Promise(resolve => { signalFirst = resolve; });
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const retryTimers = [];
    let firstCalls = 0;
    let secondCalls = 0;
    let signalSecond;
    const secondStarted = new Promise(resolve => { signalSecond = resolve; });
    const first = createContext(async () => {
        firstCalls++;
        signalFirst();
        await firstGate;
        return false;
    });
    first.syncOutboxEnqueue({ type: 'routes', key: 'claimed', priority: 30 });
    await first.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] });

    const firstFlush = first.syncOutboxFlush({ force: true });
    await firstStarted;
    const second = createContext(async () => {
        secondCalls++;
        signalSecond();
        return true;
    }, retryTimers);
    const secondResult = await second.syncOutboxFlush({ force: true });

    assert.equal(secondResult.succeeded, 0);
    assert.equal(secondResult.deferred, 1);
    assert.equal(firstCalls, 1);
    assert.equal(secondCalls, 0);

    releaseFirst();
    const firstResult = await firstFlush;
    assert.equal(firstResult.deferred, 1);
    const claimRetry = retryTimers.find(timer => !timer.cancelled && !timer.fired);
    assert.ok(claimRetry);
    claimRetry.fired = true;
    claimRetry.callback();
    await secondStarted;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(secondCalls, 1);
});

test('outbox completion does not erase a newer same-key entry from another app instance', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    const createContext = (syncRoutes, clock) => {
        const context = createVmContext({
            MTBSyncOutbox: {
                createSyncOutbox(options) {
                    return createSyncOutbox({ ...options, now: clock });
                }
            },
            DB,
            syncRoutes,
            console
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    let releaseFirstHandler;
    let signalFirstHandler;
    const firstStarted = new Promise(resolve => { signalFirstHandler = resolve; });
    const firstHandlerGate = new Promise(resolve => { releaseFirstHandler = resolve; });
    const first = createContext(async () => {
        signalFirstHandler();
        await firstHandlerGate;
        return true;
    }, () => 1000);
    first.syncOutboxEnqueue({ type: 'routes', key: 'same', priority: 30 });
    const firstFlush = first.syncOutboxFlush({ force: true });
    await firstStarted;

    const second = createContext(async () => true, () => 2000);
    const replacement = second.syncOutboxEnqueue({ type: 'routes', key: 'same', priority: 30 });
    await second.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] });
    assert.equal(kv.get('syncOutbox')[0].operationId, replacement.operationId);
    releaseFirstHandler();
    await firstFlush;

    const saved = Array.from(kv.get('syncOutbox'), entry => entry);
    const activeEntries = saved.filter(entry => entry.type);
    assert.equal(activeEntries.length, 1);
    assert.equal(activeEntries[0].key, 'same');
    assert.equal(activeEntries[0].revision, 2);
    assert.equal(saved.some(entry => entry.__outboxTombstone), true);

    const replacementResult = await second.syncOutboxFlush({ force: true });
    assert.equal(replacementResult.succeeded, 1);
});

test('an instance does not rerun an entry another instance has already completed', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    const createContext = calls => {
        const context = createVmContext({
            MTBSyncOutbox: { createSyncOutbox },
            DB,
            async syncRoutes() { calls.push('routes'); return true; },
            console
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    const firstCalls = [];
    const secondCalls = [];
    const first = createContext(firstCalls);
    const second = createContext(secondCalls);
    first.syncOutboxEnqueue({ type: 'routes', key: 'shared', priority: 30 });
    await first.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] });
    await second.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] });

    await first.syncOutboxFlush({ force: true });
    const secondResult = await second.syncOutboxFlush({ force: true });

    assert.equal(firstCalls.length, 1);
    assert.equal(secondCalls.length, 0);
    assert.equal(secondResult.succeeded, 0);
    assert.equal(second.syncOutboxStatus().pendingCount, 0);
    assert.equal(Array.from(kv.get('syncOutbox')).some(entry => entry.type === 'routes'), false);
    assert.equal(Array.from(kv.get('syncOutbox')).some(entry => entry.__outboxTombstone), true);
});

test('outbox instances share retry state before deciding whether work is ready', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    const createContext = syncRoutes => {
        const context = createVmContext({
            MTBSyncOutbox: { createSyncOutbox },
            DB,
            now: () => 1000,
            syncRoutes,
            console
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    let firstCalls = 0;
    let secondCalls = 0;
    const first = createContext(async () => {
        firstCalls++;
        throw new Error('temporary-network-failure');
    });
    const second = createContext(async () => {
        secondCalls++;
        return true;
    });
    first.syncOutboxEnqueue({ type: 'routes', key: 'retry-shared', priority: 30 });
    await first.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] });
    await second.syncOutboxFlush({ force: true, onlyTypes: ['not-registered'] });

    const failed = await first.syncOutboxFlush({ force: true });
    const deferred = await second.syncOutboxFlush();

    assert.equal(failed.failed, 1);
    assert.equal(firstCalls, 1);
    assert.equal(deferred.deferred, 1);
    assert.equal(secondCalls, 0);
    assert.equal(kv.get('syncOutbox')[0].attempts, 1);
});

test('a waiting flush runs its own pass after the active pass rejects', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let shouldFail = false;
    let signalSave;
    let releaseSave;
    const saveStarted = new Promise(resolve => { signalSave = resolve; });
    const saveGate = new Promise(resolve => { releaseSave = resolve; });
    const outbox = createSyncOutbox({
        load: async () => [],
        save: async () => {
            if (shouldFail) {
                shouldFail = false;
                signalSave();
                await saveGate;
                throw new Error('first-flush-save-failed');
            }
        }
    });
    const calls = [];
    outbox.registerHandler('routes', async () => { calls.push('routes'); return true; });
    outbox.registerHandler('preferences', async () => { calls.push('preferences'); return true; });
    outbox.enqueue({ type: 'routes', key: 'r1' });
    outbox.enqueue({ type: 'preferences', key: 'u1' });
    await outbox.ready();
    await outbox.flush({ onlyTypes: ['not-registered'] });

    shouldFail = true;
    const routeFlush = outbox.flush({ force: true, onlyTypes: ['routes'] });
    await saveStarted;
    const preferencesFlush = outbox.flush({ force: true, onlyTypes: ['preferences'] });
    releaseSave();

    await assert.rejects(routeFlush, /first-flush-save-failed/);
    const result = await preferencesFlush;
    assert.equal(result.succeeded, 1);
    assert.deepEqual(calls, ['preferences']);
});

test('the current flush processes work returned by shared persistence reconciliation', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const next = update(kv.get(key));
            kv.set(key, next);
            return next;
        }
    };
    const calls = [];
    const context = createVmContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB,
        async syncRoutes() { calls.push('routes'); return true; },
        console
    });
    vm.runInContext(adapterSource, context);
    await context.syncOutboxFlush({ onlyTypes: ['not-registered'] });
    kv.set('syncOutbox', [{
        id: JSON.stringify(['routes', 'from-other-tab']),
        operationId: 'other-tab:1',
        type: 'routes',
        key: 'from-other-tab',
        priority: 30,
        revision: 1,
        createdAt: 1000,
        updatedAt: 1000,
        attempts: 0,
        nextRetryAt: 0,
        lastError: ''
    }]);

    const result = await context.syncOutboxFlush({ force: true });

    assert.equal(result.succeeded, 1);
    assert.deepEqual(calls, ['routes']);
    assert.equal(context.syncOutboxStatus().pendingCount, 0);
});

test('a pass skips work completed by another instance while awaiting a handler', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    const createContext = handlers => {
        const context = createVmContext({
            MTBSyncOutbox: { createSyncOutbox },
            DB,
            ...handlers,
            console
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    let releaseFirst;
    let signalFirst;
    const firstStarted = new Promise(resolve => { signalFirst = resolve; });
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    let laterCalls = 0;
    const first = createContext({
        async syncRoutes() { signalFirst(); await firstGate; return true; },
        async syncCloudPreferences() { laterCalls++; return true; }
    });
    first.syncOutboxEnqueue({ type: 'routes', key: 'first', priority: 10 });
    first.syncOutboxEnqueue({ type: 'preferences', key: 'later', priority: 20 });
    const firstFlush = first.syncOutboxFlush({ force: true });
    await firstStarted;

    const second = createContext({
        async syncRoutes() { return true; },
        async syncCloudPreferences() { return true; }
    });
    const secondResult = await second.syncOutboxFlush({ force: true, onlyTypes: ['preferences'] });
    assert.equal(secondResult.succeeded, 1);
    releaseFirst();
    await firstFlush;

    assert.equal(laterCalls, 0);
});

test('legacy generic garage-photo jobs are discarded and new jobs are account-scoped', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map([['syncOutbox', [
        {
            id: JSON.stringify(['garage-photo', 'manual']),
            operationId: 'legacy:1',
            type: 'garage-photo',
            key: 'manual',
            revision: 1,
            updatedAt: 1000,
            createdAt: 1000
        },
        {
            id: JSON.stringify(['account-avatar', 'auth']),
            operationId: 'legacy:avatar',
            type: 'account-avatar',
            key: 'auth',
            revision: 1,
            updatedAt: 1000,
            createdAt: 1000
        }
    ]]]);
    let photoCalls = 0;
    const context = createVmContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB: {
            async kvGet(key) { return kv.get(key); },
            async kvUpdate(key, update) {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            }
        },
        Cloud: { uid: 'user-b', server: 'server-b', loggedIn: () => true },
        async syncPendingGaragePhoto() { photoCalls++; return true; },
        console
    });
    vm.runInContext(adapterSource, context);

    const legacy = await context.syncOutboxFlush({ force: true });
    context.syncOutboxEnqueue({
        type: 'garage-photo',
        key: JSON.stringify(['server-b', 'user-b']),
        priority: 15
    });
    const current = await context.syncOutboxFlush({ force: true });

    assert.equal(legacy.succeeded, 0);
    assert.equal(current.succeeded, 1);
    assert.equal(photoCalls, 1);
    assert.equal(context.syncOutboxStatus().pendingCount, 0);
});

test('a later cross-tab operation wins despite a lower stale revision', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const key = JSON.stringify(['routes', 'same']);
    const kv = new Map([['syncOutbox', [{
        id: key,
        operationId: 'original:1',
        type: 'routes',
        key: 'same',
        revision: 10,
        updatedAt: 1000,
        createdAt: 1000,
        attempts: 0,
        nextRetryAt: 0
    }]]]);
    const DB = {
        async kvGet(name) { return kv.get(name); },
        async kvUpdate(name, update) {
            const next = update(kv.get(name));
            kv.set(name, next);
            return next;
        }
    };
    const context = createVmContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB,
        async syncRoutes() { return true; },
        console
    });
    vm.runInContext(adapterSource, context);
    await context.syncOutboxFlush({ onlyTypes: ['not-registered'] });

    kv.set('syncOutbox', [{
        id: key,
        operationId: 'other-tab:20',
        type: 'routes',
        key: 'same',
        revision: 20,
        updatedAt: 1000,
        createdAt: 1000,
        attempts: 0,
        nextRetryAt: 0
    }]);
    const queued = context.syncOutboxEnqueue({ type: 'routes', key: 'same' });
    await context.syncOutboxFlush({ onlyTypes: ['not-registered'] });

    assert.equal(kv.get('syncOutbox')[0].operationId, queued.operationId);
    assert.equal(kv.get('syncOutbox')[0].revision, 11);
});

test('a same-timestamp replacement wins when its observed operation is still stored', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const id = JSON.stringify(['routes', 'same-time']);
    const kv = new Map([['syncOutbox', [{
        id,
        operationId: 'z:1',
        type: 'routes',
        key: 'same-time',
        revision: 1,
        createdAt: 1000,
        updatedAt: 1000,
        attempts: 0,
        nextRetryAt: 0
    }]]]);
    const context = createVmContext({
        MTBSyncOutbox: {
            createSyncOutbox(options) {
                return createSyncOutbox({ ...options, now: () => 1000 });
            }
        },
        DB: {
            async kvGet(key) { return kv.get(key); },
            async kvUpdate(key, update) {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            }
        },
        async syncRoutes() { return true; },
        console
    });
    vm.runInContext(adapterSource, context);
    await context.syncOutboxFlush({ onlyTypes: ['not-registered'] });

    const replacement = context.syncOutboxEnqueue({ type: 'routes', key: 'same-time' });
    await context.syncOutboxFlush({ onlyTypes: ['not-registered'] });

    assert.equal(kv.get('syncOutbox')[0].operationId, replacement.operationId);
});

test('legacy outbox IDs and operation identities migrate atomically across instances', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map([['syncOutbox', [{
        id: 'routes:legacy',
        type: 'routes',
        key: 'legacy',
        revision: 4,
        createdAt: 1000,
        updatedAt: 1000,
        attempts: 0
    }]]]);
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    let firstCalls = 0;
    let secondCalls = 0;
    const createContext = onSync => {
        const context = createVmContext({
            MTBSyncOutbox: { createSyncOutbox },
            DB,
            async syncRoutes() { onSync(); return true; },
            console
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    const first = createContext(() => { firstCalls++; });
    const second = createContext(() => { secondCalls++; });
    await Promise.all([
        first.syncOutboxFlush({ onlyTypes: ['not-registered'] }),
        second.syncOutboxFlush({ onlyTypes: ['not-registered'] })
    ]);

    const migrated = kv.get('syncOutbox')[0];
    assert.equal(migrated.id, JSON.stringify(['routes', 'legacy']));
    assert.equal(typeof migrated.operationId, 'string');
    assert.ok(migrated.operationId);
    const firstResult = await first.syncOutboxFlush({ force: true });
    assert.equal(firstResult.succeeded, 1);
    assert.ok(kv.get('syncOutbox').some(entry =>
        entry.__outboxTombstone === true && entry.operationId === migrated.operationId));
    await second.syncOutboxFlush({ force: true });

    assert.equal(firstCalls + secondCalls, 1);
    assert.equal(Array.from(kv.get('syncOutbox')).some(entry => entry.type === 'routes'), false);
    assert.equal(Array.from(kv.get('syncOutbox')).some(entry => entry.__outboxTombstone), true);
});

test('a delayed shared save cannot restore work removed locally afterward', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const remoteEntry = {
        type: 'routes',
        key: 'shared',
        operationId: 'other-tab:1',
        revision: 1,
        updatedAt: 1000,
        createdAt: 1000,
        attempts: 0,
        nextRetryAt: 0
    };
    let firstSave = true;
    let signalSave;
    let releaseSave;
    const saveStarted = new Promise(resolve => { signalSave = resolve; });
    const saveGate = new Promise(resolve => { releaseSave = resolve; });
    const outbox = createSyncOutbox({
        load: async () => [],
        save: async entries => {
            if (firstSave) {
                firstSave = false;
                signalSave();
                await saveGate;
                return { persistedEntries: [remoteEntry], supersededIds: [] };
            }
            return { persistedEntries: entries, supersededIds: [] };
        }
    });
    await outbox.ready();
    const flush = outbox.flush({ onlyTypes: ['not-registered'] });
    await saveStarted;

    outbox.enqueue({ type: 'routes', key: 'shared' });
    outbox.remove('routes', 'shared');
    releaseSave();
    await flush;
    assert.equal(outbox.list().some(entry => entry.type === 'routes' && entry.key === 'shared'), false);
    await outbox.flush({ onlyTypes: ['not-registered'] });

    assert.equal(outbox.list().length, 0);
});

test('revalidation honors retry deadlines written by another instance', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    let updateQueue = Promise.resolve();
    const DB = {
        async kvGet(key) { return kv.get(key); },
        async kvUpdate(key, update) {
            const operation = updateQueue.then(() => {
                const next = update(kv.get(key));
                kv.set(key, next);
                return next;
            });
            updateQueue = operation.catch(() => {});
            return operation;
        }
    };
    const createContext = handlers => {
        const context = createVmContext({
            MTBSyncOutbox: {
                createSyncOutbox(options) {
                    return createSyncOutbox({ ...options, now: () => 1000 });
                }
            },
            DB,
            ...handlers,
            console
        });
        vm.runInContext(adapterSource, context);
        return context;
    };
    let releaseFirst;
    let signalFirst;
    const firstStarted = new Promise(resolve => { signalFirst = resolve; });
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    let firstRouteCalls = 0;
    const first = createContext({
        async syncCloudPreferences() { signalFirst(); await firstGate; return true; },
        async syncRoutes() { firstRouteCalls++; return true; }
    });
    first.syncOutboxEnqueue({ type: 'preferences', key: 'first', priority: 10 });
    first.syncOutboxEnqueue({ type: 'routes', key: 'retry', priority: 20 });
    const firstFlush = first.syncOutboxFlush();
    await firstStarted;

    const second = createContext({
        async syncCloudPreferences() { return true; },
        async syncRoutes() { throw new Error('temporary-network-failure'); }
    });
    const secondResult = await second.syncOutboxFlush({ force: true, onlyTypes: ['routes'] });
    assert.equal(secondResult.failed, 1);
    releaseFirst();
    const firstResult = await firstFlush;

    assert.equal(firstResult.succeeded, 1);
    assert.equal(firstRouteCalls, 0);
    assert.equal(firstResult.deferred, 1);
    assert.equal(kv.get('syncOutbox')[0].nextRetryAt, 3000);
});

test('a later revalidation failure still persists earlier handler confirmations', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let persisted = [];
    let failRevalidation = true;
    let firstOperationId = '';
    let sawFirstRemoval = false;
    const handlerCalls = [];
    const outbox = createSyncOutbox({
        load: async () => persisted,
        save: async (entries, metadata) => {
            persisted = entries;
            if (metadata.removals.length && !sawFirstRemoval) {
                assert.deepEqual(metadata.removals.map(item => item.operationId), [
                    firstOperationId
                ]);
                sawFirstRemoval = true;
            }
            return { persistedEntries: persisted, supersededIds: [] };
        },
        canProcess: async entry => {
            if (entry.key === 'second' && failRevalidation) {
                failRevalidation = false;
                throw new Error('shared-storage-read-failed');
            }
            return entry;
        }
    });
    outbox.registerHandler('routes', async entry => {
        handlerCalls.push(entry.key);
        return true;
    });
    firstOperationId = outbox.enqueue({ type: 'routes', key: 'first' }).operationId;
    outbox.enqueue({ type: 'routes', key: 'second' });

    await assert.rejects(outbox.flush({ force: true }), /shared-storage-read-failed/);
    assert.deepEqual(persisted.map(entry => entry.key), ['second']);
    assert.equal(sawFirstRemoval, true);
    const result = await outbox.flush({ force: true });

    assert.equal(result.succeeded, 1);
    assert.deepEqual(handlerCalls, ['first', 'second']);
});
