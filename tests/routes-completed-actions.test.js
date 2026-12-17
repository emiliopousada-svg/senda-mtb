'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function element() {
    const classes = new Set();
    return {
        children: [],
        dataset: {},
        classList: {
            add(...names) { names.forEach(name => classes.add(name)); },
            remove(...names) { names.forEach(name => classes.delete(name)); },
            toggle(name, force) {
                if (force === true) {
                    classes.add(name);
                    return true;
                }
                if (force === false) {
                    classes.delete(name);
                    return false;
                }
                if (classes.has(name)) {
                    classes.delete(name);
                    return false;
                }
                classes.add(name);
                return true;
            },
            contains(name) { return classes.has(name); }
        },
        append(...children) { this.children.push(...children); },
        appendChild(child) { this.children.push(child); return child; },
        listeners: {},
        addEventListener(type, listener) {
            if (!this.listeners[type]) this.listeners[type] = [];
            this.listeners[type].push(listener);
        },
        dispatch(type, event) {
            for (const listener of this.listeners[type] || []) listener(event);
        },
        setAttribute() {},
        textContent: ''
    };
}

function interactiveElement() {
    const listeners = new Map();
    return {
        children: [],
        dataset: {},
        value: '',
        returnValue: '',
        addEventListener(type, listener) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(listener);
        },
        removeEventListener(type, listener) {
            listeners.get(type)?.delete(listener);
        },
        dispatch(type, event = {}) {
            for (const listener of listeners.get(type) || []) listener(event);
        },
        replaceChildren(...children) { this.children = children; },
        setCustomValidity(message) { this.validationMessage = message; },
        reportValidity() { return !this.validationMessage; },
        focus() {},
        showModal() { this.open = true; },
        close(value) {
            this.returnValue = value;
            this.open = false;
            this.dispatch('close');
        }
    };
}

test('disposing route page resources removes maps, observer, object URLs and card DOM', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('function clearRouteCardMaps(container) {');
    const end = source.indexOf('\nfunction routeTimeSummary(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    let observerDisconnects = 0;
    let mapRemovals = 0;
    let domClears = 0;
    const revokedUrls = [];
    const context = vm.createContext({
        routeCardMapObserver: { disconnect() { observerDisconnects++; } },
        routeCardMapContainers: new Set(),
        routeCardMaps: new Map([
            ['first', { remove() { mapRemovals++; } }],
            ['second', { remove() { mapRemovals++; } }]
        ]),
        routeCardImageUrls: ['blob:route-1', 'blob:route-2'],
        URL: { revokeObjectURL(url) { revokedUrls.push(url); } },
        $(id) {
            assert.equal(id, 'saved-routes-list');
            return { replaceChildren() { domClears++; } };
        }
    });
    vm.runInContext(source.slice(start, end), context);

    context.routesDisposePageResources();
    context.routesDisposePageResources();

    assert.equal(observerDisconnects, 1);
    assert.equal(mapRemovals, 2);
    assert.deepEqual(revokedUrls, ['blob:route-1', 'blob:route-2']);
    assert.equal(domClears, 2);
    assert.equal(vm.runInContext('routeCardMapObserver', context), null);
    assert.equal(vm.runInContext('routeCardMaps.size + routeCardImageUrls.length', context), 0);
});

test('route preview sampling preserves segment endpoints within its geometry budget', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('function routeCardSampleSegments(');
    const end = source.indexOf('\nfunction createRouteCardMap(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const context = vm.createContext({
        ROUTE_PREVIEW_POINT_BUDGET: 500,
        ROUTE_PREVIEW_SEGMENT_BUDGET: 64
    });
    vm.runInContext(source.slice(start, end), context);

    const dense = Array.from({ length: 2000 }, (_, index) => [index, -index]);
    const sampledDense = context.routeCardSampleSegments([dense]);
    const manySegments = Array.from({ length: 300 }, (_, index) => [[index, 0], [index, 1]]);
    const sampledSegments = context.routeCardSampleSegments(manySegments);
    const denseTrack = Array.from({ length: 2000 }, (_, index) =>
        [40 + index / 10000, -3 - index / 10000, null, index, null, null]);
    const sampledTrack = context.routeCardSampleTrackPoints(denseTrack);
    const manyTrackSegments = Array.from({ length: 300 }, (_, index) => [
        [40 + index / 10000, -3, null, index * 2, null, index ? 1 : null],
        [40 + index / 10000, -2.999, null, index * 2 + 1, null, null]
    ]).flat();
    const sampledTrackSegments = context.routeCardSampleTrackPoints(manyTrackSegments);

    assert.equal(sampledDense[0][0][0], 0);
    assert.equal(sampledDense[0][sampledDense[0].length - 1][0], 1999);
    assert.ok(sampledDense.flat().length <= 500);
    assert.ok(sampledSegments.length <= 250);
    assert.ok(sampledSegments.flat().length <= 500);
    assert.equal(sampledTrack[0][0][0], 40);
    assert.equal(sampledTrack[0].at(-1)[0], 40.1999);
    assert.ok(sampledTrack.flat().length <= 500);
    assert.ok(sampledTrackSegments.length <= 65);
    assert.ok(sampledTrackSegments.flat().length <= 500);
    assert.equal(sampledTrackSegments[0][0][0], 40);
    assert.equal(sampledTrackSegments.at(-1).at(-1)[0], 40.0299);
});

