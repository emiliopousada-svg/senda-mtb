'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createGpsBackgroundService } = require('../app/gps-background.js');

function backgroundGpsFixture(options = {}) {
    const calls = [];
    const callbacks = new Map();
    const timers = new Map();
    const watchdogTimers = new Map();
    const timerDelays = [];
    const state = {
        appExiting: false,
        recording: false,
        paused: false,
        autoPaused: false,
        indoor: false,
        followingRoute: false,
        hidden: true,
        notifications: null,
        now: Date.now()
    };
    let timerId = 0;
    let watcherNumber = 0;
    const plugin = {
        async addWatcher(settings, callback) {
            calls.push(['addWatcher', settings]);
            const id = options.addWatcher
                ? await options.addWatcher(settings, callback)
                : `watcher-${++watcherNumber}`;
            if (typeof id === 'string') callbacks.set(id, callback);
            return id;
        },
        async removeWatcher({ id }) {
            calls.push(['removeWatcher', id]);
            if (options.removeWatcher) return options.removeWatcher({ id });
        },
        async openSettings() { calls.push(['openSettings']); }
    };
    const service = createGpsBackgroundService({
        getPlugin: () => plugin,
        getNotificationsPlugin: () => state.notifications,
        isAppExiting: () => state.appExiting,
        isRecording: () => state.recording,
        isPaused: () => state.paused,
        isAutoPaused: () => state.autoPaused,
        isIndoor: () => state.indoor,
        isFollowingRoute: () => state.followingRoute,
        isVisible: () => !state.hidden,
        isHidden: () => state.hidden,
        async ensureNotificationPermission() { calls.push(['ensureNotificationPermission']); },
        async confirmLocationSettings(message) {
            calls.push(['confirmLocationSettings', message]);
            return Boolean(options.confirmLocationSettings);
        },
        clearForegroundGps() { calls.push(['clearForegroundGps']); },
        startForegroundGps() { calls.push(['startForegroundGps']); },
        onPosition(position) { calls.push(['position', position]); },
        toast(message) { calls.push(['toast', message]); },
        warn(message) { calls.push(['warn', message]); },
        setTimeout(callback, delay) {
            const id = ++timerId;
            timers.set(id, callback);
            timerDelays.push(delay);
            return id;
        },
        clearTimeout(id) { timers.delete(id); },
        scheduleWatchdogTimeout(callback, delay) {
            const id = ++timerId;
            watchdogTimers.set(id, { callback, delay });
            return id;
        },
        cancelWatchdogTimeout(id) { watchdogTimers.delete(id); },
        now: () => state.now
    });

    return {
        service,
        state,
        calls,
        callbacks,
        timers,
        watchdogTimers,
        timerDelays,
        async runNextTimer() {
            const [id, callback] = timers.entries().next().value || [];
            assert.notEqual(id, undefined, 'expected a scheduled recovery attempt');
            timers.delete(id);
            await callback();
            await new Promise(resolve => setImmediate(resolve));
        },
        async runWatchdog() {
            const [id, timer] = watchdogTimers.entries().next().value || [];
            assert.notEqual(id, undefined, 'expected a scheduled GPS silence watchdog');
            watchdogTimers.delete(id);
            await timer.callback();
            await new Promise(resolve => setImmediate(resolve));
        },
        async flush() {
            await new Promise(resolve => setImmediate(resolve));
            await new Promise(resolve => setImmediate(resolve));
        }
    };
}

test('background GPS service registers one watcher and converts native fixes', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;

    assert.equal(await fixture.service.start(), true);
    assert.equal(fixture.service.isActive(), true);
    assert.equal(await fixture.service.start(), true);
    assert.equal(fixture.calls.filter(([name]) => name === 'addWatcher').length, 1);
    assert.equal(
        fixture.calls.find(([name]) => name === 'addWatcher')[1].distanceFilter,
        0
    );

    fixture.callbacks.get('watcher-1')({
        latitude: 42,
        longitude: -8,
        accuracy: 5,
        altitude: 100,
        altitudeAccuracy: 2,
        speed: 3,
        heading: 90,
        time: 1234
    });

    const position = fixture.calls.find(([name]) => name === 'position')[1];
    assert.deepEqual(JSON.parse(JSON.stringify(position)), {
        coords: {
            latitude: 42,
            longitude: -8,
            accuracy: 5,
            altitude: 100,
            altitudeAccuracy: 2,
            speed: 3,
            heading: 90
        },
        timestamp: 1234
    });
});

test('background GPS remains active and uses recording settings during automatic pause', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    fixture.state.paused = true;
    fixture.state.autoPaused = true;

    assert.equal(await fixture.service.start(), true);
    assert.equal(fixture.service.isActive(), true);
    const settings = fixture.calls.find(([name]) => name === 'addWatcher')[1];
    assert.equal(settings.distanceFilter, 0);
    assert.equal(settings.backgroundMessage, 'Grabando tu ruta…');
});

