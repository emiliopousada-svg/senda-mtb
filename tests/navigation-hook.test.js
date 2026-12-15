'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadNavigationHook({
    valhallaUrl = 'http://valhalla:8002',
    valhallaResponse,
    navigationAllowed = true
} = {}) {
    let route;
    const calls = [];
    const navigationUtilsContext = vm.createContext({
        __hooks: 'hooks',
        module: { exports: {} },
        require(name) {
            if (name === 'hooks/geo_distance_utils.js') {
                return require('../pb_hooks/geo_distance_utils.js');
            }
            throw new Error(`Unexpected navigation utility dependency: ${name}`);
        }
    });
    const navigationUtilsFile = path.join(__dirname, '..', 'pb_hooks', 'navigation-utils.js');
    vm.runInContext(
        fs.readFileSync(navigationUtilsFile, 'utf8'),
        navigationUtilsContext,
        { filename: navigationUtilsFile }
    );
    const navigationUtils = navigationUtilsContext.module.exports;
    const context = vm.createContext({
        DynamicModel: class {
            constructor(defaults) { Object.assign(this, defaults); }
        },
        routerAdd(method, routePath, handler) {
            route = { method, path: routePath, handler };
        },
        __hooks: 'hooks',
        $app: {},
        $security: { randomString: () => '0123456789abcdef0123456789abcdef' },
        require(name) {
            if (name === 'hooks/navigation-utils.js') return navigationUtils;
            if (name === 'hooks/geo_distance_utils.js') {
                return require('../pb_hooks/geo_distance_utils.js');
            }
            if (name === 'hooks/navigation-rate-limit.js') {
                return { isNavigationRequestAllowed: () => navigationAllowed };
            }
            throw new Error(`Unexpected navigation hook dependency: ${name}`);
        },
        $os: { getenv: name => name === 'VALHALLA_URL' ? valhallaUrl : '' },
        $http: {
            send(request) {
                calls.push(request);
                if (Array.isArray(valhallaResponse)) return valhallaResponse.shift();
                return valhallaResponse || {
                    statusCode: 200,
                    json: {
                        trip: {
                            legs: [{
                                summary: { length: 0.3 },
                                shape: encodePolyline6(validSegments[0].points),
                                maneuvers: [
                                    { type: 1, length: 0.1, instruction: 'Continúa por la vía.' },
                                    { type: 10, begin_shape_index: 1, length: 0.2, instruction: 'Gira a la derecha por Camino do Río.' },
                                    { type: 4, length: 0, instruction: 'Has llegado.' }
                                ]
                            }]
                        }
                    }
                };
            }
        },
        console: { error() {} }
    });
    const file = path.join(__dirname, '..', 'pb_hooks', 'navigation.pb.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    return { route, calls };
}

function requestEvent(body) {
    return {
        realIP: () => '192.0.2.1',
        bindBody(model) { Object.assign(model, body); },
        json(status, value) { return { status, body: value }; }
    };
}

function encodePolyline6(points) {
    let previousLatitude = 0;
    let previousLongitude = 0;
    const encodeValue = value => {
        let encoded = value < 0 ? ~(value << 1) : value << 1;
        let result = '';
        while (encoded >= 0x20) {
            result += String.fromCharCode((0x20 | (encoded & 0x1f)) + 63);
            encoded >>>= 5;
        }
        return result + String.fromCharCode(encoded + 63);
    };
    return points.map(([latitude, longitude]) => {
        const scaledLatitude = Math.round(latitude * 1e6);
        const scaledLongitude = Math.round(longitude * 1e6);
        const encoded = encodeValue(scaledLatitude - previousLatitude)
            + encodeValue(scaledLongitude - previousLongitude);
        previousLatitude = scaledLatitude;
        previousLongitude = scaledLongitude;
        return encoded;
    }).join('');
}

const validSegments = [{
    segmentId: 12,
    startDistanceMeters: 1000,
    lengthMeters: 300,
    points: [[42, -8], [42.001, -8.001], [42.002, -8.002]]
}];

test('navigation hook proxies a bounded bicycle trace and returns localized maneuvers', () => {
    const { route, calls } = loadNavigationHook();

    const response = route.handler(requestEvent({ segments: validSegments }));

    assert.equal(route.method, 'POST');
    assert.equal(route.path, '/api/mtb/navigation/maneuvers');
    assert.equal(response.status, 200);
    const maneuvers = JSON.parse(JSON.stringify(response.body.maneuvers));
    assert.equal(maneuvers.length, 1);
    assert.equal(maneuvers[0].segmentId, 12);
    assert.ok(Math.abs(maneuvers[0].distanceMeters - 1150) < 1);
    assert.deepEqual(maneuvers.map(({ instruction }) => instruction), [
        'Gira a la derecha por Camino do Río.'
    ]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].timeout, 2);
    assert.equal(calls[0].url, 'http://valhalla:8002/trace_route');
    const payload = JSON.parse(calls[0].body);
    assert.equal(payload.costing, 'bicycle');
    assert.equal(payload.shape_match, 'map_snap');
    assert.deepEqual(payload.directions_options, { units: 'kilometers', language: 'es-ES' });
    assert.deepEqual(payload.shape.map(point => point.type), ['break', 'through', 'break']);
});

