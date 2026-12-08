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
    assert.equal(api.marker.popup, 'Destino de la ruta');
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