test('route lists render bounded batches while keeping every route reachable', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('function appendRouteCardBatch(');
    const end = source.indexOf('\nfunction createRouteCard(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const container = {
        children: [],
        appendChild(element) { this.children.push(element); }
    };
    const context = vm.createContext({
        ROUTE_RENDER_BATCH_SIZE: 20,
        routeRenderState: null,
        document: {
            createElement() {
                return {
                    listeners: {},
                    addEventListener(type, callback) { this.listeners[type] = callback; },
                    remove() {
                        container.children = container.children.filter(child => child !== this);
                    }
                };
            }
        },
        createRouteCard: (route, options) => ({ route, trashed: options.trashed })
    });
    vm.runInContext(source.slice(start, end), context);
    context.routeRenderState = {
        container,
        routes: Array.from({ length: 45 }, (_, id) => ({ id })),
        trashed: false,
        nextIndex: 0,
        moreButton: null
    };

    context.appendRouteCardBatch();
    assert.equal(container.children.filter(child => child.route).length, 20);
    assert.match(container.children.at(-1).textContent, /25 restantes/);
    container.children.at(-1).listeners.click();
    assert.equal(container.children.filter(child => child.route).length, 40);
    container.children.at(-1).listeners.click();
    assert.equal(container.children.filter(child => child.route).length, 45);
    assert.equal(container.children.some(child => child.textContent && child.textContent.startsWith('Cargar más')), false);
});

test('route preview maps are destroyed offscreen and recreated when visible again', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('function observeRouteCardMap(');
    const end = source.indexOf('\nfunction clearRouteCardMaps(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    let observer;
    let mapRemovals = 0;
    class TestIntersectionObserver {
        constructor(callback) { this.callback = callback; observer = this; }
        observe() {}
    }
    const context = vm.createContext({
        IntersectionObserver: TestIntersectionObserver,
        routeCardMapObserver: null,
        routeCardMaps: new Map(),
        routeCardMapContainers: new Set(),
        showRouteCardMap(container) {
            context.routeCardMaps.set(container, { remove() { mapRemovals++; } });
        }
    });
    vm.runInContext(source.slice(start, end), context);
    const container = { isConnected: true };
    context.observeRouteCardMap(container, { id: 1 });
    observer.callback([{ target: container, isIntersecting: true }]);
    assert.equal(context.routeCardMaps.size, 1);
    observer.callback([{ target: container, isIntersecting: false }]);
    assert.equal(context.routeCardMaps.size, 0);
    assert.equal(mapRemovals, 1);
    observer.callback([{ target: container, isIntersecting: true }]);
    assert.equal(context.routeCardMaps.size, 1);
});

