'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadElevationHook({ valhallaUrl = 'http://valhalla:8002', heights } = {}) {
    let route;
    const calls = [];
    const globals = {
        $apis: { bodyLimit(limit) { return { limit }; } },
        DynamicModel: class {
            constructor(defaults) { Object.assign(this, defaults); }
        },
        routerAdd(method, routePath, handler, middleware) {
            const handlerSource = handler.toString();
            route = {
                method,
                path: routePath,
                bodyLimit: middleware,
                handler(event) {
                    const isolatedContext = vm.createContext({ ...globals, event });
                    const isolatedHandler = vm.runInContext(`(${handlerSource})`, isolatedContext);
                    return isolatedHandler(event);
                }
            };
        },
        __hooks: 'hooks',
        require(name) {
            assert.equal(name, 'hooks/navigation-rate-limit.js');
            return { isNavigationRequestAllowed: () => true };
        },
        $os: { getenv: name => name === 'VALHALLA_URL' ? valhallaUrl : '' },
        $http: {
            send(request) {
                calls.push(request);
                return { statusCode: 200, json: { height: heights || [255, 260] } };
            }
        },
        console: { error() {} }
    };
    const context = vm.createContext(globals);
    const file = path.join(__dirname, '..', 'pb_hooks', 'elevation-height.pb.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    return { route, calls };
}

function requestEvent(body) {
    return {
        realIP: () => '192.0.2.2',
        bindBody(model) { Object.assign(model, body); },
        json(status, value) { return { status, body: value }; }
    };
}

test('elevation hook proxies bounded coordinates in an isolated handler context', () => {
    const { route, calls } = loadElevationHook();
    const response = route.handler(requestEvent({
        shape: [{ lat: 42.8782, lon: -8.5448 }, { lat: 42.8783, lon: -8.5447 }]
    }));

    assert.equal(route.method, 'POST');
    assert.equal(route.path, '/api/mtb/elevation/height');
    assert.equal(route.bodyLimit.limit, 262144);
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(response.body.height)), [255, 260]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://valhalla:8002/height');
    assert.deepEqual(JSON.parse(calls[0].body).shape, [
        { lat: 42.8782, lon: -8.5448 },
        { lat: 42.8783, lon: -8.5447 }
    ]);
});

test('elevation hook rejects invalid coordinates before contacting Valhalla', () => {
    const { route, calls } = loadElevationHook();
    const response = route.handler(requestEvent({
        shape: [{ lat: 42, lon: -8 }, { lat: 91, lon: -8 }]
    }));
    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
});

test('elevation hook rejects incomplete DEM coverage', () => {
    const { route } = loadElevationHook({ heights: [255] });
    const response = route.handler(requestEvent({
        shape: [{ lat: 42, lon: -8 }, { lat: 42.001, lon: -8.001 }]
    }));
    assert.equal(response.status, 502);
});

test('elevation hook remains unavailable without a valid Valhalla URL', () => {
    const { route, calls } = loadElevationHook({ valhallaUrl: '' });
    const response = route.handler(requestEvent({
        shape: [{ lat: 42, lon: -8 }, { lat: 42.001, lon: -8.001 }]
    }));
    assert.equal(response.status, 503);
    assert.equal(calls.length, 0);
});
