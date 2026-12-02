'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const statisticsEngine = require('../app/statistics-engine.js');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-following.js'), 'utf8');

function routeContext({ maxMathArguments = Infinity } = {}) {
    const announcements = [];
    const messages = [];
    const navigationWakes = [];
    const backgroundStops = [];
    const elements = new Map();
    const math = Object.create(Math);
    math.min = (...values) => {
        if (values.length > maxMathArguments) throw new RangeError('too many arguments');
        return Math.min(...values);
    };
    math.max = (...values) => {
        if (values.length > maxMathArguments) throw new RangeError('too many arguments');
        return Math.max(...values);
    };
    const getElement = id => {
        if (!elements.has(id)) {
            const element = {
                textContent: '',
                attributes: new Map(),
                classes: new Set(),
                style: {},
                addEventListener() {},
                setAttribute(name, value) { this.attributes.set(name, String(value)); },
                classList: {
                    add(name) { element.classes.add(name); },
                    remove(name) { element.classes.delete(name); }
                }
            };
            elements.set(id, element);
        }
        return elements.get(id);
    };
    const context = vm.createContext({
        Math: math,
        Number,
        Array,
        MTBStatisticsEngine: statisticsEngine,
        routeProfileCoords: [],
        routeProfilePointCount: 0,
        followedRoute: null,
        isRecording: false,
        lastLat: null,
        lastLon: null,
        recordingPois: [],
        savedRouteLayer: null,
        map: null,
        OFFROUTE_M: 60,
        BACKONROUTE_M: 30,
        offRouteState: false,
        offRouteAudioContext: null,
        navigator: {},
        dist(a, b) {
            const radians = Math.PI / 180;
            const dLat = (b[0] - a[0]) * radians;
            const dLon = (b[1] - a[1]) * radians;
            const sinLat = Math.sin(dLat / 2);
            const sinLon = Math.sin(dLon / 2);
            return 6371000 * 2 * Math.asin(Math.sqrt(
                sinLat * sinLat + Math.cos(a[0] * radians) * Math.cos(b[0] * radians) * sinLon * sinLon
            ));
        },
        bearingBetween(from, to) {
            const radians = Math.PI / 180;
            const lat1 = from[0] * radians, lat2 = to[0] * radians;
            const dLon = (to[1] - from[1]) * radians;
            const y = Math.sin(dLon) * Math.cos(lat2);
            const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
            return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
        },
        localStorage: { getItem: () => null },
        window: { speechSynthesis: { cancel() {}, speak: utterance => announcements.push(utterance.text) } },
        SpeechSynthesisUtterance: class {
            constructor(text) { this.text = text; }
        },
        screenWakeForNavigation: () => navigationWakes.push(true),
        toast: message => messages.push(message),
        goToPage() {},
        clearLastRideMapPreview() {},
        showRoutePoisOnMap() {},
        gainCumulative: points => new Float64Array(points.length),
        refreshGpsMode() {},
        stopBgWatcher: options => backgroundStops.push(options),
        mapPanelSyncActions() {},
        mapPanelSetExpanded() {},
        mapSideControlsScheduleAutoCollapse() {},
        $: getElement
    });
    vm.runInContext(source, context);
    return {
        context,
        announcements,
        messages,
        navigationWakes,
        backgroundStops,
        elements,
        api: vm.runInContext('({ buildRouteCumulativeDistances, buildRouteManeuvers, buildRouteSpatialIndex, findRouteSpatialMatch, findFollowedRouteMatch, followRoute, unfollowRoute, updateMapRouteProfilePosition, checkUpcomingRouteTurn, checkOffRoute })', context)
    };
}

function meterPoint(north, east) {
    const latitude = 42;
    return [latitude + north / 110540, -8 + east / (111320 * Math.cos(latitude * Math.PI / 180))];
}

function routePoints(direction = 'right') {
    const points = [];
    for (let north = 0; north <= 100; north += 10) points.push(meterPoint(north, 0));
    const sign = direction === 'right' ? 1 : -1;
    for (let east = 10; east <= 120; east += 10) points.push(meterPoint(100, east * sign));
    return points;
}

test('route maneuver analysis finds left and right turns but ignores straight tracks', () => {
    const { api } = routeContext();
    for (const direction of ['right', 'left']) {
        const points = routePoints(direction);
        const cumulative = api.buildRouteCumulativeDistances(points);
        const turns = api.buildRouteManeuvers(points, cumulative);
        assert.equal(turns.length, 1);
        assert.equal(turns[0].direction, direction === 'right' ? 'derecha' : 'izquierda');
        assert.ok(Math.abs(turns[0].distanceMeters - 100) < 15);
    }

    const straight = Array.from({ length: 21 }, (_, index) => meterPoint(index * 10, 0));
    assert.equal(api.buildRouteManeuvers(straight, api.buildRouteCumulativeDistances(straight)).length, 0);
});

