'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-planner.js'), 'utf8');

function plannerApi({ samples = [] } = {}) {
    const elements = new Map();
    const elevationRequests = [];
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, { addEventListener() {}, textContent: '', hidden: false });
        return elements.get(id);
    };
    const context = vm.createContext({
        Math,
        Number,
        Date,
        console,
        navigator: { onLine: true },
        cloudApi: async (_path, _method, body) => {
            elevationRequests.push(body.shape);
            return { height: body.shape.map(() => 100) };
        },
        MTBElevationCorrection: {
            resampleRoute: () => samples,
            calculateGain: () => ({ ascentM: 0, descentM: 0 })
        },
        document: { getElementById: getElement },
        $: getElement
    });
    vm.runInContext(source + '\nglobalThis.testApi = { routePlannerBuildCosting, routePlannerOffsetPoint, routePlannerDifficulty, routePlannerCalculateElevation };', context);
    return { api: context.testApi, elevationRequests };
}

test('MTB planning uses Valhalla bicycle costing with mountain-bike preference', () => {
    const { api } = plannerApi();
    const costing = api.routePlannerBuildCosting('mtb');
    assert.equal(costing.costing, 'bicycle');
    assert.equal(costing.costing_options.bicycle.bicycle_type, 'mountain');
    assert.equal(costing.costing_options.bicycle.use_roads, 0.05);
});

test('hiking planning uses pedestrian costing', () => {
    const { api } = plannerApi();
    const costing = api.routePlannerBuildCosting('hiking');
    assert.equal(costing.costing, 'pedestrian');
    assert.equal(costing.costing_options.pedestrian.walking_speed, 5);
});

test('circular route waypoint offset is calculated in the requested direction and distance', () => {
    const { api } = plannerApi();
    const origin = [42.5, -8.5];
    const north = api.routePlannerOffsetPoint(origin, 1000, 0);
    assert.ok(north[0] > origin[0]);
    assert.ok(Math.abs(north[1] - origin[1]) < 0.001);
    const south = api.routePlannerOffsetPoint(origin, 1000, 180);
    assert.ok(south[0] < origin[0]);
});

test('physical difficulty is estimated from distance and ascent, not technical terrain', () => {
    const { api } = plannerApi();
    assert.equal(api.routePlannerDifficulty(5000, 0).label, 'Fácil');
    assert.equal(api.routePlannerDifficulty(10000, 300).label, 'Moderada');
    assert.equal(api.routePlannerDifficulty(20000, 600).label, 'Alta');
    assert.equal(api.routePlannerDifficulty(5000, 500).label, 'Muy alta');
    assert.equal(api.routePlannerDifficulty(0, 100), null);
});

test('route planner balances 1501 elevation samples into valid Valhalla chunks', async () => {
    const samples = Array.from({ length: 1501 }, (_, index) => ({
        lat: 42 + index / 100000,
        lon: -8 - index / 100000
    }));
    const { api, elevationRequests } = plannerApi({ samples });

    const result = await api.routePlannerCalculateElevation([[42, -8], [42.1, -8.1]]);

    assert.deepEqual(elevationRequests.map(chunk => chunk.length), [1499, 2]);
    assert.ok(elevationRequests.every(chunk => chunk.length >= 2 && chunk.length <= 1500));
    assert.deepEqual(JSON.parse(JSON.stringify(elevationRequests.flat())), samples.map(sample => ({
        lat: sample.lat,
        lon: sample.lon
    })));
    assert.deepEqual(result, { ascentM: 0, descentM: 0 });
});