test('background GPS uses route-following distance when not recording', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.followingRoute = true;

    assert.equal(await fixture.service.start(), true);
    assert.equal(
        fixture.calls.find(([name]) => name === 'addWatcher')[1].distanceFilter,
        6
    );
});

test('background GPS watcher changes mode when route following starts or recording pauses', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.followingRoute = true;
    assert.equal(await fixture.service.start(), true);
    fixture.state.recording = true;
    assert.equal(await fixture.service.start(), true);
    fixture.state.paused = true;
    assert.equal(await fixture.service.start(), true);

    const settings = fixture.calls
        .filter(([name]) => name === 'addWatcher')
        .map(([, value]) => value);
    assert.deepEqual(settings.map(value => value.distanceFilter), [6, 0, 6]);
    assert.match(settings[0].backgroundMessage, /Siguiendo/);
    assert.match(settings[1].backgroundMessage, /Grabando/);
    assert.match(settings[2].backgroundMessage, /Siguiendo/);
});

test('background GPS falls back to callback time if the native fix has no timestamp', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')({
        latitude: 42,
        longitude: -8,
        accuracy: 5
    });

    const position = fixture.calls.find(([name]) => name === 'position')[1];
    assert.ok(Number.isFinite(position.timestamp));
    assert.ok(position.timestamp > 0);
});

test('background GPS does not start when the app is idle without a followed route', async () => {
    const fixture = backgroundGpsFixture();

    assert.equal(await fixture.service.start(), false);
    assert.equal(fixture.service.isActive(), false);
    assert.equal(fixture.calls.some(([name]) => name === 'addWatcher'), false);
});

test('auto-paused outdoor recording keeps the watcher watchdog and recovery active', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    await fixture.service.start();

    fixture.state.paused = true;
    fixture.state.autoPaused = true;
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));

    assert.deepEqual(fixture.timerDelays, [2000]);
    await fixture.runNextTimer();

    assert.equal(fixture.service.isActive(), true);
    const settings = fixture.calls
        .filter(([name]) => name === 'addWatcher')
        .map(([, value]) => value);
    assert.deepEqual(settings.map(value => value.distanceFilter), [0, 0]);
    assert.match(settings[1].backgroundMessage, /Grabando/);
});

test('manual pause does not schedule GPS recovery without route following', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    await fixture.service.start();

    fixture.state.paused = true;
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));

    assert.deepEqual(fixture.timerDelays, []);
});

test('indoor recording that follows a route uses navigation watcher settings', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    fixture.state.indoor = true;
    fixture.state.followingRoute = true;

    assert.equal(await fixture.service.start(), true);
    const settings = fixture.calls
        .filter(([name]) => name === 'addWatcher')
        .map(([, value]) => value);
    assert.equal(settings.length, 1);
    assert.equal(settings[0].distanceFilter, 6);
    assert.match(settings[0].backgroundMessage, /Siguiendo/);
});

test('failed route-only watcher startup schedules bounded recovery', async () => {
    let attempts = 0;
    const fixture = backgroundGpsFixture({
        async addWatcher() {
            if (++attempts === 1) throw new Error('native start failed');
            return `watcher-${attempts}`;
        }
    });
    fixture.state.followingRoute = true;

    assert.equal(await fixture.service.start(), false);
    assert.deepEqual(fixture.timerDelays, [2000]);
    await fixture.runNextTimer();

    assert.equal(fixture.service.isActive(), true);
    assert.equal(attempts, 2);
});

test('background watcher start is blocked during safe app exit', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.appExiting = true;

    assert.equal(await fixture.service.start(), false);
    assert.equal(fixture.calls.some(([name]) => name === 'addWatcher'), false);
});

test('failed watcher removal retains it for a later cleanup attempt', async () => {
    let removeAttempts = 0;
    const fixture = backgroundGpsFixture({
        removeWatcher: async () => {
            if (++removeAttempts === 1) throw new Error('native removal failed');
        }
    });
    fixture.state.recording = true;
    await fixture.service.start();

    await assert.rejects(
        fixture.service.stop({ resumeForegroundGps: false, throwOnError: true }),
        /native removal failed/
    );
    assert.equal(fixture.service.isActive(), false);
    await fixture.service.stop({ resumeForegroundGps: false, throwOnError: true });

    assert.deepEqual(
        fixture.calls.filter(([name]) => name === 'removeWatcher'),
        [['removeWatcher', 'watcher-1'], ['removeWatcher', 'watcher-1']]
    );
});

