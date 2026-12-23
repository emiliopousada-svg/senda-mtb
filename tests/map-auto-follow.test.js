'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const mapSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'map.js'), 'utf8');
const helperStart = mapSource.indexOf('const ROUTE_DIRECTIONS_ATTRIBUTION');
const helperEnd = mapSource.indexOf('\nfunction initMap()', helperStart);
assert.notEqual(helperStart, -1);
assert.notEqual(helperEnd, -1);
const helperSource = mapSource.slice(helperStart, helperEnd);

function createFollowContext(options = {}) {
    let nextTimerId = 1;
    const timers = new Map();
    const setViews = [];
    const context = vm.createContext({
        isRecording: options.isRecording === true,
        followedRoute: options.followedRoute || null,
        following: options.following === true,
        lastLat: options.lastLat === undefined ? 42.1 : options.lastLat,
        lastLon: options.lastLon === undefined ? -8.2 : options.lastLon,
        lastAccuracy: options.lastAccuracy === undefined ? 50 : options.lastAccuracy,
        lastHeading: null,
        GPS_RECENTER_ACCURACY_M: 100,
        map: {
            getZoom() { return 15; },
            setView(position, zoom) { setViews.push([position, zoom]); }
        },
        updateCenterBtn() {},
        applyMapHeading() {},
        gpsRequestLocationActivation() {},
        toast() {},
        setTimeout(callback, delay) {
            const id = nextTimerId++;
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        }
    });
    vm.runInContext(`${helperSource}\nglobalThis.mapFollowScheduleResume = mapFollowScheduleResume; globalThis.mapFollowManualInteractionStart = mapFollowManualInteractionStart; globalThis.mapFollowManualInteractionEnd = mapFollowManualInteractionEnd; globalThis.mapCenterOnGps = mapCenterOnGps; globalThis.mapFollowBindHandlers = mapFollowBindHandlers;`, context);
    return {
        context,
        timers,
        setViews,
        runTimer(id) {
            const timer = timers.get(id);
            assert.ok(timer);
            timers.delete(id);
            timer.callback();
        }
    };
}

test('automatic map follow resumes after ten seconds for recording and navigation', () => {
    for (const options of [
        { isRecording: true, followedRoute: null },
        { isRecording: false, followedRoute: {} }
    ]) {
        const fixture = createFollowContext(options);
        fixture.context.mapFollowScheduleResume();

        assert.equal(fixture.timers.size, 1);
        const timer = Array.from(fixture.timers.values())[0];
        assert.equal(timer.delay, 10000);
        fixture.runTimer(Array.from(fixture.timers.keys())[0]);

        assert.equal(fixture.context.following, true);
        assert.equal(JSON.stringify(fixture.setViews), JSON.stringify([[[42.1, -8.2], 16]]));
    }
});

test('manual map interaction cancels pending follow and does not recenter while active', () => {
    const fixture = createFollowContext({ isRecording: true });
    fixture.context.mapFollowScheduleResume();
    const pendingTimerId = Array.from(fixture.timers.keys())[0];
    const pendingCallback = fixture.timers.get(pendingTimerId).callback;

    fixture.context.mapFollowManualInteractionStart();
    assert.equal(fixture.context.following, false);
    assert.equal(fixture.timers.size, 0);
    pendingCallback();
    assert.equal(fixture.context.following, false);
    assert.equal(fixture.setViews.length, 0);

    fixture.context.mapFollowManualInteractionEnd();
    assert.equal(fixture.timers.size, 1);
    fixture.runTimer(Array.from(fixture.timers.keys())[0]);
    assert.equal(fixture.context.following, true);
});

test('automatic map follow stays off without recording or navigation', () => {
    const fixture = createFollowContext({ isRecording: false, followedRoute: null });

    fixture.context.mapFollowScheduleResume();

    assert.equal(fixture.timers.size, 0);
    assert.equal(fixture.context.following, false);
});

test('automatic map follow respects the GPS precision limit', () => {
    const fixture = createFollowContext({ isRecording: true, lastAccuracy: 101 });

    fixture.context.mapFollowScheduleResume();
    fixture.runTimer(Array.from(fixture.timers.keys())[0]);

    assert.equal(fixture.context.following, false);
    assert.equal(fixture.setViews.length, 0);
});

test('Center button reactivates GPS follow immediately', () => {
    const fixture = createFollowContext({
        isRecording: false,
        followedRoute: null,
        following: false
    });

    fixture.context.mapCenterOnGps();

    assert.equal(fixture.context.following, true);
    assert.equal(JSON.stringify(fixture.setViews), JSON.stringify([[[42.1, -8.2], 16]]));
});