test('completed route cards center follow and editing actions and open details from the card', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('function createRouteCard(');
    const end = source.indexOf("\n$('routes-show-all')", start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const openedRoutes = [];
    const context = vm.createContext({
        document: { createElement: element },
        routesTab: 'done',
        routesShowAll: false,
        ROUTE_TRASH_RETENTION_MS: 30 * 24 * 60 * 60 * 1000,
        ACTIVITY_TYPES: { mtb: { icon: '🚵', label: 'MTB' } },
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        createRouteCardMap: () => null,
        observeRouteCardMap() {},
        routeCoverPhoto: () => null,
        routePerformedAt: () => null,
        fmtDate: () => '',
        routeDistanceKm: () => 1,
        routeHasElevationData: () => false,
        routeMovingTime: () => 0,
        routeMovingTimeLabel: (_route, label) => label,
        routeAverageSpeed: () => NaN,
        routeCanPublishCommunity: () => false,
        routeCanBeFollowed: route => Array.isArray(route.points) && route.points.length >= 2,
        statsAnalyzeRoute: () => null,
        openSavedRouteDetail: (route, options) => openedRoutes.push({ route, options })
    });
    vm.runInContext(source.slice(start, end), context);

    const route = {
        id: 8,
        name: 'Forest loop',
        kind: 'recorded',
        points: [[42, -8], [42.01, -8.01]]
    };
    const card = context.createRouteCard(route);
    const actions = card.children[card.children.length - 1];

    assert.deepEqual(actions.children.map(button => button.dataset.act), [
        'follow', 'group-ranking', 'edit-route', 'gpx', 'tcx', 'del'
    ]);
    assert.equal(actions.children[0].textContent, 'Seguir');
    assert.equal(card.children[1].children.some(child => child.className === 'route-view-button'), false);
    assert.ok(card.className.includes('route-card-designed'));
    assert.ok(card.children[0].children.some(child => child.className === 'route-card-overlay'));

    card.dispatch('click', { target: { closest: () => null } });
    assert.equal(openedRoutes.length, 1);
    assert.equal(openedRoutes[0].route, route);
    card.dispatch('click', {
        target: { closest: selector => selector === '.route-actions' ? actions : null }
    });
    assert.equal(openedRoutes.length, 1);

    context.routesTab = 'pending';
    const savedCard = context.createRouteCard({ ...route, id: 10 });
    assert.ok(savedCard.className.includes('route-card-designed'));
    assert.deepEqual(savedCard.children[savedCard.children.length - 1].children.map(button => button.dataset.act), [
        'follow', 'share', 'group-ranking', 'edit-route', 'gpx', 'tcx', 'del'
    ]);
    const savedMetrics = savedCard.children[1].children.find(child => child.className === 'route-card-metrics');
    assert.equal(savedMetrics.children.length, 3);
    assert.equal(savedMetrics.classList.contains('route-card-metrics-three'), true);
    assert.deepEqual(savedMetrics.children.map(metric => metric.children[2].textContent), [
        'Distancia (km)', 'Tiempo', 'Desnivel (m)'
    ]);
    const savedOverlay = savedCard.children[0].children.find(child => child.className === 'route-card-overlay');
    assert.equal(savedOverlay.children[0].children.find(child => child.className.includes('is-saved'))
        .textContent, 'Guardada');

    context.routesTab = 'trash';
    const trashedCard = context.createRouteCard({ ...route, id: 11 }, { trashed: true });
    assert.ok(trashedCard.className.includes('route-card-designed'));
    assert.deepEqual(trashedCard.children[trashedCard.children.length - 1].children.map(button => button.dataset.act), [
        'trash-export', 'trash-restore', 'trash-delete'
    ]);
    const trashedMetrics = trashedCard.children[1].children.find(child => child.className === 'route-card-metrics');
    assert.equal(trashedMetrics.children.length, 4);
    assert.equal(trashedMetrics.children[3].children[2].textContent, 'km/h máx.');
    const trashedOverlay = trashedCard.children[0].children.find(child => child.className === 'route-card-overlay');
    assert.equal(trashedOverlay.children[0].children.find(child => child.className.includes('is-trash'))
        .textContent, 'En papelera');
    const trashedTitle = trashedOverlay.children[2].children[1];
    assert.equal(trashedCard.tabIndex, 0);
    trashedCard.dispatch('click', { target: trashedTitle });
    assert.equal(openedRoutes.length, 2);
    assert.equal(openedRoutes[1].route.id, 11);
    assert.equal(openedRoutes[1].options.viewOnly, true);
    assert.equal(openedRoutes[1].options.backLabel, 'Volver a la papelera');
    trashedCard.dispatch('keydown', {
        target: trashedCard,
        key: 'Enter',
        preventDefault() {}
    });
    assert.equal(openedRoutes.length, 3);
});