test('stale watcher cleanup completes before a replacement starts', async () => {
    let removeAttempts = 0;
    let addAttempts = 0;
    const fixture = backgroundGpsFixture({
        async addWatcher() { return `watcher-${++addAttempts}`; },
        async removeWatcher() {
            if (++removeAttempts === 1) throw new Error('native removal failed');
        }
    });
    fixture.state.recording = true;
    await fixture.service.start();
    await fixture.service.stop({ resumeForegroundGps: false });

    assert.equal(await fixture.service.start(), true);
    assert.deepEqual(
        fixture.calls.filter(([name]) => name === 'removeWatcher'),
        [['removeWatcher', 'watcher-1'], ['removeWatcher', 'watcher-1']]
    );
    assert.equal(fixture.calls.filter(([name]) => name === 'addWatcher').length, 2);
    assert.equal(fixture.service.isActive(), true);
});

test('hidden recording reports a background GPS failure by local notification', async () => {
    const fixture = backgroundGpsFixture();
    const notifications = [];
    fixture.state.recording = true;
    fixture.state.notifications = {
        async checkPermissions() { return { display: 'granted' }; },
        async schedule(value) { notifications.push(value); }
    };
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));
    await fixture.flush();

    assert.equal(notifications.length, 1);
    assert.match(notifications[0].notifications[0].body, /GPS en segundo plano ha fallado/);
    assert.equal(fixture.timerDelays[0], 2000);
});

test('silent background watcher is restarted after a reliable 45-second heartbeat timeout', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    await fixture.service.start();

    assert.equal(fixture.watchdogTimers.size, 1);
    assert.equal(Array.from(fixture.watchdogTimers.values())[0].delay, 45000);
    fixture.state.now += 44999;
    await fixture.runWatchdog();
    assert.equal(fixture.service.isActive(), true);
    assert.equal(Array.from(fixture.watchdogTimers.values())[0].delay, 1);

    fixture.state.now += 1;
    await fixture.runWatchdog();
    assert.equal(fixture.service.isActive(), false);
    assert.ok(fixture.calls.some(([name, id]) => name === 'removeWatcher' && id === 'watcher-1'));
    assert.equal(fixture.timerDelays[0], 2000);

    await fixture.runNextTimer();
    assert.equal(fixture.service.isActive(), true);
    assert.equal(fixture.calls.filter(([name]) => name === 'addWatcher').length, 2);
});

test('a background fix resets the GPS silence watchdog deadline', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    await fixture.service.start();
    fixture.state.now += 30000;
    fixture.callbacks.get('watcher-1')({
        latitude: 42,
        longitude: -8,
        accuracy: 5
    });

    assert.equal(fixture.watchdogTimers.size, 1);
    assert.equal(Array.from(fixture.watchdogTimers.values())[0].delay, 45000);
    fixture.state.now += 30000;
    await fixture.runWatchdog();
    assert.equal(fixture.service.isActive(), true);
    assert.equal(Array.from(fixture.watchdogTimers.values())[0].delay, 15000);
});

test('visible GPS failure keeps foreground tracking and applies bounded retry delays', async () => {
    let addAttempts = 0;
    const fixture = backgroundGpsFixture({
        async addWatcher() {
            if (++addAttempts === 1) return 'watcher-1';
            throw new Error('native start failed');
        }
    });
    fixture.state.recording = true;
    fixture.state.hidden = false;
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));

    assert.equal(fixture.calls.filter(([name]) => name === 'startForegroundGps').length, 1);
    for (let attempt = 0; attempt < 3; attempt++) await fixture.runNextTimer();

    assert.deepEqual(fixture.timerDelays, [2000, 5000, 15000]);
    assert.equal(fixture.calls.filter(([name]) => name === 'startForegroundGps').length, 2);
    assert.ok(fixture.calls.some(([name, message]) =>
        name === 'toast' && /No se pudo recuperar el GPS/.test(message)
    ));
    assert.equal(fixture.timers.size, 0);
});

test('successful watcher registration without a valid fix does not reset bounded recovery attempts', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    fixture.state.hidden = false;
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));

    for (let attempt = 0; attempt < 3; attempt++) {
        await fixture.runNextTimer();
        fixture.callbacks.get(`watcher-${attempt + 2}`)(null, new Error('location provider stopped'));
    }

    assert.deepEqual(fixture.timerDelays, [2000, 5000, 15000]);
    assert.ok(fixture.calls.some(([name, message]) =>
        name === 'toast' && /No se pudo recuperar el GPS/.test(message)
    ));
});

test('a reliable background GPS fix resets the recovery attempt budget', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    fixture.state.hidden = false;
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));

    await fixture.runNextTimer();
    fixture.callbacks.get('watcher-2')({
        latitude: 42,
        longitude: -8,
        accuracy: 50
    });
    fixture.callbacks.get('watcher-2')(null, new Error('location provider stopped'));
    await fixture.runNextTimer();
    fixture.callbacks.get('watcher-3')({
        latitude: 42,
        longitude: -8,
        accuracy: 5
    });
    fixture.callbacks.get('watcher-3')(null, new Error('location provider stopped'));

    assert.deepEqual(fixture.timerDelays, [2000, 5000, 2000]);
});