test('route following preserves separators and does not measure or match across them', () => {
    const { api, context } = routeContext();
    const route = {
        id: 'separated',
        name: 'Separated route',
        kind: 'recorded',
        points: [
            [...meterPoint(0, 0), 100],
            [...meterPoint(10, 0), 101],
            null,
            [...meterPoint(0, 100), 102],
            [...meterPoint(10, 100), 103]
        ],
        pois: []
    };

    api.followRoute(route);

    assert.equal(context.followedRoute.pts.length, route.points.length);
    assert.equal(context.followedRoute.pts[2], null);
    assert.equal(context.followedRoute.cumulativeMeters[2], context.followedRoute.cumulativeMeters[1]);
    assert.equal(context.followedRoute.cumulativeMeters[3], context.followedRoute.cumulativeMeters[2]);
    assert.ok(context.followedRoute.breakBefore[3]);

    context.followedRoute.progressIndex = 0;
    context.followedRoute.lastGlobalScanAt = Date.now();
    const match = api.findFollowedRouteMatch(
        42 + 5 / 110540,
        -8 + 50 / (111320 * Math.cos(42 * Math.PI / 180))
    );
    assert.ok(match.distance > 40);
});

test('unfollowing stops route-only background GPS but preserves recording GPS', () => {
    const { api, context, backgroundStops } = routeContext();
    context.followedRoute = { id: 'route-1', pois: [] };

    api.unfollowRoute();

    assert.equal(backgroundStops.length, 1);
    assert.equal(backgroundStops[0].resumeForegroundGps, false);

    context.isRecording = true;
    context.followedRoute = { id: 'route-2', pois: [] };
    api.unfollowRoute();

    assert.equal(backgroundStops.length, 1);
});

test('route guidance waits until the rider reaches the segment containing a maneuver', () => {
    const { api, context, announcements } = routeContext();
    context.followedRoute = {
        cumulativeMeters: [0, 10, 10, 10, 40, 50],
        segmentIds: [0, 0, null, 3, 3, 3],
        maneuvers: [{ distanceMeters: 40, segmentId: 3, direction: 'derecha' }],
        nextManeuverIndex: 0,
        nextManeuverWakeIndex: 0
    };

    api.checkUpcomingRouteTurn({ index: 1, fraction: 0, distance: 0, segmentId: 0 });
    assert.equal(announcements.length, 0);
    assert.equal(context.followedRoute.nextManeuverIndex, 0);

    api.checkUpcomingRouteTurn({ index: 4, fraction: 0, distance: 0, segmentId: 3 });
    assert.equal(announcements.length, 1);
    assert.match(announcements[0], /Gira a la derecha ahora/);
});

test('route profile renders 100,000 elevation points without expanding math arguments', () => {
    const { context, elements } = routeContext({ maxMathArguments: 1000 });
    const points = Array.from({ length: 100000 }, (_, index) => [42, -8, 100 + index % 20]);
    context.routeProfileCoords = [];
    context.routeProfilePointCount = 0;

    context.renderMapRouteProfile({ name: 'Long route', points, elevationGain: 0 });

    assert.equal(elements.get('map-route-alt').textContent, '100–117 m · +0 m');
});

test('route profile smooths altitude spikes using the statistics elevation tracker', () => {
    const { context, elements } = routeContext();
    const points = [100, 100, 1000, 100, 100].map(altitude => [42, -8, altitude]);

    context.renderMapRouteProfile({ name: 'Elevation spike', points, elevationGain: 0 });

    assert.equal(elements.get('map-route-alt').textContent, '100–100 m · +0 m');
});

test('route profile stays hidden when the followed route has no elevation data', () => {
    const { context, elements } = routeContext();
    const panel = context.$('map-route-profile');
    panel.classes.add('show');

    context.renderMapRouteProfile({
        name: 'Route without elevation',
        points: [[42, -8], [42.001, -8.001]],
        elevationGain: 0
    });

    assert.equal(panel.classes.has('show'), false);
    assert.equal(elements.get('map-route-alt').textContent, '');
    assert.equal(elements.get('map-route-line').attributes.get('d'), '');
});

