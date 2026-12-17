'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-planner.js'), 'utf8');

function plannerApi() {
    const elements = new Map();
    const makeElement = id => {
        const classes = new Set();
        const element = {
            id,
            textContent: '',
            hidden: false,
            children: [],
            listeners: new Map(),
            classList: {
                toggle(name, force) {
                    if (force) classes.add(name);
                    else classes.delete(name);
                },
                contains(name) { return classes.has(name); }
            },
            addEventListener(type, callback) { this.listeners.set(type, callback); },
            setAttribute() {},
            append(...children) { children.forEach(child => this.appendChild(child)); },
            appendChild(child) {
                child.parentNode = this;
                this.children.push(child);
                if (child.id) elements.set(child.id, child);
                return child;
            },
            remove() {
                if (this.parentNode) {
                    const index = this.parentNode.children.indexOf(this);
                    if (index >= 0) this.parentNode.children.splice(index, 1);
                }
                if (this.id) elements.delete(this.id);
            }
        };
        return element;
    };
    for (const id of [
        'page-map', 'route-planner-status', 'route-planner-destination',
        'route-planner-pick-destination', 'route-planner-remove-last',
        'route-planner-result', 'route-planner-difficulty', 'route-planner-follow'
    ]) {
        elements.set(id, makeElement(id));
    }
    const getElement = id => elements.get(id) || null;
    const pageCalls = [];
    const messages = [];
    const addedMarkers = [];
    const routeRequests = [];
    let decodedPoints = [];
    let routeFactory = null;
    const router = {
        async route(request) {
            routeRequests.push(request);
            decodedPoints = [
                [request.origin.lat, request.origin.lon],
                [request.destination.lat, request.destination.lon]
            ];
            if (routeFactory) return routeFactory(request, routeRequests.length - 1);
            const latitude1 = request.origin.lat * Math.PI / 180;
            const latitude2 = request.destination.lat * Math.PI / 180;
            const deltaLatitude = latitude2 - latitude1;
            const deltaLongitude = (request.destination.lon - request.origin.lon) * Math.PI / 180;
            const haversine = Math.sin(deltaLatitude / 2) ** 2
                + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(deltaLongitude / 2) ** 2;
            const directMeters = 6371000 * 2 * Math.atan2(
                Math.sqrt(haversine),
                Math.sqrt(1 - haversine)
            );
            return {
                native: {
                    trip: {
                        legs: [{
                            shape: 'encoded',
                            summary: { length: directMeters * 1.5 / 1000 }
                        }]
                    }
                }
            };
        }
    };
    const map = {
        removedMarkers: [],
        removedLayers: [],
        removeLayer(layer) {
            if (layer && layer.isRoutePreview) this.removedLayers.push(layer);
            else this.removedMarkers.push(layer);
        },
        invalidateSize() {},
        fitBounds() {}
    };
    const L = {
        circleMarker(point, options) {
            const marker = {
                point,
                options,
                addTo(target) { this.map = target; addedMarkers.push(this); return this; },
                bindPopup(message) { this.popup = message; return this; }
            };
            return marker;
        },
        polyline(points) {
            return {
                isRoutePreview: true,
                points,
                addTo(target) { this.map = target; return this; },
                getBounds() { return {}; }
            };
        }
    };
    const context = vm.createContext({
        Math,
        Number,
        Date,
        console,
        document: {
            getElementById: getElement,
            createElement: tagName => {
                const element = makeElement();
                element.tagName = String(tagName).toUpperCase();
                return element;
            }
        },
        navigator: { onLine: false },
        $: getElement,
        map,
        L,
        decodeRoutePolyline6: () => decodedPoints,
        async getOfflineRoutingGraphForRoute() {
            return { release: 'test-release', manifestUrl: 'test-manifest' };
        },
        async getOfflineRouteEngine() { return router; },
        following: true,
        updateCenterBtn() {},
        goToPage(index) { pageCalls.push(index); },
        toast(message) { messages.push(message); },
        setTimeout(callback) { callback(); }
    });
    vm.runInContext(source + `
        globalThis.testApi = {
            routePlannerBuildCosting,
            routePlannerOffsetPoint,
            routePlannerCalculatePointToPoint,
            routePlannerCalculateCircular,
            routePlannerCircularOverlapRatio,
            routePlannerDifficulty,
            routePlannerShowResult,
            routePlannerClearPreviewForRoute,
            routePlannerChooseDestination,
            routePlannerHandleMapClick,
            routePlannerCancelDestinationPicking,
            routePlannerFinishDestinationPicking,
            routePlannerRemoveLastWaypoint,
            get waypoints() { return routePlannerWaypoints; },
            get picking() { return routePlannerPickingDestination; },
            get markers() { return routePlannerWaypointMarkers; }
        };
    `, context);
    const api = context.testApi;
    api.elements = elements;
    api.pageCalls = pageCalls;
    api.messages = messages;
    api.addedMarkers = addedMarkers;
    api.routeRequests = routeRequests;
    api.map = map;
    api.router = router;
    api.setRouteFactory = factory => { routeFactory = factory; };
    api.setDecodedPoints = points => { decodedPoints = points; };
    api.map = map;
    api.isFollowing = () => context.following;
    return api;
}

