'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createNativeGpsBridge } = require('../app/native-gps.js');

function fixture(options = {}) {
    const calls = [];
    const queue = [];
    const saved = new Map();
    const timers = new Map();
    const interruptions = [];
    const status = {
        active: false, sessionId: null, mode: null, paused: false,
        lastFixAt: 0, lastError: null, pendingCount: 0, lastSequence: 0,
        serviceRunning: false, stoppedByUser: false
    };
    let session = {
        sessionId: 'ride-1',
        lastSequence: 0,
        lowPower: options.lowPower === true
    };
    let appVisible = options.appVisible !== false;
    let timerId = 0;

    const plugin = {
        async getStatus() {
            calls.push(['getStatus']);
            return { ...status };
        },
        async start(args) {
            calls.push(['start', args]);
            status.active = true;
            status.sessionId = args.sessionId;
            status.mode = args.mode;
            status.paused = false;
            status.lowPower = args.lowPower === true;
            status.lastError = null;
            status.serviceRunning = true;
            status.stoppedByUser = false;
        },
        async setMode(args) {
            calls.push(['setMode', args]);
            if (!status.active || status.sessionId !== args.sessionId) throw new Error('inactive');
            status.mode = args.mode;
            status.paused = args.paused;
            status.lowPower = args.lowPower === true;
            status.serviceRunning = true;
        },
        async stop(args) {
            calls.push(['stop', args]);
            if (status.sessionId === args.sessionId) {
                status.active = false;
                status.serviceRunning = false;
            }
        },
        async getPendingEvents(args) {
            calls.push(['getPendingEvents', args]);
            const events = queue.filter(item =>
                item.sessionId === args.sessionId && item.sequence > args.afterSequence
            ).slice(0, args.limit);
            const lastSequence = events.length ? events[events.length - 1].sequence : args.afterSequence;
            return {
                sessionId: args.sessionId,
                events: events.map(item => ({ ...item })),
                hasMore: queue.some(item =>
                    item.sessionId === args.sessionId && item.sequence > lastSequence
                )
            };
        },
        async acknowledgeEvents(args) {
            calls.push(['acknowledgeEvents', args]);
            if (options.failAcknowledge) {
                const error = options.failAcknowledge(args);
                if (error) throw error;
            }
            for (let i = queue.length - 1; i >= 0; i--) {
                if (queue[i].sessionId === args.sessionId && queue[i].sequence <= args.throughSequence) {
                    queue.splice(i, 1);
                }
            }
        },
        async discardSession(args) {
            calls.push(['discardSession', args]);
            for (let i = queue.length - 1; i >= 0; i--) {
                if (queue[i].sessionId === args.sessionId) queue.splice(i, 1);
            }
            if (status.sessionId === args.sessionId) {
                status.active = false;
                status.serviceRunning = false;
                status.sessionId = null;
                status.mode = null;
            }
        }
    };

    const bridge = createNativeGpsBridge({
        getPlugin: () => plugin,
        getSession: () => session,
        onPosition: (position, event) => {
            calls.push(['position', event.sequence, position]);
        },
        onCheckpoint: async (id, sequence) => {
            calls.push(['checkpoint', id, sequence]);
            if (options.failCheckpoint && options.failCheckpoint(id, sequence)) return false;
            saved.set(id, sequence);
            session = { ...session, sessionId: id, lastSequence: sequence };
            return true;
        },
        onError: error => calls.push(['error', error.message]),
        onInterrupted: interruption => interruptions.push(interruption),
        isRecording: () => options.isRecording === true,
        isVisible: () => true,
        isAppVisible: () => appVisible,
        setTimeout(callback, delay) {
            const id = ++timerId;
            timers.set(id, callback);
            calls.push(['setTimeout', delay]);
            return id;
        },
        clearTimeout(id) { timers.delete(id); },
        autoPoll: options.autoPoll === true
    });

    function addEvent(sequence, sessionId = 'ride-1') {
        queue.push({
            sessionId,
            sequence,
            timestamp: 1000 + sequence,
            coords: {
                latitude: 42, longitude: -8, accuracy: 5,
                altitude: 100, altitudeAccuracy: 2, speed: 2, heading: 90
            }
        });
        status.lastSequence = Math.max(status.lastSequence, sequence);
        status.pendingCount = queue.length;
    }

    return {
        bridge, calls, queue, saved, status, plugin, addEvent, interruptions,
        getSession: () => ({ ...session }),
        setSession: value => { session = value; },
        setAppVisible: value => { appVisible = value; },
        async runNextPoll() {
            const [id, callback] = timers.entries().next().value || [];
            assert.notEqual(id, undefined, 'expected a scheduled native GPS poll');
            timers.delete(id);
            await callback();
        }
    };
}

