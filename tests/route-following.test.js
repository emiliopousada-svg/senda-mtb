'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const statisticsEngine = require('../app/statistics-engine.js');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-following.js'), 'utf8');

function routeContext({ maxMathArguments = Infinity, online = false, cloudApi: cloudApiImpl } = {}) {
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
        isPaused: false,
        autoPaused: false,
        lastLat: null,
        lastLon: null,
        recordingPois: [],
        savedRouteLayer: null,
        map: null,
        OFFROUTE_M: 60,
        BACKONROUTE_M: 30,
        offRouteState: false,
        offRouteAudioContext: null,
        URL,
        document: { baseURI: 'https://example.test/' },
        navigator: { onLine: online },
        getOfflineRoutingGraphForRoute: async () => null,
        cloudApi: cloudApiImpl,
        AbortController,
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
        window: { speechSynthesis: {
            cancel() {},
            getVoices: () => [{ lang: 'es-ES', localService: true }],
            speak: utterance => announcements.push(utterance.text)
        } },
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
        api: vm.runInContext('({ announceRouteVoice, buildRouteCumulativeDistances, buildRouteManeuvers, buildRouteDirectionsSegments, buildRouteSpatialIndex, findRouteSpatialMatch, findFollowedRouteMatch, followRoute, unfollowRoute, updateMapRouteProfilePosition, checkUpcomingRouteTurn, checkOffRoute, routeRejoinTargetIndex, getOfflineRouteEngine, calculateRouteRecalculation, requestRouteRecalculation })', context)
    };
}

function meterPoint(north, east) {
    const latitude = 42;
    return [latitude + north / 110540, -8 + east / (111320 * Math.cos(latitude * Math.PI / 180))];
}

test('route voice falls back to a visible and local turn cue when speech is unavailable', () => {
    const { api, context, messages } = routeContext();
    delete context.window.speechSynthesis;
    context.SpeechSynthesisUtterance = undefined;

    api.announceRouteVoice('Gira a la izquierda en 50 metros.');

    assert.deepEqual(messages, ['Gira a la izquierda en 50 metros.']);
});

test('route voice falls back when the platform speech engine reports an error', () => {
    const { api, context, messages } = routeContext();
    context.window.speechSynthesis.speak = utterance => utterance.onerror({ error: 'network' });

    api.announceRouteVoice('Gira a la derecha en 50 metros.');

    assert.deepEqual(messages, ['Gira a la derecha en 50 metros.']);
});

test('route voice does not select a network-dependent voice', () => {
    const { api, context, messages, announcements } = routeContext();
    context.window.speechSynthesis.getVoices = () => [{ lang: 'es-ES', localService: false }];

    api.announceRouteVoice('Sigue recto.');

    assert.deepEqual(messages, ['Sigue recto.']);
    assert.deepEqual(announcements, []);
});

function routePoints(direction = 'right') {
    const points = [];
    for (let north = 0; north <= 100; north += 10) points.push(meterPoint(north, 0));
    const sign = direction === 'right' ? 1 : -1;
    for (let east = 10; east <= 120; east += 10) points.push(meterPoint(100, east * sign));
    return points;
}