test('voice guidance announces a turn once when it is within 50 metres and ignores off-route fixes', () => {
    const { api, context, announcements, navigationWakes } = routeContext();
    const points = routePoints();
    const cumulativeMeters = api.buildRouteCumulativeDistances(points);
    const maneuvers = api.buildRouteManeuvers(points, cumulativeMeters);
    context.followedRoute = {
        pts: points, cumulativeMeters, maneuvers, nextManeuverIndex: 0, nextManeuverWakeIndex: 0
    };

    function matchAt(progress, distance = 0) {
        const index = cumulativeMeters.findIndex(value => value > progress) - 1;
        const segmentIndex = Math.max(0, index);
        const length = cumulativeMeters[segmentIndex + 1] - cumulativeMeters[segmentIndex];
        return { index: segmentIndex, fraction: (progress - cumulativeMeters[segmentIndex]) / length, distance };
    }

    api.checkUpcomingRouteTurn(matchAt(maneuvers[0].distanceMeters - 60));
    assert.equal(announcements.length, 0);

    api.checkUpcomingRouteTurn(matchAt(maneuvers[0].distanceMeters - 50));
    assert.equal(announcements.length, 1);
    assert.match(announcements[0], /^Gira a la derecha en 50 metros\.$/);
    assert.equal(navigationWakes.length, 0);

    api.checkUpcomingRouteTurn(matchAt(maneuvers[0].distanceMeters - 40));
    assert.equal(announcements.length, 1);
    assert.equal(navigationWakes.length, 1);

    api.checkUpcomingRouteTurn(matchAt(maneuvers[0].distanceMeters - 35));
    assert.equal(announcements.length, 1);
    assert.equal(navigationWakes.length, 1);

    context.followedRoute.nextManeuverIndex = 0;
    context.followedRoute.nextManeuverWakeIndex = 0;
    api.checkUpcomingRouteTurn(matchAt(maneuvers[0].distanceMeters - 30, 61));
    assert.equal(announcements.length, 1);
    assert.equal(navigationWakes.length, 1);
});

test('route deviation wakes the dimmed OLED cockpit once and return to route keeps the existing voice notice', () => {
    const { api, context, announcements, navigationWakes } = routeContext();
    context.followedRoute = {};

    api.checkOffRoute(42, -8, { distance: 61 });
    api.checkOffRoute(42, -8, { distance: 80 });
    assert.equal(navigationWakes.length, 1);
    assert.match(announcements[0], /fuera de la ruta/);

    api.checkOffRoute(42, -8, { distance: 20 });
    assert.equal(navigationWakes.length, 1);
    assert.equal(announcements[1], 'Has vuelto a la ruta.');
});

test('route matching uses spatial candidates instead of repeatedly scanning a large route', () => {
    const { context, api } = routeContext();
    const points = Array.from({ length: 50000 }, (_, index) => [42, -8 + index * 0.00001]);
    context.followedRoute = {
        pts: points,
        breakBefore: [],
        segmentIds: [],
        spatialIndex: api.buildRouteSpatialIndex(points),
        progressIndex: 0
    };
    let segmentChecks = 0;
    context.pointSegDistM = () => {
        segmentChecks++;
        return 300;
    };
    context.pointSegFraction = () => 0;

    api.findFollowedRouteMatch(42, -8);
    api.findFollowedRouteMatch(42, -8);
    assert.ok(segmentChecks < points.length / 10, `expected bounded scan, got ${segmentChecks}`);
    assert.ok(context.followedRoute.progressIndex < 200);
});

test('spatial route search does not bridge separated track segments', () => {
    const { api } = routeContext();
    const points = [meterPoint(0, 0), meterPoint(10, 0), null, meterPoint(0, 1000), meterPoint(10, 1000)];
    const breaks = [false, false, true, true, false];
    const segmentIds = [0, 0, null, 3, 3];
    const index = api.buildRouteSpatialIndex(points, breaks);

    const match = api.findRouteSpatialMatch(meterPoint(5, 500), index, points, breaks, segmentIds);

    assert.equal(match, null);
});

test('spatial search reports a bounded off-route warning without changing progress', () => {
    const { context, api, messages } = routeContext();
    const points = Array.from({ length: 1000 }, (_, index) => [42, -8 + index * 0.00001]);
    context.followedRoute = {
        pts: points,
        breakBefore: [],
        segmentIds: Array(points.length).fill(0),
        spatialIndex: api.buildRouteSpatialIndex(points),
        progressIndex: 123,
        cumulativeMeters: Array(points.length).fill(0),
        maneuvers: [],
        nextManeuverIndex: 0,
        nextManeuverWakeIndex: 0
    };

    const match = api.findFollowedRouteMatch(43, -8);
    api.checkOffRoute(43, -8, match);

    assert.equal(match.distanceLowerBound, true);
    assert.equal(context.followedRoute.progressIndex, 123);
    assert.match(messages[0], /más de 60 m/);
});

test('route profile cursor finds its interpolation bracket logarithmically', () => {
    const { context, elements, api } = routeContext();
    const coords = Array.from({ length: 32768 }, (_, index) => ({ i: index, x: index, y: index }));
    let reads = 0;
    context.routeProfileCoords = new Proxy(coords, {
        get(target, property, receiver) {
            if (/^(0|[1-9]\d*)$/.test(String(property))) reads++;
            return Reflect.get(target, property, receiver);
        }
    });
    context.routeProfilePointCount = coords.length;
    context.followedRoute = { gainCum: null };
    context.isRecording = false;

    api.updateMapRouteProfilePosition({ index: 16384 });

    assert.equal(elements.get('map-route-cursor').attributes.get('cy'), '16384.0');
    assert.ok(reads < 100, `expected logarithmic access count, got ${reads}`);
});
