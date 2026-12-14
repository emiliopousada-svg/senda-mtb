'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { IndoorWorkoutRecorder } = require('../indoor-workout-recorder.js');

function fakeStore() {
    return {
        saved: null,
        async saveSession(session, samples) {
            this.saved = { session, samples };
            return { session, sampleCount: samples.length };
        }
    };
}

function connectedSnapshot() {
    return {
        status: 'connected',
        deviceId: 'trainer-1',
        deviceName: 'Smart trainer',
        metrics: { speedKmh: 30, cadenceRpm: 90, heartRateBpm: 140, powerWatts: 200 },
        metricSources: {
            speedKmh: 'measured', cadenceRpm: 'measured',
            heartRateBpm: 'measured', powerWatts: 'measured'
        },
        metricUpdatedAt: {
            speedKmh: 1000, cadenceRpm: 1000, heartRateBpm: 1000, powerWatts: 1000
        }
    };
}

test('records only indoor metrics, virtual distance and ordered telemetry samples', async () => {
    let now = 1000;
    const store = fakeStore();
    const recorder = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recorder.start(connectedSnapshot());
    now += 1000;
    recorder.tick(now);
    now += 1000;
    recorder.tick(now);
    const result = await recorder.finish();
    assert.equal(result.status, 'saved');
    assert.equal(store.saved.session.type, 'indoor');
    assert.equal(store.saved.session.distanceKm, 30 / 3600 * 2);
    assert.equal(store.saved.session.distanceSource, 'virtual');
    assert.equal(store.saved.session.elevationSource, 'unavailable');
    assert.equal(store.saved.session.metrics.powerWatts.average, 200);
    assert.equal(store.saved.session.metrics.powerWatts.source, 'measured');
    assert.deepEqual(store.saved.samples.map(sample => sample.elapsedSec), [1, 2]);
    assert.equal(Object.hasOwn(store.saved.session, 'gps'), false);
    recorder.dispose();
});

test('pausing stops elapsed time and resuming continues the same indoor session', () => {
    let now = 1000;
    const recorder = new IndoorWorkoutRecorder(fakeStore(), () => {}, () => now);
    recorder.start(connectedSnapshot());
    now += 1000;
    recorder.tick(now);
    recorder.pause();
    const pausedAt = recorder.snapshot().elapsedSec;
    now += 5000;
    assert.equal(recorder.snapshot().elapsedSec, pausedAt);
    recorder.resume();
    now += 1000;
    recorder.tick(now);
    assert.equal(recorder.snapshot().elapsedSec, pausedAt + 1);
    recorder.dispose();
});

test('stale metrics are omitted instead of being recorded as current sensor data', async () => {
    let now = 1000;
    const store = fakeStore();
    const snapshot = connectedSnapshot();
    snapshot.metricUpdatedAt.powerWatts = 0;
    const recorder = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recorder.start(snapshot);
    now += 6000;
    recorder.tick(now);
    await recorder.finish();
    assert.equal(store.saved.session.metrics.powerWatts.average, null);
    assert.equal(store.saved.session.metrics.powerWatts.source, 'unavailable');
    assert.equal(store.saved.samples[0].powerWatts, null);
    recorder.dispose();
});

test('does not start without a connected indoor device', () => {
    const recorder = new IndoorWorkoutRecorder(fakeStore());
    assert.throws(() => recorder.start({ status: 'idle' }), /Conecta un rodillo o sensor/);
    recorder.dispose();
});

test('keeps estimated source when multiple readings are estimated', async () => {
    let now = 1000;
    const store = fakeStore();
    const snapshot = connectedSnapshot();
    snapshot.metricSources.powerWatts = 'estimated';
    const recorder = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recorder.start(snapshot);
    now += 1000;
    recorder.tick(now);
    await recorder.finish();
    assert.equal(store.saved.session.metrics.powerWatts.source, 'estimated');
    recorder.dispose();
});


test('does not trust metric values without freshness timestamps', async () => {
    let now = 1000;
    const store = fakeStore();
    const snapshot = connectedSnapshot();
    delete snapshot.metricUpdatedAt;
    const recorder = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recorder.start(snapshot);
    now += 1000;
    recorder.tick(now);
    await recorder.finish();
    assert.equal(store.saved.session.metrics.powerWatts.average, null);
    assert.equal(store.saved.session.metrics.powerWatts.source, 'unavailable');
    assert.equal(store.saved.samples[0].powerWatts, null);
    recorder.dispose();
});
