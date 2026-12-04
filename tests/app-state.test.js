'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

test('app state store publishes immutable snapshots and supports unsubscribe', async () => {
    const { createAppStateStore } = await import('../src/app-state.mjs');
    const store = createAppStateStore({ currentPage: 5 });
    const snapshots = [];
    const unsubscribe = store.subscribe(snapshot => snapshots.push(snapshot));

    const updated = store.update({ currentPage: 6, recording: 'active' });
    assert.equal(updated.currentPage, 6);
    assert.equal(Object.isFrozen(updated), true);
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0], updated);
    assert.equal(store.update({ currentPage: 6, recording: 'active' }), updated);

    unsubscribe();
    store.update({ currentPage: 0 });
    assert.equal(snapshots.length, 1);
});

test('app state store rejects invalid snapshots and subscribers', async () => {
    const { createAppStateStore } = await import('../src/app-state.mjs');
    assert.throws(() => createAppStateStore(null), /app-state-must-be-an-object/);
    const store = createAppStateStore();
    assert.throws(() => store.subscribe(null), /app-state-listener-required/);
    assert.equal(store.update(null), store.getSnapshot());
});

test('a failing subscriber does not block the others', async () => {
    const { createAppStateStore } = await import('../src/app-state.mjs');
    const store = createAppStateStore();
    const seen = [];
    store.subscribe(() => { throw new Error('render failed'); });
    store.subscribe(snapshot => seen.push(snapshot.currentPage));

    assert.doesNotThrow(() => store.update({ currentPage: 6 }));
    assert.deepEqual(seen, [6]);
});