test('route editor saves the name, activity type, and description together', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('const routeMetadataSaveQueues = new WeakMap();');
    const end = source.indexOf('\nasync function shareSavedRoute(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const elements = new Map([
        ['route-edit-dialog', interactiveElement()],
        ['route-edit-form', interactiveElement()],
        ['route-edit-name', interactiveElement()],
        ['route-edit-activity-type', interactiveElement()],
        ['route-edit-description', interactiveElement()],
        ['route-edit-close', interactiveElement()],
        ['route-edit-cancel', interactiveElement()]
    ]);
    const saved = [];
    let statsRefreshes = 0;
    let invalidations = 0;
    const context = vm.createContext({
        $: id => elements.get(id),
        document: { createElement: element },
        ACTIVITY_TYPES: {
            mtb: { icon: '🚵', label: 'MTB' },
            road: { icon: '🚴', label: 'Carretera' }
        },
        routeNameWithoutActivity: route => route.name.replace(/^🚵 MTB · |^🚴 Carretera · /, ''),
        activityTypeForRoute: route => route.activityType,
        routeActivityPrefix: type => type === 'road' ? '🚴 Carretera · ' : '🚵 MTB · ',
        DB: { async put(route) { saved.push({ ...route }); } },
        statsInvalidateRouteAnalysis() { invalidations++; },
        renderSavedRoutes() {},
        refreshStats() { statsRefreshes++; },
        syncRoutes() {},
        console: { warn() {} },
        toast() {}
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.testEditSavedRoute = editSavedRoute;`, context);

    const route = {
        id: 8,
        name: '🚵 MTB · Bosque',
        activityType: 'mtb',
        description: 'Old description',
        remoteId: 'remote-8',
        dirty: false
    };
    const edit = context.testEditSavedRoute(route);
    const nameInput = elements.get('route-edit-name');
    const activitySelect = elements.get('route-edit-activity-type');
    const descriptionInput = elements.get('route-edit-description');
    assert.equal(descriptionInput.value, 'Old description');
    assert.deepEqual(activitySelect.children.map(option => option.value), ['mtb', 'road']);
    nameInput.value = '   ';
    elements.get('route-edit-form').dispatch('submit', { preventDefault() {} });
    assert.match(nameInput.validationMessage, /obligatorio/);
    nameInput.value = 'Costa';
    nameInput.dispatch('input');
    assert.equal(nameInput.validationMessage, '');
    activitySelect.value = 'road';
    descriptionInput.value = '  New description  ';
    elements.get('route-edit-form').dispatch('submit', { preventDefault() {} });
    await edit;

    assert.equal(route.name, '🚴 Carretera · Costa');
    assert.equal(route.activityType, 'road');
    assert.equal(route.description, 'New description');
    assert.equal(route.dirty, true);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, route.name);
    assert.equal(saved[0].activityType, route.activityType);
    assert.equal(saved[0].description, route.description);
    assert.equal(invalidations, 1);
    assert.equal(statsRefreshes, 1);

    const clearDescription = context.testEditSavedRoute(route);
    descriptionInput.value = '   ';
    elements.get('route-edit-form').dispatch('submit', { preventDefault() {} });
    await clearDescription;
    assert.equal(route.description, '');
});

test('route editor leaves existing metadata unchanged when saving fails', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('const routeMetadataSaveQueues = new WeakMap();');
    const end = source.indexOf('\nasync function shareSavedRoute(', start);
    const elements = new Map([
        ['route-edit-dialog', interactiveElement()],
        ['route-edit-form', interactiveElement()],
        ['route-edit-name', interactiveElement()],
        ['route-edit-activity-type', interactiveElement()],
        ['route-edit-description', interactiveElement()],
        ['route-edit-close', interactiveElement()],
        ['route-edit-cancel', interactiveElement()]
    ]);
    const context = vm.createContext({
        $: id => elements.get(id),
        document: { createElement: element },
        ACTIVITY_TYPES: { mtb: { icon: '🚵', label: 'MTB' }, road: { icon: '🚴', label: 'Carretera' } },
        routeNameWithoutActivity: route => route.name.replace(/^🚵 MTB · |^🚴 Carretera · /, ''),
        activityTypeForRoute: route => route.activityType,
        routeActivityPrefix: type => type === 'road' ? '🚴 Carretera · ' : '🚵 MTB · ',
        DB: { async put() { throw new Error('storage error'); } },
        statsInvalidateRouteAnalysis() { throw new Error('must not invalidate before persistence succeeds'); },
        renderSavedRoutes() {},
        syncRoutes() {},
        console: { warn() {} },
        toast() {}
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.testEditSavedRoute = editSavedRoute;`, context);

    const route = {
        id: 9,
        name: '🚵 MTB · Bosque',
        activityType: 'mtb',
        description: 'Existing description',
        dirty: false
    };
    const edit = context.testEditSavedRoute(route);
    elements.get('route-edit-name').value = 'Costa';
    elements.get('route-edit-activity-type').value = 'road';
    elements.get('route-edit-description').value = 'Changed description';
    elements.get('route-edit-form').dispatch('submit', { preventDefault() {} });
    await edit;

    assert.equal(route.name, '🚵 MTB · Bosque');
    assert.equal(route.activityType, 'mtb');
    assert.equal(route.description, 'Existing description');
    assert.equal(route.dirty, false);
});

