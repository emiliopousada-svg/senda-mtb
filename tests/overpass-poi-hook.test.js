'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'pb_hooks', 'overpass-poi.pb.js'), 'utf8');
const { overpassPoiQueryIsValid } = require('../pb_hooks/overpass-poi-utils.js');

function queryForAreas(areas) {
    const queries = areas.flatMap(area => {
        const bounds = [area.south, area.west, area.north, area.east].join(',');
        return [
            `nwr["amenity"~"^(drinking_water|fountain|bar|cafe|restaurant|fast_food|hospital|clinic|pharmacy|place_of_worship|shelter)$"](${bounds});`,
            `nwr["tourism"~"^(viewpoint|alpine_hut|hostel|guest_house)$"](${bounds});`,
            `nwr["shop"="bicycle"](${bounds});`
        ];
    });
    return `[out:json][timeout:100];(${queries.join('')});out center tags;`;
}

function hookContext({
    query = '',
    env = 'http://192.168.1.222:12345',
    allowed = true,
    bindError = null
} = {}) {
    let handler;
    const requests = [];
    const context = vm.createContext({
        console: { error() {} },
        routerAdd(_method, route, callback) {
            assert.equal(route, '/api/mtb/overpass/interpreter');
            handler = callback;
        },
        DynamicModel: class {
            constructor(values) { Object.assign(this, values); }
        },
        $os: { getenv: () => env },
        $http: {
            send(options) {
                requests.push(options);
                return { statusCode: 200, json: { elements: [{ type: 'node', id: 1 }] } };
            }
        },
        require(name) {
            if (name === `${context.__hooks}/overpass-poi-utils.js`) {
                return { overpassPoiQueryIsValid };
            }
            assert.equal(name, `${context.__hooks}/navigation-rate-limit.js`);
            return { isNavigationRequestAllowed: () => allowed };
        },
        __hooks: '/hooks',
        $app: {},
        $security: { randomString: () => '0123456789abcdef0123456789abcdef' },
        e: null
    });
    vm.runInContext(source, context);
    const event = {
        bindBody(model) {
            if (bindError) throw bindError;
            model.data = query;
        },
        realIP: () => '192.0.2.10',
        json(status, body) { return { status, body }; }
    };
    return { handler, event, requests };
}

const validQuery = queryForAreas([{ south: 41.8, west: -9.3, north: 43.85, east: -6.7 }]);

test('Overpass hook forwards only supported regional queries', () => {
    const { handler, event, requests } = hookContext({ query: validQuery });
    const result = handler(event);

    assert.equal(result.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'http://192.168.1.222:12345/api/interpreter');
    assert.equal(requests[0].body, `data=${encodeURIComponent(validQuery)}`);
});

test('Overpass hook rejects invalid queries and upstream errors', () => {
    const invalid = hookContext({ query: 'node(1);out;' });
    assert.equal(invalid.handler(invalid.event).status, 400);
    assert.equal(invalid.requests.length, 0);

    const oversized = queryForAreas([{
        south: 27.6,
        west: -18.2,
        north: 43.85,
        east: 4.35
    }]);
    const oversizedRequest = hookContext({ query: oversized });
    assert.equal(oversizedRequest.handler(oversizedRequest.event).status, 400);
    assert.equal(oversizedRequest.requests.length, 0);

    const largestSupportedRegion = queryForAreas([{
        south: 40,
        west: -7.1,
        north: 43.3,
        east: -1.75
    }]);
    assert.equal(overpassPoiQueryIsValid(largestSupportedRegion), true);

    const upstream = hookContext({ query: validQuery });
    upstream.handler = null;
    const context = vm.createContext({
        console: { error() {} },
        routerAdd(_method, _route, callback) { upstream.handler = callback; },
        DynamicModel: class {
            constructor(values) { Object.assign(this, values); }
        },
        $os: { getenv: () => 'http://192.168.1.222:12345' },
        $app: {},
        $security: { randomString: () => '0123456789abcdef0123456789abcdef' },
        $http: { send: () => ({ statusCode: 503, json: null }) },
        require(name) {
            if (name === '/hooks/overpass-poi-utils.js') return { overpassPoiQueryIsValid };
            return { isNavigationRequestAllowed: () => true };
        },
        __hooks: '/hooks'
    });
    vm.runInContext(source, context);
    const event = {
        bindBody(model) { model.data = validQuery; },
        realIP: () => '192.0.2.10',
        json(status, body) { return { status, body }; }
    };
    assert.equal(upstream.handler(event).status, 502);
});

test('Overpass hook rejects malformed request bodies as client errors', () => {
    const malformed = hookContext({ query: validQuery, bindError: new Error('invalid JSON') });
    const response = malformed.handler(malformed.event);

    assert.equal(response.status, 400);
    assert.equal(malformed.requests.length, 0);
});

test('Overpass validator requires the final query statement terminator', () => {
    const missingTerminator = validQuery.replace(/;(\);out center tags;)$/, '$1');

    assert.equal(overpassPoiQueryIsValid(missingTerminator), false);
});

test('Overpass hook applies the shared request limit', () => {
    const { handler, event, requests } = hookContext({ query: validQuery, allowed: false });
    const result = handler(event);

    assert.equal(result.status, 429);
    assert.equal(requests.length, 0);
});
