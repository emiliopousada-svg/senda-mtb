'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { IndoorWorkoutRecorder } = require('../indoor-workout-recorder.js');
const routeEngine = require('../virtual-route-engine.js');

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


test('uses GPX profile for virtual grade, accumulated elevation and saved route identity', async () => {
    let now = 1000;
    const store = fakeStore();
    const route = routeEngine.buildRoute({
        id: 'gpx-route-1',
        name: 'Subida indoor',
        points: [
            { lat: 42, lon: -8, elevationM: 100 },
            { lat: 42.0002, lon: -8, elevationM: 120 },
            { lat: 42.0004, lon: -8, elevationM: 110 }
        ]
    });
    const recorder = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recorder.start(connectedSnapshot(), [], route);
    now += 1000;
    recorder.tick(now);
    const state = recorder.snapshot();
    assert.equal(state.routeId, 'gpx-route-1');
    assert.equal(state.routeName, 'Subida indoor');
    assert.ok(state.routeGradePercent > 0);
    assert.ok(state.ascentM > 0);
    assert.equal(state.descentM, 0);

    now += 1000;
    recorder.tick(now);
    await recorder.finish();
    assert.equal(store.saved.session.routeId, 'gpx-route-1');
    assert.equal(store.saved.session.routeName, 'Subida indoor');
    assert.equal(store.saved.session.elevationSource, 'virtual-route');
    assert.ok(store.saved.session.ascentM > 0);
    recorder.dispose();
});

test('does not claim virtual elevation for GPX routes without altitude samples', async () => {
    let now = 1000;
    const store = fakeStore();
    const route = routeEngine.buildRoute({
        id: 'flat-no-elevation',
        name: 'Ruta sin DEM',
        points: [
            { lat: 42, lon: -8, elevationM: null },
            { lat: 42.0002, lon: -8, elevationM: null }
        ]
    });
    const recorder = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recorder.start(connectedSnapshot(), [], route);
    now += 1000;
    recorder.tick(now);
    await recorder.finish();
    assert.equal(store.saved.session.elevationSource, 'unavailable');
    assert.equal(store.saved.session.ascentM, 0);
    assert.equal(recorder.snapshot().routeGradePercent, null);
    recorder.dispose();
});

test('autosaves incremental samples and restores interrupted sessions in a paused state', async () => {
    let now = 1000;
    const store = {
        draft: null,
        draftSamples: [],
        saved: null,
        async saveDraft(session, samples, recorderState) {
            this.draftSamples.push(...samples);
            this.draft = { ...session, recorderState };
            return { id: session.id, sampleCount: this.draftSamples.length };
        },
        async saveSession(session, samples) {
            this.saved = { session, samples };
            this.draft = null;
            return { session, sampleCount: samples.length };
        }
    };
    const recorder = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recorder.start(connectedSnapshot());
    await recorder.draftSavePromise;
    now += 1000;
    recorder.tick(now);
    now += 1000;
    recorder.pause();
    await recorder.draftSavePromise;

    assert.equal(store.draftSamples.length, 2);
    assert.equal(store.draft.durationSec, 2);

    const recovered = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recovered.restore(store.draft, store.draftSamples);
    assert.equal(recovered.snapshot().status, 'paused');
    assert.equal(recovered.snapshot().elapsedSec, 2);
    assert.equal(recovered.snapshot().canResume, false);

    recovered.updateReadings(connectedSnapshot());
    assert.equal(recovered.snapshot().canResume, true);
    recovered.resume();
    now += 1000;
    recovered.tick(now);
    await recovered.finish();
    assert.equal(store.saved.samples.length, 3);
    assert.equal(store.draft, null);
    recorder.dispose();
    recovered.dispose();
});

test('preserves a missing route reference and saved elevation when recovering a draft', async () => {
    let now = 1000;
    const store = fakeStore();
    const route = routeEngine.buildRoute({
        id: 'recovery-route',
        name: 'Ruta recuperada',
        points: [
            { lat: 42, lon: -8, elevationM: 100 },
            { lat: 42.0003, lon: -8, elevationM: 130 }
        ]
    });
    const original = new IndoorWorkoutRecorder(store, () => {}, () => now);
    original.start(connectedSnapshot(), [], route);
    now += 1000;
    original.tick(now);
    const draft = { ...original.sessionInput(null), recorderState: original.recorderState() };
    const samples = original.samples.slice();

    const recovered = new IndoorWorkoutRecorder(store, () => {}, () => now);
    recovered.restore(draft, samples);
    await recovered.finish();

    assert.equal(store.saved.session.routeId, 'recovery-route');
    assert.equal(store.saved.session.routeName, 'Ruta recuperada');
    assert.equal(store.saved.session.elevationSource, 'virtual-route');
    assert.equal(store.saved.session.ascentM, draft.ascentM);
    original.dispose();
    recovered.dispose();
});