test('a failed earlier metadata save cannot roll back a later successful edit', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('const routeMetadataSaveQueues = new WeakMap();');
    const end = source.indexOf('\nasync function shareSavedRoute(', start);
    const pendingPuts = [];
    const context = vm.createContext({
        DB: {
            put(route) {
                return new Promise((resolve, reject) => {
                    pendingPuts.push({ snapshot: { ...route }, resolve, reject });
                });
            }
        },
        console: { warn() {} },
        toast() {},
        statsInvalidateRouteAnalysis() {},
        renderSavedRoutes() {},
        refreshStats() {},
        syncRoutes() {}
    });
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.testSaveRouteMetadata = routeSaveEditedMetadata;`,
        context
    );

    const route = {
        id: 10,
        name: 'Original',
        activityType: 'mtb',
        remoteId: 'remote-10',
        dirty: false
    };
    const earlierSave = context.testSaveRouteMetadata(route, {
        name: 'Earlier',
        activityType: 'road'
    });
    const laterSave = context.testSaveRouteMetadata(route, {
        name: 'Later',
        activityType: 'hiking'
    });

    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pendingPuts.length, 1);
    assert.equal(pendingPuts[0].snapshot.name, 'Earlier');
    pendingPuts[0].reject(new Error('stale save failed'));
    assert.equal(await earlierSave, false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pendingPuts.length, 2);
    assert.equal(pendingPuts[1].snapshot.name, 'Later');
    pendingPuts[1].resolve();
    assert.equal(await laterSave, true);

    assert.equal(route.name, 'Later');
    assert.equal(route.activityType, 'hiking');
    assert.equal(route.dirty, true);
});

test('overlapping failed metadata saves restore the last confirmed state', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('const routeMetadataSaveQueues = new WeakMap();');
    const end = source.indexOf('\nasync function shareSavedRoute(', start);
    const pendingPuts = [];
    const context = vm.createContext({
        DB: {
            put(route) {
                return new Promise((resolve, reject) => {
                    pendingPuts.push({ snapshot: { ...route }, resolve, reject });
                });
            }
        },
        console: { warn() {} },
        toast() {},
        statsInvalidateRouteAnalysis() {},
        renderSavedRoutes() {},
        refreshStats() {},
        syncRoutes() {}
    });
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.testSaveRouteMetadata = routeSaveEditedMetadata;`,
        context
    );

    const route = {
        id: 11,
        name: 'Original',
        activityType: 'mtb',
        remoteId: 'remote-11',
        dirty: false
    };
    const earlierSave = context.testSaveRouteMetadata(route, {
        name: 'Earlier',
        activityType: 'road'
    });
    const laterSave = context.testSaveRouteMetadata(route, {
        name: 'Later',
        activityType: 'hiking'
    });

    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pendingPuts.length, 1);
    pendingPuts[0].reject(new Error('first save failed'));
    assert.equal(await earlierSave, false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pendingPuts.length, 2);
    pendingPuts[1].reject(new Error('second save failed'));
    assert.equal(await laterSave, false);

    assert.equal(route.name, 'Original');
    assert.equal(route.activityType, 'mtb');
    assert.equal(route.dirty, false);
});

test('saved route details retain altitude samples for the elevation profile', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('\nroutesFillActivityFilter(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    let detail;
    const context = vm.createContext({
        routesTab: 'done',
        routesDisposePageResources() {},
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: {
            rawSegments(points, includeElevation) {
                return includeElevation ? [points] : [points.map(point => point.slice(0, 2))];
            }
        },
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        ACTIVITY_TYPES: { mtb: { label: 'MTB' } },
        routeCreatorName: () => 'Rider',
        routeDistanceKm: () => 1,
        routePerformedAt: () => null,
        routeHasElevationData: () => true,
        routeElevationCorrection: () => null,
        routeMovingTimeLabel: (_route, label) => label,
        routeMovingTime: () => 0,
        routeAverageSpeed: () => NaN,
        fmtDur: () => '',
        fmtDate: () => '',
        openCommunityDetail(...args) { detail = args; }
    });
    vm.runInContext(source.slice(start, end), context);

    const opened = await context.openSavedRouteDetail({
        id: 1,
        name: 'Ridge',
        kind: 'recorded',
        points: [[40, -3, 125, 1000]],
        elevationGain: 125
    });

    assert.equal(opened, true);
    assert.equal(detail[1][0][0][2], 125);
    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Potencia media estimada' && value === 'No disponible'));
});