test('MTB planning uses Valhalla bicycle costing with mountain-bike preference', () => {
    const api = plannerApi();
    const costing = api.routePlannerBuildCosting('mtb');
    assert.equal(costing.costing, 'bicycle');
    assert.equal(costing.costing_options.bicycle.bicycle_type, 'mountain');
    assert.equal(costing.costing_options.bicycle.use_roads, 0.05);
});

test('hiking planning uses pedestrian costing', () => {
    const api = plannerApi();
    const costing = api.routePlannerBuildCosting('hiking');
    assert.equal(costing.costing, 'pedestrian');
    assert.equal(costing.costing_options.pedestrian.walking_speed, 5);
});

test('stopping a planned route clears only its matching map preview', () => {
    const api = plannerApi();
    const routeId = api.routePlannerShowResult({
        points: [[42.5, -8.5], [42.51, -8.49]],
        distanceMeters: 1500
    }, 'mtb', false);

    api.routePlannerClearPreviewForRoute('planned-other');
    assert.equal(api.map.removedLayers.length, 0);

    api.routePlannerClearPreviewForRoute(routeId);
    assert.equal(api.map.removedLayers.length, 1);
    api.routePlannerClearPreviewForRoute(routeId);
    assert.equal(api.map.removedLayers.length, 1);
});

test('circular route waypoint offset is calculated in the requested direction and distance', () => {
    const api = plannerApi();
    const origin = [42.5, -8.5];
    const north = api.routePlannerOffsetPoint(origin, 1000, 0);
    assert.ok(north[0] > origin[0]);
    assert.ok(Math.abs(north[1] - origin[1]) < 0.001);
    const south = api.routePlannerOffsetPoint(origin, 1000, 180);
    assert.ok(south[0] < origin[0]);
});

test('point-to-point route passes through marked waypoints in order and ends at the last one', async () => {
    const api = plannerApi();
    const origin = [42.5, -8.5];
    const waypoints = [[42.51, -8.49], [42.52, -8.48], [42.53, -8.47]];
    const result = await api.routePlannerCalculatePointToPoint(
        origin,
        waypoints,
        api.routePlannerBuildCosting('mtb'),
        undefined
    );

    assert.equal(api.routeRequests.length, 3);
    assert.deepEqual(api.routeRequests.map(request => [
        [request.origin.lat, request.origin.lon],
        [request.destination.lat, request.destination.lon]
    ]), [
        [origin, waypoints[0]],
        [waypoints[0], waypoints[1]],
        [waypoints[1], waypoints[2]]
    ]);
    assert.ok(result.distanceMeters > 0);
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[0])), origin);
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[result.points.length - 1])), waypoints[2]);
});

test('point-to-point route rejects an empty or oversized waypoint list', async () => {
    const api = plannerApi();
    const costing = api.routePlannerBuildCosting('mtb');
    await assert.rejects(
        api.routePlannerCalculatePointToPoint([42.5, -8.5], [], costing),
        /Marca entre uno y tres puntos/
    );
    await assert.rejects(
        api.routePlannerCalculatePointToPoint(
            [42.5, -8.5],
            [[42.5, -8.4], [42.5, -8.3], [42.5, -8.2], [42.5, -8.1]],
            costing
        ),
        /Marca entre uno y tres puntos/
    );
});