test('center button exposes whether GPS follow is active', () => {
    const start = mapSource.indexOf('function updateCenterBtn() {');
    const end = mapSource.indexOf("\n$('btn-center').addEventListener", start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const classes = new Set();
    const attributes = {};
    const button = {
        classList: {
            toggle(name, force) {
                if (force) classes.add(name);
                else classes.delete(name);
            }
        },
        setAttribute(name, value) { attributes[name] = value; }
    };
    const centerIndicator = { hidden: true };
    const elements = new Map([
        ['btn-center', button],
        ['gps-center-indicator', centerIndicator]
    ]);
    const context = vm.createContext({
        $: id => elements.get(id),
        following: true,
        lastLat: 42.1,
        lastLon: -8.2,
        userMarker: null
    });
    vm.runInContext(
        `${mapSource.slice(start, end)}\nglobalThis.testUpdateCenterBtn = updateCenterBtn;`,
        context
    );

    context.testUpdateCenterBtn();
    assert.equal(classes.has('active'), true);
    assert.equal(attributes['aria-pressed'], 'true');
    assert.equal(centerIndicator.hidden, false);

    context.following = false;
    context.testUpdateCenterBtn();
    assert.equal(classes.has('active'), false);
    assert.equal(attributes['aria-pressed'], 'false');
    assert.equal(centerIndicator.hidden, true);
});

test('initial map center uses the fresh saved position and otherwise falls back to Galicia', () => {
    const fixture = createFollowContext();
    const now = Date.now();
    const mapHelpers = mapSource.slice(mapSource.indexOf('function mapInitialCenter'), mapSource.indexOf('\nfunction mapCenterOnGps'));
    vm.runInContext(`${mapHelpers}\nglobalThis.testMapInitialCenter = mapInitialCenter;`, fixture.context);

    assert.deepEqual(JSON.parse(JSON.stringify(fixture.context.testMapInitialCenter(
        JSON.stringify({ coordinates: [43.2, -8.6], savedAt: now - 1000 }), now
    ))), [43.2, -8.6]);
    assert.deepEqual(JSON.parse(JSON.stringify(fixture.context.testMapInitialCenter(
        JSON.stringify({ coordinates: [43.2, -8.6], savedAt: now - 31 * 24 * 60 * 60 * 1000 }), now
    ))), [42.8782, -8.5448]);
    assert.deepEqual(JSON.parse(JSON.stringify(fixture.context.testMapInitialCenter(
        JSON.stringify([13.4125, 103.867]), now
    ))), [42.8782, -8.5448]);
});

test('initial map center rejects invalid coordinates and future timestamps', () => {
    const fixture = createFollowContext();
    const now = Date.now();
    const mapHelpers = mapSource.slice(mapSource.indexOf('function mapInitialCenter'), mapSource.indexOf('\nfunction mapCenterOnGps'));
    vm.runInContext(`${mapHelpers}\nglobalThis.testMapInitialCenter = mapInitialCenter;`, fixture.context);

    for (const saved of [
        { coordinates: [91, 0], savedAt: now },
        { coordinates: [42, -8], savedAt: now + 1000 },
        { coordinates: [42], savedAt: now },
        null
    ]) {
        assert.deepEqual(JSON.parse(JSON.stringify(fixture.context.testMapInitialCenter(JSON.stringify(saved), now))), [42.8782, -8.5448]);
    }
});

test('map follow handlers detach before rebinding', () => {
    const fixture = createFollowContext();
    const calls = [];
    const container = {
        addEventListener(name) { calls.push(['add', name]); },
        removeEventListener(name) { calls.push(['remove', name]); }
    };
    const targetMap = {
        getContainer() { return container; },
        on(name) { calls.push(['on', name]); },
        off(name) { calls.push(['off', name]); }
    };

    fixture.context.mapFollowBindHandlers(targetMap);
    fixture.context.mapFollowBindHandlers(targetMap);

    assert.equal(calls.filter(call => call[0] === 'on').length, 10);
    assert.equal(calls.filter(call => call[0] === 'off').length, 5);
    assert.equal(calls.filter(call => call[0] === 'remove').length, 4);
});

test('native wheel and double-click input restart the follow delay', () => {
    const fixture = createFollowContext({ isRecording: true });
    const mapListeners = new Map();
    const containerListeners = new Map();
    const targetMap = {
        getContainer() {
            return {
                addEventListener(name, handler) { containerListeners.set(name, handler); },
                removeEventListener() {}
            };
        },
        on(name, handler) { mapListeners.set(name, handler); },
        off() {}
    };

    fixture.context.mapFollowBindHandlers(targetMap);
    containerListeners.get('wheel')();
    assert.equal(fixture.timers.size, 1);
    const firstTimer = Array.from(fixture.timers.keys())[0];

    mapListeners.get('dblclick')();
    assert.equal(fixture.timers.size, 1);
    assert.equal(fixture.timers.has(firstTimer), false);
});

test('opening a last ride preview cancels a pending follow resume', () => {
    const fixture = createFollowContext({ isRecording: true });
    const openStart = mapSource.indexOf('function openLastRideOnMap(route) {');
    const openEnd = mapSource.indexOf('\nfunction setRouteDirectionsAttribution(', openStart);
    const preview = {
        setLatLngs() {},
        getBounds() { return { isValid() { return false; } }; }
    };
    fixture.context.CommunityRouteGeometry = {
        rawSegments: () => [[[42.1, -8.2], [42.2, -8.3]]]
    };
    fixture.context.preview = preview;
    fixture.context.map = {
        invalidateSize() {},
        fitBounds() {}
    };
    fixture.context.goToPage = () => {};
    fixture.context.toast = () => {};
    vm.runInContext('lastRidePreviewLayer = preview;', fixture.context);
    vm.runInContext(
        `${mapSource.slice(openStart, openEnd)}\nglobalThis.openLastRideOnMap = openLastRideOnMap;`,
        fixture.context
    );
    fixture.context.mapFollowScheduleResume();
    assert.equal(fixture.timers.size, 1);
    const pendingTimerId = Array.from(fixture.timers.keys())[0];

    fixture.context.openLastRideOnMap({ points: [[42.1, -8.2], [42.2, -8.3]] });

    assert.equal(fixture.timers.has(pendingTimerId), false);
    assert.equal(fixture.timers.size, 1);
    assert.equal(Array.from(fixture.timers.values())[0].delay, 180);
});