test('native GPS persists a batch checkpoint before acknowledging its SQLite events', async () => {
    const f = fixture();
    f.addEvent(1);

    assert.equal(await f.bridge.start(), true);

    const checkpointIndex = f.calls.findIndex(call => call[0] === 'checkpoint' && call[2] === 1);
    const acknowledgeIndex = f.calls.findIndex(call =>
        call[0] === 'acknowledgeEvents' && call[1].throughSequence === 1
    );
    assert.ok(checkpointIndex >= 0);
    assert.ok(acknowledgeIndex > checkpointIndex);
    assert.equal(f.queue.length, 0);
    assert.equal(f.saved.get('ride-1'), 1);
});

test('native GPS invokes the first-position callback before checkpointing', async () => {
    const f = fixture();
    await f.bridge.start();
    f.addEvent(1);
    const callbackCalls = [];

    await f.bridge.flush({
        async onFirstPosition(timestamp) {
            callbackCalls.push(['first-position', timestamp]);
            f.calls.push(['first-position', timestamp]);
        }
    });

    const callbackIndex = f.calls.findIndex(call => call[0] === 'first-position');
    const checkpointIndex = f.calls.findIndex(call =>
        call[0] === 'checkpoint' && call[2] === 1
    );
    assert.ok(callbackIndex >= 0);
    assert.ok(checkpointIndex > callbackIndex);
    assert.equal(callbackCalls[0][1], 1001);
});

test('native GPS checkpoints and acknowledges a backlog once per batch', async () => {
    const f = fixture();
    f.addEvent(1);
    f.addEvent(2);
    f.addEvent(3);

    assert.equal(await f.bridge.start(), true);

    assert.deepEqual(
        f.calls.filter(call => call[0] === 'checkpoint' && call[2] > 0).map(call => call[2]),
        [3]
    );
    assert.deepEqual(
        f.calls.filter(call => call[0] === 'acknowledgeEvents' && call[1].throughSequence > 0)
            .map(call => call[1].throughSequence),
        [3]
    );
    assert.deepEqual(
        f.calls.filter(call => call[0] === 'position').map(call => call[1]),
        [1, 2, 3]
    );
    assert.equal(f.queue.length, 0);
    assert.equal(f.saved.get('ride-1'), 3);
});

test('native GPS retains the SQLite event when the IndexedDB checkpoint fails', async () => {
    const f = fixture({ failCheckpoint: (_id, sequence) => sequence > 0 });
    f.addEvent(1);
    f.addEvent(2);

    await assert.rejects(f.bridge.start(), /No se pudo guardar el punto GPS/);

    assert.equal(f.queue.length, 2);
    assert.equal(f.calls.some(call =>
        call[0] === 'acknowledgeEvents' && call[1].throughSequence === 1
    ), false);
});

test('native GPS re-acknowledges a committed checkpoint after interruption without replaying the point', async () => {
    const f = fixture();
    f.addEvent(1);
    let fail = true;
    f.plugin.acknowledgeEvents = async args => {
        if (fail && args.throughSequence === 1) {
            fail = false;
            throw new Error('simulated ack interruption');
        }
        for (let i = f.queue.length - 1; i >= 0; i--) {
            if (f.queue[i].sessionId === args.sessionId && f.queue[i].sequence <= args.throughSequence) {
                f.queue.splice(i, 1);
            }
        }
    };

    await assert.rejects(f.bridge.start(), /simulated ack interruption/);
    const replayCallsBeforeRestart = f.calls.filter(call => call[0] === 'position').length;
    const secondBridge = createNativeGpsBridge({
        getPlugin: () => f.plugin,
        getSession: () => ({ sessionId: 'ride-1', lastSequence: f.saved.get('ride-1') }),
        onPosition() { throw new Error('a committed point must not be replayed'); },
        onCheckpoint: async () => true,
        autoPoll: false
    });

    assert.equal(await secondBridge.start(), true);
    assert.equal(f.queue.length, 0);
    assert.equal(f.calls.filter(call => call[0] === 'position').length, replayCallsBeforeRestart);
});

test('native GPS manual pause stops inserts and commits already queued fixes', async () => {
    const f = fixture();
    await f.bridge.start();
    f.addEvent(1);

    assert.equal(await f.bridge.pause({ recordWhilePaused: true }), true);

    const pauseIndex = f.calls.findIndex(call =>
        call[0] === 'setMode' && call[1].paused === true
    );
    const positionIndex = f.calls.findIndex(call => call[0] === 'position' && call[1] === 1);
    const acknowledgeIndex = f.calls.findIndex(call =>
        call[0] === 'acknowledgeEvents' && call[1].throughSequence === 1
    );
    assert.ok(pauseIndex >= 0);
    assert.ok(positionIndex > pauseIndex);
    assert.ok(acknowledgeIndex > positionIndex);
    assert.equal(f.status.paused, true);
    assert.equal(f.queue.length, 0);
});

