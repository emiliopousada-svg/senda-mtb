'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('sync outbox coalesces by type and key and flushes in priority order', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    let clock = 1000;
    const executed = [];
    const states = [];
    const outbox = createSyncOutbox({
        now: () => clock,
        onStateChange: status => states.push(status)
    });

    outbox.registerHandler('routes', async entry => { executed.push(`${entry.type}:${entry.key}`); });
    outbox.registerHandler('preferences', async entry => { executed.push(`${entry.type}:${entry.key}:${entry.payload.theme}`); });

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
    assert.equal(savedCount, 0);

    assert.equal(outbox.remove('routes', 'pending-deletes'), true);
    assert.equal(outbox.list().length, 0);
});

test('sync outbox validates handler and item arguments', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const outbox = createSyncOutbox();
    assert.throws(() => outbox.registerHandler('', () => {}), /sync-outbox-type-required/);
    assert.throws(() => outbox.registerHandler('routes', null), /sync-outbox-handler-required/);
    assert.throws(() => outbox.enqueue(null), /sync-outbox-item-type-required/);
});

test('app/sync-outbox.js adapter wires persistence, appStateUpdate and domain handlers', async () => {
    const { createSyncOutbox } = await import('../src/sync-outbox.mjs');
    const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'sync-outbox.js'), 'utf8');
    const kv = new Map();
    const stateUpdates = [];
    const called = [];

    const context = vm.createContext({
        MTBSyncOutbox: { createSyncOutbox },
        DB: {
            async kvGet(key) { return kv.get(key); },
            async kvSet(key, value) { kv.set(key, value); }
        },
        appStateUpdate(patch) { stateUpdates.push(patch); },
        async syncCloudPreferences() { called.push('preferences'); return true; },
        async syncRoutes(manual) { called.push(manual ? 'routes-manual' : 'routes'); },
        async syncPendingGroupRankingDeletes() { called.push('group-ranking-deletes'); },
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