test('one marked point is used as the point-to-point endpoint', async () => {
    const api = plannerApi();
    const destination = [42.52, -8.47];
    const result = await api.routePlannerCalculatePointToPoint(
        [42.5, -8.5],
        [destination],
        api.routePlannerBuildCosting('mtb')
    );

    assert.equal(api.routeRequests.length, 1);
    assert.deepEqual(
        [api.routeRequests[0].destination.lat, api.routeRequests[0].destination.lon],
        destination
    );
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[result.points.length - 1])), destination);
});

test('circular routes close exactly at their start and avoid repeated track sections', async () => {
    const api = plannerApi();
    const origin = [42.5, -8.5];
    const result = await api.routePlannerCalculateCircular(
        api.router,
        origin,
        10000,
        api.routePlannerBuildCosting('mtb'),
        undefined
    );

    assert.deepEqual(JSON.parse(JSON.stringify(result.points[0])), origin);
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[result.points.length - 1])), origin);
    assert.ok(result.distanceMeters >= 8000 && result.distanceMeters <= 12000);
    assert.ok(result.overlapRatio >= 0);
});

test('circular and point-to-point summaries label distance as approximate', () => {
    const api = plannerApi();
    const result = { points: [[42.5, -8.5], [42.51, -8.49]], distanceMeters: 12500 };
    api.routePlannerShowResult(result, 'mtb', true);
    assert.match(api.elements.get('route-planner-result').textContent, /^12\.5 km aprox\./);

    api.routePlannerShowResult(result, 'mtb', false);
    assert.match(api.elements.get('route-planner-result').textContent, /^12\.5 km aprox\./);
});

test('circular planner rejects every candidate when each repeats a significant section', async () => {
    const api = plannerApi();
    const sharedTrail = Array.from({ length: 41 }, (_, index) => [42.45 + index * 0.001, -8.5]);
    api.setRouteFactory(request => {
        api.setDecodedPoints([
            [request.origin.lat, request.origin.lon],
            ...sharedTrail,
            [request.destination.lat, request.destination.lon]
        ]);
        return {
            native: {
                trip: {
                    legs: [{ shape: 'encoded', summary: { length: 2.5 } }]
                }
            }
        };
    });

    await assert.rejects(
        api.routePlannerCalculateCircular(
            api.router,
            [42.5, -8.5],
            10000,
            api.routePlannerBuildCosting('mtb')
        ),
        /No se encontró un circuito circular sin repetir tramos de forma significativa/
    );
    assert.ok(api.routeRequests.length > 8);
});

test('circular planning selects the lower-overlap waypoint order', async () => {
    const api = plannerApi();
    const origin = [42.5, -8.5];
    const sharedTrail = [[42.5, -8.499], [42.501, -8.499]];
    const firstCandidateLegs = [];
    api.setRouteFactory((request, index) => {
        const from = [request.origin.lat, request.origin.lon];
        const to = [request.destination.lat, request.destination.lon];
        const points = index < 4
            ? [from, ...sharedTrail, to]
            : [from, to];
        api.setDecodedPoints(points);
        if (index < 4) firstCandidateLegs.push(points);
        const latitude1 = from[0] * Math.PI / 180;
        const latitude2 = to[0] * Math.PI / 180;
        const deltaLatitude = latitude2 - latitude1;
        const deltaLongitude = (to[1] - from[1]) * Math.PI / 180;
        const haversine = Math.sin(deltaLatitude / 2) ** 2
            + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(deltaLongitude / 2) ** 2;
        const directMeters = 6371000 * 2 * Math.atan2(
            Math.sqrt(haversine),
            Math.sqrt(1 - haversine)
        );
        return {
            native: {
                trip: {
                    legs: [{
                        shape: 'encoded',
                        summary: { length: directMeters / 1000 }
                    }]
                }
            }
        };
    });

    const result = await api.routePlannerCalculateCircular(
        api.router,
        origin,
        10000,
        api.routePlannerBuildCosting('mtb'),
        undefined
    );
    const firstCandidate = firstCandidateLegs.flatMap((leg, index) => (
        index === 0 ? leg : leg.slice(1)
    ));
    firstCandidate[0] = origin;
    firstCandidate[firstCandidate.length - 1] = origin;

    assert.ok(api.routeRequests.length > 8);
    assert.ok(result.overlapRatio < api.routePlannerCircularOverlapRatio(firstCandidate));
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[0])), origin);
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[result.points.length - 1])), origin);
});