test('native GPS clears pause transition when draining fails after pausing', async () => {
    const f = fixture({
        failAcknowledge: args => args.throughSequence > 0
            ? new Error('simulated acknowledgement failure')
            : null
    });
    await f.bridge.start();
    f.addEvent(1);

    await assert.rejects(f.bridge.pause(), /simulated acknowledgement failure/);

    assert.equal(f.bridge.isPauseTransition(), false);
    assert.equal(f.bridge.isPaused(), true);
    assert.equal(f.queue.length, 1);
});

test('native GPS lets lifecycle callers always release an explicit pause transition', async () => {
    const f = fixture({ autoPoll: true });
    await f.bridge.start();

    f.bridge.beginPauseTransition();
    assert.equal(f.bridge.isPauseTransition(), true);
    f.bridge.endPauseTransition();

    assert.equal(f.bridge.isPauseTransition(), false);
    await f.runNextPoll();
    assert.ok(f.calls.some(call => call[0] === 'getStatus'));
});

test('native GPS resumes the same paused session and restarts polling state', async () => {
    const f = fixture();
    await f.bridge.start();
    await f.bridge.pause({ recordWhilePaused: true });
    assert.equal(f.bridge.isPauseTransition(), false);

    assert.equal(await f.bridge.start(), true);
    assert.equal(f.status.paused, false);
    assert.equal(f.bridge.isPaused(), false);
    assert.equal(f.bridge.isPauseTransition(), false);
});

test('native GPS does not restart a stopped foreground service from the background', async () => {
    const f = fixture({ autoPoll: true });
    await f.bridge.start();
    f.setAppVisible(false);
    f.status.active = false;

    const startCallsBeforePoll = f.calls.filter(call => call[0] === 'start').length;
    await f.runNextPoll();

    assert.equal(f.calls.filter(call => call[0] === 'start').length, startCallsBeforePoll);
    assert.ok(f.calls.some(call => call[0] === 'error'
        && /abre SENDA para reanudar/.test(call[1])));

    f.setAppVisible(true);
    await f.runNextPoll();
    assert.equal(f.calls.filter(call => call[0] === 'start').length, startCallsBeforePoll + 1);
});

test('native GPS refuses direct service starts while the app is backgrounded', async () => {
    const f = fixture({ appVisible: false });

    assert.equal(await f.bridge.start(), false);
    assert.equal(f.calls.some(call => call[0] === 'start'), false);
    assert.ok(f.calls.some(call => call[0] === 'error'
        && /abre SENDA para reanudar/.test(call[1])));
});

test('a new recording starts when Android has no prior GPS service session', async () => {
    const f = fixture({ isRecording: true });

    assert.equal(await f.bridge.start(), true);
    assert.equal(f.bridge.isInterrupted(), false);
    assert.equal(f.calls.filter(call => call[0] === 'start').length, 1);
});

test('native GPS slows polling in low-power mode and restores normal polling on resume', async () => {
    const f = fixture({ autoPoll: true, lowPower: true });

    assert.equal(await f.bridge.start({ mode: 'recording', lowPower: true }), true);
    assert.equal(f.calls.find(call => call[0] === 'start')[1].lowPower, true);
    assert.ok(f.calls.some(call => call[0] === 'setTimeout' && call[1] === 5000));

    f.setSession({ ...f.getSession(), lowPower: false });
    assert.equal(await f.bridge.start({ mode: 'recording', lowPower: false }), true);
    assert.ok(f.calls.some(call => call[0] === 'setTimeout' && call[1] === 1000));
});

test('starting an interrupted recording does not silently restart its stopped service', async () => {
    const f = fixture({ isRecording: true });
    await f.bridge.start();
    f.status.active = false;
    f.status.serviceRunning = false;
    f.status.lastError = null;

    assert.equal(await f.bridge.start(), false);
    assert.equal(f.bridge.isInterrupted(), true);
    assert.equal(f.interruptions[0].reason, 'service-stopped');
    assert.equal(f.calls.filter(call => call[0] === 'start').length, 1);
});

test('native GPS restarts a persisted session when Android no longer has the service running', async () => {
    const f = fixture({ autoPoll: true });
    await f.bridge.start();
    f.status.serviceRunning = false;

    await f.runNextPoll();

    assert.equal(f.status.active, true);
    assert.equal(f.status.serviceRunning, true);
    assert.equal(f.calls.filter(call => call[0] === 'start').length, 2);
});

test('native GPS does not automatically restart after the notification stop action', async () => {
    const f = fixture({ autoPoll: true });
    await f.bridge.start();
    f.status.active = false;
    f.status.serviceRunning = false;
    f.status.stoppedByUser = true;

    await f.runNextPoll();

    assert.equal(f.calls.filter(call => call[0] === 'start').length, 1);
    assert.equal(f.bridge.isActive(), false);
    assert.ok(f.calls.some(call => call[0] === 'error'
        && /las posiciones pendientes se conservan/.test(call[1])));
});