test('saved route detail displays corrected positive and negative MDT05 elevation', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('\nroutesFillActivityFilter(', start);
    let detail;
    const context = vm.createContext({
        routesTab: 'done',
        routesDisposePageResources() {},
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: { rawSegments: points => points.length ? [points] : [] },
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        ACTIVITY_TYPES: { mtb: { label: 'MTB' } },
        routeCreatorName: () => 'Rider',
        routeDistanceKm: () => 1,
        routePerformedAt: () => null,
        routeHasElevationData: () => true,
        routeElevationCorrection: route => route.elevationCorrection,
        routeMovingTimeLabel: (_route, label) => label,
        routeMovingTime: () => 0,
        routeAverageSpeed: () => NaN,
        fmtDur: () => '',
        fmtDate: () => '',
        openCommunityDetail(...args) { detail = args; }
    });
    vm.runInContext(source.slice(start, end), context);

    await context.openSavedRouteDetail({
        id: 2,
        name: 'Ridge',
        kind: 'recorded',
        points: [[40, -3, 125, 1000]],
        elevationGain: 125,
        elevationCorrection: { ascentM: 143, descentM: 118 }
    });

    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Desnivel positivo (MDT05)' && value === '+143 m'));
    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Desnivel negativo (MDT05)' && value === '-118 m'));
});

test('saved route details report when unusable geometry prevents opening', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('\nroutesFillActivityFilter(', start);
    const messages = [];
    const context = vm.createContext({
        routesTab: 'done',
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: { rawSegments: () => [] },
        toast: message => messages.push(message)
    });
    vm.runInContext(source.slice(start, end), context);

    const opened = await context.openSavedRouteDetail({
        id: 7,
        name: 'Missing track',
        kind: 'recorded',
        points: []
    });

    assert.equal(opened, false);
    assert.deepEqual(messages, ['Esta ruta no contiene un trazado que se pueda mostrar.']);
});

test('imported route detail calculates distance from position with shared geometry', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('\nroutesFillActivityFilter(', start);
    let detail;
    const context = vm.createContext({
        routesTab: 'done',
        routesDisposePageResources() {},
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: {
            rawSegments: points => [points],
            distanceToRoute: () => 2500
        },
        lastLat: 40,
        lastLon: -3,
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        ACTIVITY_TYPES: { mtb: { label: 'MTB' } },
        routeCreatorName: () => 'Rider',
        routeDistanceKm: () => 10,
        routePerformedAt: () => null,
        routeHasElevationData: () => false,
        routeElevationCorrection: () => null,
        routeMovingTimeLabel: (_route, label) => label,
        routeMovingTime: () => 0,
        routeAverageSpeed: () => NaN,
        fmtDur: () => '',
        fmtDate: () => '',
        openCommunityDetail(...args) { detail = args; }
    });
    vm.runInContext(source.slice(start, end), context);

    await context.openSavedRouteDetail({
        id: 4,
        name: 'Imported route',
        kind: 'imported',
        points: [[40, -3], [40.01, -3.01]]
    });

    assert.equal(
        detail[2].values.find(([label]) => label === 'Distancia desde tu posición')[1],
        '2.5 km'
    );
});

test('last ride map renders tracks with shared community geometry', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'map.js'), 'utf8');
    const start = source.indexOf('function openLastRideOnMap(route) {');
    const end = source.indexOf('\nfunction updateMapZoomButtons(', start);
    const renderedLines = [];
    const messages = [];
    const pages = [];
    const context = vm.createContext({
        CommunityRouteGeometry: { rawSegments: points => points.length ? [points] : [] },
        lastRidePreviewLayer: { setLatLngs(lines) { renderedLines.push(lines); } },
        map: {},
        following: true,
        updateCenterBtn() {},
        mapFollowClearResumeTimer() {},
        goToPage(page) { pages.push(page); },
        toast(message) { messages.push(message); },
        setTimeout() {}
    });
    vm.runInContext(source.slice(start, end), context);

    context.openLastRideOnMap({ points: [[40, -3], [40.01, -3.01]] });

    assert.equal(renderedLines.length, 1);
    assert.equal(messages.length, 0);
    assert.deepEqual(pages, [0]);
});

