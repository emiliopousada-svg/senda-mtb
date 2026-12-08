'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadHook({
    valhallaUrl = 'http://valhalla:8002',
    response,
    navigationAllowed = true
} = {}) {
    let route;
    const calls = [];
    const context = vm.createContext({
        $apis: { bodyLimit(limit) { return { limit }; } },
        DynamicModel: class {
            constructor(defaults) { Object.assign(this, defaults); }
        },
        routerAdd(method, routePath, handler, middleware) {
            route = { method, path: routePath, handler, bodyLimit: middleware };
        },
        __hooks: 'hooks',
        require() {
            return { isNavigationRequestAllowed: () => navigationAllowed };
        },
        $os: { getenv: name => name === 'VALHALLA_URL' ? valhallaUrl : '' },
        $http: {
            send(request) {
                calls.push(request);
                return response || {
                    statusCode: 200,
                    json: {
                        trip: {
                            legs: [{
                                shape: 'encoded-route',
                                summary: { length: 0.42 },
                                maneuvers: [
                                    { length: 0.1, instruction: 'Continúa por la pista.' },
                                    { length: 0.32, instruction: 'Gira a la derecha.' }
                                ]
                            }]
                        }
                    }
                };
            }
        },
        console: { error() {} }
    });
    const file = path.join(__dirname, '..', 'pb_hooks', 'navigation-recalculate.pb.js');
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

test('recalculation hook returns a bounded bicycle route and localized instructions', () => {
    const { route, calls } = loadHook();
    const response = route.handler(requestEvent({ origin: [42, -8], destination: [42.01, -8.02] }));

    assert.equal(route.method, 'POST');
    assert.equal(route.path, '/api/mtb/navigation/recalculate');
    assert.equal(route.bodyLimit.limit, 4096);
    assert.equal(response.status, 200);
    assert.equal(response.body.source, 'valhalla');
    assert.equal(response.body.shape, 'encoded-route');
    assert.equal(response.body.distanceMeters, 420);
    assert.deepEqual(JSON.parse(JSON.stringify(response.body.maneuvers)), [
        { lengthMeters: 100, instruction: 'Continúa por la pista.' },
        { lengthMeters: 320, instruction: 'Gira a la derecha.' }
    ]);
    assert.equal(calls[0].url, 'http://valhalla:8002/route');
    assert.equal(calls[0].timeout, 4);
    const payload = JSON.parse(calls[0].body);
    assert.equal(payload.costing, 'bicycle');
    assert.deepEqual(payload.locations, [
        { lat: 42, lon: -8, type: 'break' },
        { lat: 42.01, lon: -8.02, type: 'break' }
    ]);
    assert.deepEqual(payload.directions_options, { units: 'kilometers', language: 'es-ES' });
});

test('recalculation hook validates GPS coordinates before contacting Valhalla', () => {
    const { route, calls } = loadHook();
    const response = route.handler(requestEvent({ origin: [91, -8], destination: [42, -8] }));

    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
});

test('recalculation hook rate-limits requests before contacting Valhalla', () => {
    const { route, calls } = loadHook({ navigationAllowed: false });
    const response = route.handler(requestEvent({ origin: [42, -8], destination: [42.01, -8.02] }));

    assert.equal(response.status, 429);
    assert.equal(calls.length, 0);
});

test('recalculation hook reports unavailable routing without leaking upstream details', () => {
    const { route } = loadHook({
        response: { statusCode: 500, json: { error: 'private upstream details' } }
    });
    const response = route.handler(requestEvent({ origin: [42, -8], destination: [42.01, -8.02] }));

    assert.equal(response.status, 502);
    assert.doesNotMatch(response.body.message, /private upstream details/);
});