function encodePolyline6(points) {
    let previousLatitude = 0, previousLongitude = 0;
    let encoded = '';
    const append = value => {
        let chunk = value < 0 ? ~(value << 1) : value << 1;
        while (chunk >= 0x20) {
            encoded += String.fromCharCode((0x20 | (chunk & 0x1f)) + 63);
            chunk >>= 5;
        }
        encoded += String.fromCharCode(chunk + 63);
    };
    for (const point of points) {
        const latitude = Math.round(point[0] * 1e6);
        const longitude = Math.round(point[1] * 1e6);
        append(latitude - previousLatitude);
        append(longitude - previousLongitude);
        previousLatitude = latitude;
        previousLongitude = longitude;
    }
    return encoded;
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

test('real routing instructions replace geometric turns and include mapped street names', async () => {
    const calls = [];
    const { api, context, announcements } = routeContext({
        online: true,
        cloudApi: async (...args) => {
            calls.push(args);
            return {
                source: 'valhalla',
                maneuvers: [{
                    segmentId: 0,
                    distanceMeters: 25,
                    instruction: 'Gira a la derecha por Camino do Río.'
                }]
            };
        }
    });
    const attribution = [];
    context.setRouteDirectionsAttribution = enabled => attribution.push(enabled);

    api.followRoute({ id: 'route-real', name: 'Ruta', points: routePoints(), pois: [] });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/api/mtb/navigation/maneuvers');
    assert.equal(calls[0][1], 'POST');
    assert.ok(calls[0][2].segments[0].points.length <= 2000);
    assert.equal(context.followedRoute.maneuvers[0].instruction, 'Gira a la derecha por Camino do Río.');
    assert.deepEqual(attribution, [false, true]);
    api.checkUpcomingRouteTurn({ index: 0, fraction: 0, distance: 0, segmentId: 0 });
    assert.deepEqual(announcements, ['En 30 metros, Gira a la derecha por Camino do Río.']);
    api.unfollowRoute();
    assert.deepEqual(attribution, [false, true, false]);
});

test('routing outage preserves geometric guidance and reports the fallback', async () => {
    const { api, context, messages } = routeContext({
        online: true,
        cloudApi: async () => { throw new Error('routing service unavailable'); }
    });

    api.followRoute({ id: 'route-fallback', name: 'Ruta', points: routePoints(), pois: [] });
    const geometricManeuverCount = context.followedRoute.maneuvers.length;
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(context.followedRoute.maneuvers.length, geometricManeuverCount);
    assert.match(messages[messages.length - 1], /se mantienen los giros aproximados/);
});

test('offline route following does not contact the routing service', () => {
    let routingCalls = 0;
    const { api, context } = routeContext({
        online: false,
        cloudApi: async () => { routingCalls++; }
    });

    api.followRoute({ id: 'route-offline', name: 'Ruta', points: routePoints(), pois: [] });

    assert.equal(routingCalls, 0);
    assert.equal(context.followedRoute.maneuvers.length, 1);
});

test('route recalculation uses the installed local graph while offline', async () => {
    let cloudCalls = 0;
    let localRoutes = 0;
    const installedGraph = { manifestUrl: 'https://example.test/graphs/galicia/manifest.json' };
    const { api, context } = routeContext({
        online: false,
        cloudApi: async () => { cloudCalls++; }
    });
    context.getOfflineRoutingGraphForRoute = async () => installedGraph;
    context.window.MTBRouteEngine = {
        async createRouter(options) {
            assert.equal(options.manifestUrl, installedGraph.manifestUrl);
            return {
                async route() {
                    localRoutes++;
                    return {
                        native: {
                            trip: {
                                legs: [{
                                    shape: 'offline-shape',
                                    summary: { length: 2 },
                                    maneuvers: []
                                }]
                            }
                        }
                    };
                }
            };
        }
    };

    const result = await api.calculateRouteRecalculation(
        [42, -8],
        [43, -7],
        new AbortController().signal
    );

    assert.equal(result.source, 'valhalla-local');
    assert.equal(result.shape, 'offline-shape');
    assert.equal(result.distanceMeters, 2000);
    assert.equal(localRoutes, 1);
    assert.equal(cloudCalls, 0);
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
    assert.deepEqual(
        JSON.parse(JSON.stringify(
            api.buildRouteDirectionsSegments(context.followedRoute).map(segment => segment.segmentId)
        )),
        [0, 3]
    );

    context.followedRoute.progressIndex = 0;
    context.followedRoute.lastGlobalScanAt = Date.now();
    const match = api.findFollowedRouteMatch(
        42 + 5 / 110540,
        -8 + 50 / (111320 * Math.cos(42 * Math.PI / 180))
    );
    assert.ok(match.distance > 40);
});

test('route directions discard singleton fragments before gaps and recording breaks', () => {
    const { api } = routeContext();
    const pointA = meterPoint(0, 0);
    const pointB = meterPoint(0, 100);
    const pointC = meterPoint(10, 100);
    const gapRoute = {
        pts: [pointA, null, pointB, pointC],
        breakBefore: [false, false, true, false],
        segmentIds: [0, null, 2, 2],
        cumulativeMeters: [0, 0, 0, 10]
    };
    const breakRoute = {
        pts: [pointA, pointB, pointC],
        breakBefore: [false, true, false],
        segmentIds: [0, 1, 1],
        cumulativeMeters: [0, 0, 10]
    };

    for (const route of [gapRoute, breakRoute]) {
        const segments = api.buildRouteDirectionsSegments(route);
        assert.equal(segments.length, 1);
        assert.equal(segments[0].points.length, 2);
        assert.deepEqual(
            JSON.parse(JSON.stringify(segments[0].points)),
            [pointB, pointC]
        );
    }
});

test('failed offline engine replacement does not leave a disposed engine cached', async () => {
    const { api, context } = routeContext();
    let created = 0;
    let disposed = 0;
    context.window.MTBRouteEngine = {
        async createRouter({ manifestUrl }) {
            created++;
            if (manifestUrl === 'region-b') throw new Error('replacement failed');
            return { async dispose() { disposed++; } };
        }
    };

    const firstEngine = await api.getOfflineRouteEngine('region-a');
    await assert.rejects(api.getOfflineRouteEngine('region-b'), /replacement failed/);
    const recoveredEngine = await api.getOfflineRouteEngine('region-a');

    assert.notEqual(recoveredEngine, firstEngine);
    assert.equal(created, 3);
    assert.equal(disposed, 1);
});

test('concurrent requests share one offline engine initialization', async () => {
    const { api, context } = routeContext();
    let createCount = 0;
    let resolveEngine;
    const engine = { async dispose() {} };
    context.window.MTBRouteEngine = {
        createRouter() {
            createCount++;
            return new Promise(resolve => { resolveEngine = resolve; });
        }
    };

    const first = api.getOfflineRouteEngine('region-a');
    const second = api.getOfflineRouteEngine('region-a');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(createCount, 1);
    resolveEngine(engine);

    const [firstEngine, secondEngine] = await Promise.all([first, second]);
    assert.equal(firstEngine, engine);
    assert.equal(secondEngine, engine);
});

test('internal AbortError releases route rerouting state for a later retry', async () => {
    const { api, context, messages } = routeContext({
        online: true,
        cloudApi: async () => {
            const error = new Error('routing request interrupted');
            error.name = 'AbortError';
            throw error;
        }
    });
    const points = [meterPoint(0, 0), meterPoint(600, 0)];
    const route = {
        pts: points,
        segmentIds: [0, 0],
        cumulativeMeters: [0, 600],
        lastRecalculationAt: 0,
        rerouting: false
    };
    context.followedRoute = route;
    context.isRecording = true;
    route.hasReachedRoute = true;

    api.requestRouteRecalculation(points[0][0], points[0][1], { index: 0 });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(route.rerouting, false);
    assert.ok(messages.some(message => /routing request interrupted/.test(message)));
});

test('route direction trace sampling is bounded for large GPX tracks', () => {
    const { api } = routeContext();
    const points = Array.from({ length: 50000 }, (_, index) => meterPoint(index, Math.sin(index / 100) * 25));
    const cumulativeMeters = api.buildRouteCumulativeDistances(points);
    const segments = api.buildRouteDirectionsSegments({
        pts: points,
        breakBefore: [],
        segmentIds: Array(points.length).fill(0),
        cumulativeMeters
    });

    assert.equal(segments.length, 1);
    assert.ok(segments[0].points.length <= 2000);
    assert.equal(segments[0].lengthMeters, cumulativeMeters[points.length - 1]);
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

test('unfollowing clears map previews associated with offline, community, and imported routes', () => {
    const { api, context } = routeContext();
    const routePlannerClears = [];
    const communityClears = [];
    context.routePlannerClearPreviewForRoute = routeId => routePlannerClears.push(routeId);
    context.communityClearVisibleRoute = route => communityClears.push(route);
    const routes = [
        { id: 'planned-1', kind: 'offline' },
        { id: 'community-1', kind: 'community' },
        { id: 42, communityRouteId: 'community-2', kind: 'imported' }
    ];

    routes.forEach(route => {
        context.followedRoute = route;
        api.unfollowRoute();
    });

    assert.deepEqual(routePlannerClears, ['planned-1', 'community-1', 42]);
    assert.deepEqual(communityClears, routes);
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
    const profilePath = elements.get('map-route-line').attributes.get('d');
    assert.ok(profilePath.split('L').length < 1300, 'SVG profile path should be pixel-bounded');
    assert.match(profilePath, /,11\.0/);
    assert.match(profilePath, /,53\.0/);
});

test('route profile smooths altitude spikes using the statistics elevation tracker', () => {
    const { context, elements } = routeContext();
    const points = [100, 100, 1000, 100, 100].map(altitude => [42, -8, altitude]);

    context.renderMapRouteProfile({ name: 'Elevation spike', points, elevationGain: 0 });

    assert.equal(elements.get('map-route-alt').textContent, '100–100 m · +0 m');
});

test('route profile horizontal positions use distance instead of sample index', () => {
    const { context } = routeContext();
    const points = [0, 10, 110, 310].map((east, index) =>
        [...meterPoint(0, east), 100 + index]);

    context.renderMapRouteProfile({ name: 'Variable speed route', points, elevationGain: 0 });

    const positions = Array.from(context.routeProfileCoords, point => point.x);
    assert.ok(positions[1] > 8 && positions[1] < 13, `unexpected 10 m position: ${positions[1]}`);
    assert.ok(positions[2] > 108 && positions[2] < 118, `unexpected 110 m position: ${positions[2]}`);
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

test('loading a route far away never recalculates until recording has reached the route', async () => {
    const calls = [];
    const { api, context } = routeContext({
        online: true,
        cloudApi: async path => {
            calls.push(path);
            return { source: 'valhalla', shape: encodePolyline6([meterPoint(20, 100), meterPoint(500, 0)]), distanceMeters: 500, maneuvers: [] };
        }
    });
    const points = [meterPoint(0, 0), meterPoint(600, 0)];
    const route = {
        pts: points,
        breakBefore: [false, false],
        segmentIds: [0, 0],
        cumulativeMeters: api.buildRouteCumulativeDistances(points),
        spatialIndex: api.buildRouteSpatialIndex(points),
        progressIndex: 0,
        offRouteFixCount: 2,
        offRouteSince: Date.now() - 9000,
        lastRecalculationAt: 0,
        rerouting: false,
        hasReachedRoute: false,
        maneuvers: [],
        nextManeuverIndex: 0,
        nextManeuverWakeIndex: 0,
        gainCum: new Float64Array(points.length),
        name: 'Test route'
    };
    context.followedRoute = route;
    context.isRecording = false;

    api.checkOffRoute(...meterPoint(20, 100), { index: 0, distance: 100, segmentId: 0 });
    context.isRecording = true;
    api.checkOffRoute(...meterPoint(20, 100), { index: 0, distance: 100, segmentId: 0 });

    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, []);
    assert.equal(route.pts.length, 2);
    assert.equal(route.hasReachedRoute, false);

    api.checkOffRoute(...points[0], { index: 0, distance: 0, segmentId: 0 });
    assert.equal(route.hasReachedRoute, true);
    assert.equal(route.offRouteFixCount, 0);
});

test('sustained route deviation requests an online reroute and replaces only the remaining track', async () => {
    const calls = [];
    const origin = meterPoint(20, 100);
    let route;
    const { api, context } = routeContext({
        online: true,
        cloudApi: async (path, method, body) => {
            calls.push({ path, method, body });
            if (path === '/api/mtb/navigation/recalculate') {
                return {
                    source: 'valhalla',
                    shape: encodePolyline6([origin, route.pts[targetIndex]]),
                    distanceMeters: 540,
                    maneuvers: []
                };
            }
            return { source: 'valhalla', maneuvers: [] };
        }
    });
    const profilePoints = Array.from({ length: 41 }, (_, index) => [...meterPoint(index * 25, 0), 100]);
    const points = profilePoints.map(point => [point[0], point[1]]);
    const breakBefore = points.map(() => false);
    const segmentIds = points.map(() => 0);
    const cumulativeMeters = api.buildRouteCumulativeDistances(points, breakBefore);
    route = {
        pts: points,
        profilePoints,
        breakBefore,
        segmentIds,
        cumulativeMeters,
        spatialIndex: api.buildRouteSpatialIndex(points, breakBefore),
        maneuvers: [],
        nextManeuverIndex: 0,
        nextManeuverWakeIndex: 0,
        progressIndex: 0,
        gainCum: new Float64Array(points.length),
        offRouteFixCount: 2,
        offRouteSince: Date.now() - 9000,
        lastRecalculationAt: 0,
        rerouting: false,
        name: 'Test route'
    };
    context.followedRoute = route;
    context.isRecording = true;
    route.hasReachedRoute = true;
    const match = { index: 0, distance: 100, segmentId: 0 };
    const targetIndex = api.routeRejoinTargetIndex(route, match);
    context.offRouteState = true;

    api.checkOffRoute(origin[0], origin[1], match);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    const request = calls.find(call => call.path === '/api/mtb/navigation/recalculate');
    assert.ok(request);
    assert.equal(request.method, 'POST');
    assert.deepEqual(JSON.parse(JSON.stringify(request.body)), {
        origin,
        destination: points[targetIndex]
    });
    assert.equal(route.recalculationSource, 'valhalla-online');
    assert.equal(route.pts.length, 2 + points.length - targetIndex - 1);
    assert.deepEqual(JSON.parse(JSON.stringify(route.pts[0])), origin);
    assert.deepEqual(JSON.parse(JSON.stringify(route.pts[1])), points[targetIndex]);
    assert.deepEqual(
        JSON.parse(JSON.stringify(route.pts.slice(2))),
        points.slice(targetIndex + 1)
    );
    assert.equal(route.rerouting, false);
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

test('route profile cursor position follows distance along the current segment', () => {
    const { context, elements, api } = routeContext();
    context.routeProfileCoords = [
        { i: 0, x: 0, y: 50, distanceM: 0 },
        { i: 1, x: 10.3, y: 40, distanceM: 10 },
        { i: 2, x: 113.5, y: 30, distanceM: 110 },
        { i: 3, x: 320, y: 20, distanceM: 310 }
    ];
    context.routeProfilePointCount = 4;
    context.followedRoute = { cumulativeMeters: [0, 10, 110, 310], gainCum: null };
    context.isRecording = false;

    api.updateMapRouteProfilePosition({ index: 1, fraction: 0.5 });

    assert.equal(elements.get('map-route-cursor').attributes.get('cx'), '61.9');
});