test('route card map initializes when shared community geometry is available', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('function showRouteCardMap(container, route) {');
    const end = source.indexOf('\nfunction observeRouteCardMap(', start);
    let mapCreations = 0;
    let offlineLayerAdds = 0;
    let onlineLayerAdds = 0;
    let styleReads = 0;
    const offlineLayer = { addTo() { offlineLayerAdds++; return this; } };
    const routeLayer = {
        addTo() { return this; },
        getBounds() { return {}; }
    };
    const onlineLayer = { addTo() { onlineLayerAdds++; return this; } };
    const previewMap = {
        fitBounds() {},
        invalidateSize() {},
        remove() {}
    };
    const container = { removeAttribute() {} };
    const context = vm.createContext({
        L: {
            map() { mapCreations++; return previewMap; },
            polyline: () => routeLayer,
            circleMarker: () => routeLayer
        },
        routeCardSampleTrackPoints: points => [points],
        selectedMapStyle: () => { styleReads++; return 'osm'; },
        navigator: { onLine: true },
        createMapStyleLayer: () => onlineLayer,
        createOfflineTileLayer: () => offlineLayer,
        routeCardMaps: new Map(),
        console: { warn() {} }
    });
    vm.runInContext(source.slice(start, end), context);

    context.showRouteCardMap(container, { name: 'Forest', points: [[40, -3], [40.01, -3.01]] });

    assert.equal(mapCreations, 1);
    assert.equal(offlineLayerAdds, 1);
    assert.equal(onlineLayerAdds, 0);
    assert.equal(styleReads, 0);
    assert.equal(context.routeCardMaps.has(container), true);
});

test('community map cleanup preserves saved route maps in the shared observer', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('function clearRouteCardMaps(container) {');
    const end = source.indexOf('\nfunction routesDisposePageResources(', start);
    const savedCard = {};
    const communityCard = {};
    const removed = [];
    const unobserved = [];
    let disconnected = 0;
    const savedMap = { remove() { removed.push('saved'); } };
    const communityMap = { remove() { removed.push('community'); } };
    const observer = {
        unobserve(container) { unobserved.push(container); },
        disconnect() { disconnected++; }
    };
    const context = vm.createContext({
        routeCardMapObserver: observer,
        routeCardMaps: new Map([[savedCard, savedMap], [communityCard, communityMap]]),
        routeCardMapContainers: new Set([savedCard, communityCard])
    });
    vm.runInContext(source.slice(start, end), context);

    context.clearRouteCardMaps({ contains: container => container === communityCard });

    assert.deepEqual(removed, ['community']);
    assert.deepEqual(unobserved, [communityCard]);
    assert.equal(disconnected, 0);
    assert.equal(context.routeCardMaps.has(savedCard), true);
    assert.equal(context.routeCardMapContainers.has(savedCard), true);
    assert.equal(context.routeCardMaps.has(communityCard), false);

    context.clearRouteCardMaps();

    assert.deepEqual(removed, ['community', 'saved']);
    assert.equal(disconnected, 1);
    assert.equal(context.routeCardMapContainers.size, 0);
});

test('completed route details include measured heart-rate zone times', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('\nroutesFillActivityFilter(', start);
    let detail;
    const context = vm.createContext({
        routesTab: 'done',
        routesDisposePageResources() {},
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: { rawSegments: points => points.length ? [points] : [] },
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        ACTIVITY_TYPES: { mtb: { label: 'MTB' } },
        routeCreatorName: () => 'Rider',
        routeDistanceKm: () => 10,
        routePerformedAt: () => null,
        routeHasElevationData: () => true,
        routeElevationCorrection: () => null,
        routeMovingTimeLabel: (_route, label) => label,
        routeMovingTime: () => 3600,
        routeAverageSpeed: () => 10,
        statsAnalyzeRoute: () => ({
            maxSpeed: 30,
            averageHr: 150,
            estimatedAveragePower: 175.6,
            estimatedPowerConfidence: 'high',
            zoneSeconds: [300, 900],
            zoneMeasuredSeconds: 1200
        }),
        statsHeartRateMax: 190,
        STATS_HR_ZONES: [
            { label: 'Z1', min: 0.5, max: 0.6 },
            { label: 'Z2', min: 0.6, max: 0.7 }
        ],
        fmtDur: () => '1h 0m',
        fmtDate: () => '',
        openCommunityDetail(...args) { detail = args; }
    });
    vm.runInContext(source.slice(start, end), context);

    await context.openSavedRouteDetail({
        id: 2,
        name: 'Forest loop',
        kind: 'recorded',
        points: [[40, -3, 125, 1000, 130]],
        sensorSamples: [{ elapsedSec: 5, speedKmh: 42 }],
        elevationGain: 125
    });

    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Velocidad media' && value === '10.0 km/h'));
    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Potencia media estimada' && value === '≈176 W'));
    assert.deepEqual(JSON.parse(JSON.stringify(detail[2].heartRateZones)), {
        zones: [
            { label: 'Z1', min: 0.5, max: 0.6, seconds: 300 },
            { label: 'Z2', min: 0.6, max: 0.7, seconds: 900 }
        ],
        measuredSeconds: 1200,
        heartRateMax: 190
    });

    assert.equal(await context.openSavedRouteDetail({
        id: 4,
        name: 'Legacy indoor training',
        kind: 'recorded',
        indoor: true,
        points: [],
        sensorSamples: [{ elapsedSec: 5, heartRateBpm: 140 }],
        elevationGain: 0
    }), true);
    assert.deepEqual(JSON.parse(JSON.stringify(detail[1])), []);
    assert.equal(detail[0].sensorSamples.length, 1);
});

