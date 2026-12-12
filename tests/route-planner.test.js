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
    for (const id of ['page-map', 'route-planner-status', 'route-planner-destination']) {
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
        removeLayer(marker) { this.removedMarkers.push(marker); },
        invalidateSize() {}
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
            routePlannerBearing,
            routePlannerCalculatePointToPoint,
            routePlannerCalculateCircular,
            routePlannerCircularOverlapRatio,
            routePlannerDifficulty,
            routePlannerChooseDestination,
            routePlannerHandleMapClick,
            routePlannerCancelDestinationPicking,
            get destination() { return routePlannerDestination; },
            get picking() { return routePlannerPickingDestination; },
            get marker() { return routePlannerDestinationMarker; }
        };
    `, context);
    const api = context.testApi;
    api.elements = elements;
    api.pageCalls = pageCalls;
    api.messages = messages;
    api.addedMarkers = addedMarkers;
    api.routeRequests = routeRequests;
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

test('circular route waypoint offset is calculated in the requested direction and distance', () => {
    const api = plannerApi();
    const origin = [42.5, -8.5];
    const north = api.routePlannerOffsetPoint(origin, 1000, 0);
    assert.ok(north[0] > origin[0]);
    assert.ok(Math.abs(north[1] - origin[1]) < 0.001);
    const south = api.routePlannerOffsetPoint(origin, 1000, 180);
    assert.ok(south[0] < origin[0]);
    assert.ok(api.routePlannerBearing(origin, [42.5, -8.4]) > 89);
    assert.ok(api.routePlannerBearing(origin, [42.5, -8.4]) < 91);
});

test('point-to-point route approaches its target distance along the selected forward direction', async () => {
    const api = plannerApi();
    const origin = [42.5, -8.5];
    const directionPoint = [42.5, -8.4];
    api.setRouteFactory(request => {
        const from = [request.origin.lat, request.origin.lon];
        const to = [request.destination.lat, request.destination.lon];
        api.setDecodedPoints([from, to]);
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
                        summary: { length: directMeters * 2 / 1000 }
                    }]
                }
            }
        };
    });
    const result = await api.routePlannerCalculatePointToPoint(
        origin,
        directionPoint,
        10000,
        api.routePlannerBuildCosting('mtb'),
        undefined
    );

    assert.ok(result.distanceMeters >= 8000 && result.distanceMeters <= 12000);
    assert.ok(result.points[result.points.length - 1][1] > origin[1]);
    assert.equal(api.routeRequests.length, 2);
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

    assert.equal(api.routeRequests.length, 8);
    assert.ok(result.overlapRatio < api.routePlannerCircularOverlapRatio(firstCandidate));
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[0])), origin);
    assert.deepEqual(JSON.parse(JSON.stringify(result.points[result.points.length - 1])), origin);
});

test('destination selection clears map overlays, confirms the point and returns to the planner', () => {
    const api = plannerApi();
    api.routePlannerChooseDestination();

    assert.equal(api.picking, true);
    assert.deepEqual(api.pageCalls, [0]);
    assert.equal(api.isFollowing(), false);
    assert.equal(api.elements.get('page-map').classList.contains('route-planner-picking-destination'), true);
    assert.ok(api.elements.has('route-planner-pick-prompt'));

    api.routePlannerHandleMapClick({ latlng: { lat: 42.5, lng: -8.5 } });

    assert.equal(api.picking, false);
    assert.deepEqual(JSON.parse(JSON.stringify(api.destination)), [42.5, -8.5]);
    assert.deepEqual(api.pageCalls, [0, 3]);
    assert.equal(api.elements.get('page-map').classList.contains('route-planner-picking-destination'), false);
    assert.equal(api.elements.has('route-planner-pick-prompt'), false);
    assert.equal(api.addedMarkers.length, 1);
    assert.equal(api.marker.popup, 'Dirección de referencia');
    assert.match(api.elements.get('route-planner-destination').textContent, /42\.50000, -8\.50000/);
});

test('destination selection can be cancelled from its map prompt', () => {
    const api = plannerApi();
    api.routePlannerChooseDestination();
    const prompt = api.elements.get('route-planner-pick-prompt');
    const cancelButton = prompt.children[1];

    cancelButton.listeners.get('click')();

    assert.equal(api.picking, false);
    assert.deepEqual(api.pageCalls, [0, 3]);
    assert.equal(api.elements.get('page-map').classList.contains('route-planner-picking-destination'), false);
    assert.equal(api.elements.has('route-planner-pick-prompt'), false);
    assert.equal(api.destination, null);
});

test('physical difficulty is estimated from distance and ascent, not technical terrain', () => {
    const api = plannerApi();
    assert.equal(api.routePlannerDifficulty(5000, 0).label, 'Fácil');
    assert.equal(api.routePlannerDifficulty(10000, 300).label, 'Moderada');
    assert.equal(api.routePlannerDifficulty(20000, 600).label, 'Alta');
    assert.equal(api.routePlannerDifficulty(5000, 500).label, 'Muy alta');
    assert.equal(api.routePlannerDifficulty(0, 100), null);
});