test('navigation hook maps matched maneuver offsets back to the GPS trace distance', () => {
    const { route } = loadNavigationHook({
        valhallaResponse: {
            statusCode: 200,
            json: {
                trip: {
                    legs: [{
                        summary: { length: 1.6 },
                        shape: encodePolyline6([
                            [42, -8],
                            [42.005, -8],
                            [42.005, -7.995],
                            [42.01, -8]
                        ]),
                        maneuvers: [
                            { type: 1, length: 1.2, instruction: 'Continúa.' },
                            { type: 10, begin_shape_index: 1, length: 0.4, instruction: 'Gira a la derecha.' }
                        ]
                    }]
                }
            }
        }
    });
    const segment = {
        segmentId: 4,
        startDistanceMeters: 2000,
        lengthMeters: 1000,
        points: [[42, -8], [42.005, -8], [42.01, -8]]
    };

    const response = route.handler(requestEvent({ segments: [segment] }));

    assert.equal(response.status, 200);
    assert.ok(Math.abs(response.body.maneuvers[0].distanceMeters - 2500) < 1);
});

test('navigation hook leaves routing disabled when no private Valhalla service is configured', () => {
    const { route, calls } = loadNavigationHook({ valhallaUrl: '' });

    const response = route.handler(requestEvent({ segments: validSegments }));

    assert.equal(response.status, 503);
    assert.equal(calls.length, 0);
});

test('navigation hook rate-limits requests before contacting Valhalla', () => {
    const { route, calls } = loadNavigationHook({ navigationAllowed: false });

    const response = route.handler(requestEvent({ segments: validSegments }));

    assert.equal(response.status, 429);
    assert.equal(calls.length, 0);
});

test('navigation hook rejects invalid coordinates before contacting the routing engine', () => {
    const { route, calls } = loadNavigationHook();
    const invalidSegments = [{
        ...validSegments[0],
        points: [[42, -8], [91, -8]]
    }];

    const response = route.handler(requestEvent({ segments: invalidSegments }));

    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
});

test('navigation hook map-matches separated track segments independently', () => {
    const segments = [
        { segmentId: 2, startDistanceMeters: 0, lengthMeters: 100, points: [[42, -8], [42.001, -8]] },
        { segmentId: 9, startDistanceMeters: 500, lengthMeters: 100, points: [[43, -8], [43.001, -8]] }
    ];
    const legs = segments.map((segment, index) => ({
        statusCode: 200,
        json: { trip: { legs: [{
            summary: { length: 0.1 },
            shape: encodePolyline6(segment.points),
            maneuvers: [{
                type: 10,
                begin_shape_index: 0,
                length: 0.1,
                instruction: index ? 'Gira a la derecha.' : 'Gira a la izquierda.'
            }]
        }] } }
    }));
    const { route, calls } = loadNavigationHook({ valhallaResponse: legs });

    const response = route.handler(requestEvent({ segments }));

    assert.equal(response.status, 200);
    assert.equal(calls.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(response.body.maneuvers)), [
        { segmentId: 2, distanceMeters: 0, instruction: 'Gira a la izquierda.' },
        { segmentId: 9, distanceMeters: 500, instruction: 'Gira a la derecha.' }
    ]);
});

test('navigation hook reports a routing outage without exposing upstream response details', () => {
    const { route } = loadNavigationHook({
        valhallaResponse: { statusCode: 500, json: { error: 'internal server details' } }
    });

    const response = route.handler(requestEvent({ segments: validSegments }));

    assert.equal(response.status, 502);
    assert.doesNotMatch(response.body.message, /internal server details/);
});

test('navigation hook rejects a poor map match rather than using misleading road instructions', () => {
    const { route } = loadNavigationHook({
        valhallaResponse: {
            statusCode: 200,
            json: {
                trip: {
                    legs: [{
                        summary: { length: 0.1 },
                        maneuvers: [{ type: 10, length: 0.1, instruction: 'Gira a la derecha.' }]
                    }]
                }
            }
        }
    });

    const response = route.handler(requestEvent({ segments: validSegments }));

    assert.equal(response.status, 502);
    assert.match(response.body.message, /asociar con suficiente precisión/);
});