test('completed route details prefer measured power over an unavailable estimate', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('\nroutesFillActivityFilter(', start);
    let detail;
    const context = vm.createContext({
        routesTab: 'done',
        routesDisposePageResources() {},
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: { rawSegments: points => points.length ? [points] : [] },
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        ACTIVITY_TYPES: { mtb: { label: 'MTB' } },
        routeCreatorName: () => 'Rider',
        routeDistanceKm: () => 0,
        routePerformedAt: () => null,
        routeHasElevationData: () => false,
        routeElevationCorrection: () => null,
        routeMovingTimeLabel: (_route, label) => label,
        routeMovingTime: () => 0,
        routeAverageSpeed: () => NaN,
        statsAnalyzeRoute: () => ({
            estimatedAveragePower: null,
            estimatedPowerConfidence: 'unavailable'
        }),
        fmtDur: () => '',
        fmtDate: () => '',
        openCommunityDetail(...args) { detail = args; }
    });
    vm.runInContext(source.slice(start, end), context);

    await context.openSavedRouteDetail({
        id: 5,
        name: 'Historic activity',
        kind: 'recorded',
        indoor: true,
        points: [],
        sensorSamples: [
            { elapsedSec: 5, powerWatts: 200 },
            { elapsedSec: 10, powerWatts: 220 }
        ]
    });

    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Potencia media' && value === '210 W'));
    assert.equal(detail[2].values.some(([label]) => label === 'Potencia media estimada'), false);
});

test('completed route details hide watts when estimated-power data is unreliable', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('\nroutesFillActivityFilter(', start);
    let detail;
    const context = vm.createContext({
        routesTab: 'done',
        routesDisposePageResources() {},
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: { rawSegments: points => [points] },
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        ACTIVITY_TYPES: { mtb: { label: 'MTB' } },
        routeCreatorName: () => 'Rider',
        routeDistanceKm: () => 10,
        routePerformedAt: () => null,
        routeHasElevationData: () => true,
        routeElevationCorrection: () => null,
        routeMovingTimeLabel: (_route, label) => label,
        routeMovingTime: () => 3600,
        routeAverageSpeed: () => 10,
        statsAnalyzeRoute: () => ({
            maxSpeed: 30,
            estimatedAveragePower: null,
            estimatedPowerConfidence: 'low'
        }),
        fmtDur: () => '',
        fmtDate: () => '',
        openCommunityDetail(...args) { detail = args; }
    });
    vm.runInContext(source.slice(start, end), context);

    await context.openSavedRouteDetail({
        id: 3,
        name: 'Incomplete track',
        kind: 'recorded',
        points: [[40, -3, 125, 1000]],
        elevationGain: 125
    });

    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Potencia media estimada' && value === 'No fiable (datos insuficientes)'));
});

test('saved route details use calculated ascent when the stored value is missing', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');
    const start = source.indexOf('async function openSavedRouteDetail(route, options = {}) {');
    const end = source.indexOf('routesFillActivityFilter(', start);
    let detail;
    const context = vm.createContext({
        routesTab: 'done',
        routesDisposePageResources() {},
        DB: { async loadRoutePhotos() {} },
        CommunityRouteGeometry: { rawSegments: points => [points] },
        activityTypeForRoute: () => 'mtb',
        routeActivityLabel: () => 'MTB',
        ACTIVITY_TYPES: { mtb: { label: 'MTB' } },
        routeCreatorName: () => 'Rider',
        routeDistanceKm: () => 1,
        routePerformedAt: () => null,
        routeHasElevationData: () => true,
        routeAscentMeters: () => 123,
        routeElevationCorrection: () => null,
        routeMovingTimeLabel: (_route, label) => label,
        routeMovingTime: () => 0,
        routeAverageSpeed: () => NaN,
        fmtDur: () => '',
        fmtDate: () => '',
        openCommunityDetail(...args) { detail = args; }
    });
    vm.runInContext(source.slice(start, end), context);

    await context.openSavedRouteDetail({
        id: 12,
        name: 'Legacy route',
        kind: 'recorded',
        points: [[40, -3, 100, 1000], [40.01, -3.01, 123, 2000]]
    });

    assert.ok(detail[2].values.some(([label, value]) =>
        label === 'Desnivel' && value === '+123 m'));
});