test('stale notification permission results do not notify after recording becomes visible', async () => {
    let resolvePermission;
    const notifications = [];
    const fixture = backgroundGpsFixture();
    fixture.state.recording = true;
    fixture.state.notifications = {
        checkPermissions() {
            return new Promise(resolve => { resolvePermission = resolve; });
        },
        async schedule(value) { notifications.push(value); }
    };
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));
    await fixture.flush();
    fixture.state.hidden = false;
    resolvePermission({ display: 'granted' });
    await fixture.flush();

    assert.deepEqual(notifications, []);
});

test('unauthorized background tracking offers app settings while visible', async () => {
    const fixture = backgroundGpsFixture({ confirmLocationSettings: true });
    fixture.state.recording = true;
    fixture.state.hidden = false;
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')(null, Object.assign(new Error('permission denied'), {
        code: 'NOT_AUTHORIZED'
    }));
    await fixture.flush();

    assert.ok(fixture.calls.some(([name]) => name === 'confirmLocationSettings'));
    assert.ok(fixture.calls.some(([name]) => name === 'openSettings'));
    assert.equal(fixture.timerDelays.length, 0);
});

test('stopping an active watcher waits for native removal', async () => {
    let resolveRemoval;
    const fixture = backgroundGpsFixture({
        removeWatcher() {
            return new Promise(resolve => { resolveRemoval = resolve; });
        }
    });
    fixture.state.recording = true;
    await fixture.service.start();
    assert.equal(fixture.watchdogTimers.size, 1);
    let stopped = false;
    const stopping = fixture.service.stop({
        resumeForegroundGps: false,
        throwOnError: true
    }).then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(stopped, false);
    resolveRemoval();
    await stopping;
    assert.equal(stopped, true);
    assert.equal(fixture.watchdogTimers.size, 0);
});

test('stopping during watcher startup removes the watcher before resolving', async () => {
    let resolveAdd;
    let resolveRemoval;
    let signalAddStarted;
    const fixture = backgroundGpsFixture({
        addWatcher() {
            signalAddStarted();
            return new Promise(resolve => { resolveAdd = resolve; });
        },
        removeWatcher() {
            return new Promise(resolve => { resolveRemoval = resolve; });
        }
    });
    const addStarted = new Promise(resolve => { signalAddStarted = resolve; });

    fixture.state.recording = true;
    const starting = fixture.service.start();
    await addStarted;
    let stopped = false;
    const stopping = fixture.service.stop({
        resumeForegroundGps: false,
        throwOnError: true
    }).then(() => { stopped = true; });
    resolveAdd('watcher-1');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(stopped, false);
    resolveRemoval();
    assert.equal(await starting, false);
    await stopping;
    assert.equal(stopped, true);
});


test('silent route-following watcher is restarted even without an active recording', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.followingRoute = true;
    fixture.state.hidden = false;
    await fixture.service.start();

    assert.equal(fixture.watchdogTimers.size, 1);
    fixture.state.now += 45000;
    await fixture.runWatchdog();

    assert.equal(fixture.service.isActive(), false);
    assert.equal(fixture.timerDelays[0], 2000);
    assert.ok(fixture.calls.some(([name]) => name === 'startForegroundGps'));

    await fixture.runNextTimer();
    assert.equal(fixture.service.isActive(), true);
    assert.equal(fixture.calls.filter(([name]) => name === 'addWatcher').length, 2);
});

test('route-only background watcher errors retain foreground GPS and retry', async () => {
    const fixture = backgroundGpsFixture();
    fixture.state.followingRoute = true;
    fixture.state.hidden = false;
    await fixture.service.start();

    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));

    assert.ok(fixture.calls.some(([name]) => name === 'startForegroundGps'));
    assert.equal(fixture.timerDelays[0], 2000);
    await fixture.runNextTimer();

    assert.equal(fixture.service.isActive(), true);
    assert.equal(fixture.calls.filter(([name]) => name === 'addWatcher').length, 2);
});

test('hidden route-only GPS interruption is reported by local notification', async () => {
    const fixture = backgroundGpsFixture();
    const notifications = [];
    fixture.state.followingRoute = true;
    fixture.state.hidden = true;
    fixture.state.notifications = {
        async checkPermissions() { return { display: 'granted' }; },
        async schedule(value) { notifications.push(value); }
    };
    await fixture.service.start();
    fixture.callbacks.get('watcher-1')(null, new Error('location provider stopped'));
    await fixture.flush();

    assert.equal(notifications.length, 1);
    assert.match(notifications[0].notifications[0].body, /GPS en segundo plano ha fallado/);
    assert.equal(fixture.timerDelays[0], 2000);
});