test('destination selection adds a point and can finish back at the planner', () => {
    const api = plannerApi();
    api.routePlannerChooseDestination();

    assert.equal(api.picking, true);
    assert.deepEqual(api.pageCalls, [0]);
    assert.equal(api.isFollowing(), false);
    assert.equal(api.elements.get('page-map').classList.contains('route-planner-picking-destination'), true);
    assert.ok(api.elements.has('route-planner-pick-prompt'));

    api.routePlannerHandleMapClick({ latlng: { lat: 42.5, lng: -8.5 } });

    assert.equal(api.picking, true);
    assert.deepEqual(JSON.parse(JSON.stringify(api.waypoints)), [[42.5, -8.5]]);
    assert.deepEqual(api.pageCalls, [0]);
    assert.equal(api.elements.get('page-map').classList.contains('route-planner-picking-destination'), true);
    assert.equal(api.elements.has('route-planner-pick-prompt'), true);
    assert.equal(api.addedMarkers.length, 1);
    assert.equal(api.markers[0].popup, 'Punto 1 · llegada');
    assert.match(api.elements.get('route-planner-destination').textContent, /Punto 1 \(llegada\): 42\.50000, -8\.50000/);

    const finishButton = api.elements.get('route-planner-pick-prompt').children[1];
    finishButton.listeners.get('click')();
    assert.equal(api.picking, false);
    assert.deepEqual(api.pageCalls, [0, 3]);
    assert.equal(api.elements.has('route-planner-pick-prompt'), false);
});

test('three map points are routed in order, the last is the endpoint, and the final point can be undone', () => {
    const api = plannerApi();
    const selected = [[42.5, -8.5], [42.6, -8.4], [42.7, -8.3]];
    api.routePlannerChooseDestination();
    selected.forEach(([lat, lng]) => api.routePlannerHandleMapClick({ latlng: { lat, lng } }));

    assert.equal(api.picking, false);
    assert.deepEqual(JSON.parse(JSON.stringify(api.waypoints)), selected);
    assert.deepEqual(api.pageCalls, [0, 3]);
    assert.equal(api.markers.length, 3);
    assert.equal(api.markers[0].popup, 'Punto 1 · paso');
    assert.equal(api.markers[2].popup, 'Punto 3 · llegada');
    assert.equal(api.elements.get('route-planner-pick-destination').disabled, true);

    api.routePlannerRemoveLastWaypoint();

    assert.deepEqual(JSON.parse(JSON.stringify(api.waypoints)), selected.slice(0, 2));
    assert.equal(api.markers.length, 2);
    assert.equal(api.markers[1].popup, 'Punto 2 · llegada');
    assert.equal(api.elements.get('route-planner-pick-destination').disabled, false);
});

test('destination selection can be cancelled from its map prompt', () => {
    const api = plannerApi();
    api.routePlannerChooseDestination();
    const prompt = api.elements.get('route-planner-pick-prompt');
    const cancelButton = prompt.children[2];

    cancelButton.listeners.get('click')();

    assert.equal(api.picking, false);
    assert.deepEqual(api.pageCalls, [0, 3]);
    assert.equal(api.elements.get('page-map').classList.contains('route-planner-picking-destination'), false);
    assert.equal(api.elements.has('route-planner-pick-prompt'), false);
    assert.deepEqual(JSON.parse(JSON.stringify(api.waypoints)), []);
});

test('physical difficulty is estimated from distance and ascent, not technical terrain', () => {
    const api = plannerApi();
    assert.equal(api.routePlannerDifficulty(5000, 0).label, 'Fácil');
    assert.equal(api.routePlannerDifficulty(10000, 300).label, 'Moderada');
    assert.equal(api.routePlannerDifficulty(20000, 600).label, 'Alta');
    assert.equal(api.routePlannerDifficulty(5000, 500).label, 'Muy alta');
    assert.equal(api.routePlannerDifficulty(0, 100), null);
});