test('native GPS reports a service-side pause after its JS heartbeat expires', async () => {
    const f = fixture({ autoPoll: true });
    await f.bridge.start();
    f.status.paused = true;

    await f.runNextPoll();

    assert.equal(f.bridge.isPaused(), true);
    assert.ok(f.calls.some(call => call[0] === 'error'
        && /15 minutos sin confirmación/.test(call[1])));
});

test('native GPS classifies a revoked location permission separately from a generic service stop', async () => {
    const f = fixture({ autoPoll: true, isRecording: true });
    await f.bridge.start();
    f.status.active = false;
    f.status.serviceRunning = false;
    f.status.lastError = 'Android ha revocado el permiso de ubicación precisa.';

    await f.runNextPoll();

    assert.equal(f.interruptions[0].reason, 'permission-revoked');
});

test('native GPS classifies disabled system location separately from a generic service stop', async () => {
    const f = fixture({ autoPoll: true, isRecording: true });
    await f.bridge.start();
    f.status.active = false;
    f.status.serviceRunning = false;
    f.status.lastError = 'Los servicios de ubicación están desactivados.';

    await f.runNextPoll();

    assert.equal(f.interruptions[0].reason, 'location-disabled');
});

test('recording interruptions require an explicit resume and preserve the pending session', async () => {
    const f = fixture({ autoPoll: true, isRecording: true });
    await f.bridge.start();
    f.status.paused = true;

    await f.runNextPoll();

    assert.equal(f.bridge.isInterrupted(), true);
    assert.equal(f.interruptions[0].reason, 'heartbeat-timeout');
    assert.equal(await f.bridge.start(), false);
    assert.equal(f.calls.filter(call => call[0] === 'start').length, 1);

    f.bridge.allowManualResume();
    assert.equal(await f.bridge.start(), true);
    assert.equal(f.status.paused, false);
    assert.equal(f.bridge.isInterrupted(), false);
});

test('a notification stop pauses recording until the user explicitly resumes it', async () => {
    const f = fixture({ autoPoll: true, isRecording: true });
    await f.bridge.start();
    f.status.active = false;
    f.status.serviceRunning = false;
    f.status.stoppedByUser = true;

    await f.runNextPoll();

    assert.equal(f.bridge.isInterrupted(), true);
    assert.equal(f.interruptions[0].reason, 'user-stopped');
    assert.equal(f.calls.filter(call => call[0] === 'start').length, 1);

    f.bridge.allowManualResume();
    assert.equal(await f.bridge.start(), true);
    assert.equal(f.status.stoppedByUser, false);
    assert.equal(f.bridge.isInterrupted(), false);
});

test('native GPS automatic resume from onPosition does not deadlock an active drain', async () => {
    const f = fixture();
    f.addEvent(1);
    let bridge;
    let resumeRequested = false;

    bridge = createNativeGpsBridge({
        getPlugin: () => f.plugin,
        getSession: () => f.getSession(),
        onPosition: async () => {
            if (!resumeRequested) {
                resumeRequested = true;
                await bridge.start({ mode: 'recording' });
            }
        },
        onCheckpoint: async (id, sequence) => {
            f.saved.set(id, sequence);
            f.setSession({ sessionId: id, lastSequence: sequence });
            return true;
        },
        autoPoll: false
    });

    assert.equal(await bridge.start(), true);
    assert.equal(resumeRequested, true);
    assert.equal(f.queue.length, 0);
    assert.equal(f.saved.get('ride-1'), 1);
});

test('native GPS route following while a recording is manually paused does not tag fixes as recording points', async () => {
    const f = fixture();
    await f.bridge.start();
    await f.bridge.pause({ recordWhilePaused: false });
    f.addEvent(1);

    assert.equal(await f.bridge.start({
        mode: 'following',
        recordWhilePaused: false
    }), true);

    const position = f.calls.find(call => call[0] === 'position' && call[1] === 1);
    assert.ok(position);
    assert.equal(position[2].nativeReplayDuringPause, undefined);
});

test('native GPS discards a session only after stopping its service and without replaying queued points', async () => {
    const f = fixture();
    await f.bridge.start();
    f.addEvent(1);

    await f.bridge.discardSession('ride-1');

    const stopIndex = f.calls.findIndex(call => call[0] === 'stop');
    const discardIndex = f.calls.findIndex(call => call[0] === 'discardSession');
    assert.ok(stopIndex >= 0);
    assert.ok(discardIndex > stopIndex);
    assert.equal(f.calls.some(call => call[0] === 'position' && call[1] === 1), false);
    assert.equal(f.queue.length, 0);
});
