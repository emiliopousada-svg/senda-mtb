'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const routesSource = fs.readFileSync(path.join(root, 'app', 'routes.js'), 'utf8');

function routeClassificationContext(savedRoutes) {
    const counts = new Map([
        ['routes-count-done', { textContent: '' }],
        ['routes-count-virtual', { textContent: '' }],
        ['routes-count-pending', { textContent: '' }],
        ['routes-count-trash', { textContent: '' }]
    ]);
    const context = vm.createContext({
        savedRoutes,
        trashedRoutes: [{ id: 'trashed-route' }],
        $: id => counts.get(id)
    });
    const start = routesSource.indexOf('function updateRouteSummaryCounts() {');
    const end = routesSource.indexOf('\nfunction routesUpdateImportAccess(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(
        `${routesSource.slice(start, end)}
        globalThis.routeBelongsInRoutesTab = routeBelongsInRoutesTab;
        globalThis.updateRouteSummaryCounts = updateRouteSummaryCounts;`,
        context
    );
    return { context, counts };
}

test('virtual recorded rides have their own route-tab bucket and summary count', () => {
    const routes = [
        { id: 'outdoor', kind: 'recorded', indoor: false },
        { id: 'virtual', kind: 'recorded', indoor: true },
        { id: 'legacy', startedAt: '2026-01-01' },
        { id: 'imported', kind: 'imported', indoor: true }
    ];
    const { context, counts } = routeClassificationContext(routes);

    assert.equal(context.routeBelongsInRoutesTab(routes[0], 'done'), true);
    assert.equal(context.routeBelongsInRoutesTab(routes[0], 'virtual'), false);
    assert.equal(context.routeBelongsInRoutesTab(routes[1], 'done'), false);
    assert.equal(context.routeBelongsInRoutesTab(routes[1], 'virtual'), true);
    assert.equal(context.routeBelongsInRoutesTab(routes[2], 'done'), true);
    assert.equal(context.routeBelongsInRoutesTab(routes[3], 'virtual'), false);

    context.updateRouteSummaryCounts();
    assert.equal(counts.get('routes-count-done').textContent, '2');
    assert.equal(counts.get('routes-count-virtual').textContent, '1');
    assert.equal(counts.get('routes-count-pending').textContent, '1');
    assert.equal(counts.get('routes-count-trash').textContent, '1');
});

test('virtual tab sits between saved routes and trash', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const tabIds = [...html.matchAll(/<button\b[^>]*data-routes-tab="([^"]+)"/g)]
        .map(match => match[1]);

    assert.deepEqual(tabIds, ['done', 'community', 'pending', 'virtual', 'trash']);
    assert.match(html, /id="routes-tab-virtual"[^>]*title="Entrenos virtuales grabados"[\s\S]*?Entreno virtual[\s\S]*?id="routes-count-virtual"/);
    assert.match(fs.readFileSync(path.join(root, 'app', 'styles.css'), 'utf8'),
        /#page-routes \.seg-tabs\.big-tabs\s*\{[^}]*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
});

test('virtual tab ignores the hidden activity filter', () => {
    const start = routesSource.indexOf('function renderSavedRoutes() {');
    const end = routesSource.indexOf('\nfunction appendRouteCardBatch()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const renderedRoutes = [];
    const list = { hidden: false, children: [], appendChild(node) { this.children.push(node); } };
    const elements = new Map([
        ['saved-routes-list', list],
        ['route-list-controls', { hidden: false }],
        ['route-activity-filter-field', { hidden: false }],
        ['routes-show-all', { hidden: false, innerHTML: '' }],
        ['route-activity-filter', { value: 'running' }],
        ['route-sort-filter', { value: 'recent' }]
    ]);
    const context = vm.createContext({
        routesTab: 'virtual',
        routesShowAll: true,
        unassignedRouteCount: 0,
        savedRoutes: [
            { id: 'alice-mtb', indoor: true, activityType: 'mtb', user: 'Alice' },
            { id: 'bob-running', indoor: true, activityType: 'running', user: 'Bob' }
        ],
        trashedRoutes: [],
        routeRenderState: null,
        ROUTE_RENDER_BATCH_SIZE: 30,
        routesDisposePageResources() {},
        routeBelongsInRoutesTab: route => route.indoor === true,
        updateRouteSummaryCounts() {},
        activityTypeForRoute: route => route.activityType,
        sortRoutesForList: routes => routes,
        appendRouteCardBatch() { renderedRoutes.push(...context.routeRenderState.routes); },
        $: id => elements.get(id),
        document: { createElement: () => ({}) }
    });
    vm.runInContext(routesSource.slice(start, end), context);
    context.renderSavedRoutes();

    assert.deepEqual(renderedRoutes.map(route => route.id), ['alice-mtb', 'bob-running']);
    assert.equal(elements.get('route-activity-filter-field').hidden, true);
});

test('completed and saved routes show five initially and all when expanded', () => {
    const start = routesSource.indexOf('function renderSavedRoutes() {');
    const end = routesSource.indexOf('\nfunction appendRouteCardBatch()', start);
    const list = { hidden: false, appendChild() {} };
    const elements = new Map([
        ['saved-routes-list', list],
        ['route-list-controls', {}],
        ['route-activity-filter-field', {}],
        ['routes-show-all', {}],
        ['route-activity-filter', { value: 'all' }],
        ['route-sort-filter', { value: 'recent' }]
    ]);
    const context = vm.createContext({
        routesTab: 'done',
        routesShowAll: false,
        unassignedRouteCount: 0,
        savedRoutes: Array.from({ length: 11 }, (_, id) => ({
            id,
            startedAt: new Date(Date.UTC(2026, 10, id + 1)).toISOString(),
            importedAt: new Date(Date.UTC(2026, 10, id + 1)).toISOString()
        })),
        trashedRoutes: [],
        routeRenderState: null,
        routesDisposePageResources() {},
        routeBelongsInRoutesTab: () => true,
        updateRouteSummaryCounts() {},
        activityTypeForRoute: route => route.id % 2 === 0 ? 'mtb' : 'running',
        appendRouteCardBatch() {},
        $: id => elements.get(id),
        document: { createElement: () => ({}) }
    });
    const sortStart = routesSource.indexOf('function routePerformedAt(route) {');
    const sortEnd = routesSource.indexOf('\nfunction routeHasElevationData(route)', sortStart);
    assert.notEqual(sortStart, -1);
    assert.notEqual(sortEnd, -1);
    vm.runInContext(routesSource.slice(sortStart, sortEnd) + routesSource.slice(start, end), context);

    for (const tab of ['done', 'pending']) {
        context.routesTab = tab;
        context.routesShowAll = false;
        context.renderSavedRoutes();
        assert.deepEqual(Array.from(context.routeRenderState.routes, route => route.id), [10, 9, 8, 7, 6]);
        context.routesShowAll = true;
        context.renderSavedRoutes();
        assert.equal(context.routeRenderState.routes.length, 11);
        elements.get('route-activity-filter').value = 'mtb';
        context.renderSavedRoutes();
        assert.deepEqual(Array.from(context.routeRenderState.routes, route => route.id), [10, 8, 6, 4, 2, 0]);
        elements.get('route-activity-filter').value = 'all';
    }
});

test('saved routes tab exposes the expand button and clears filters from other tabs', () => {
    const start = routesSource.indexOf('function setRoutesTab(tab) {');
    const end = routesSource.indexOf("\ndocument.querySelectorAll('[data-routes-tab]')", start);
    const buttonStart = routesSource.indexOf("$('routes-show-all').addEventListener('click'");
    const buttonEnd = routesSource.indexOf('\nasync function openSavedRouteDetail', buttonStart);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    assert.notEqual(buttonStart, -1);
    assert.notEqual(buttonEnd, -1);
    let expand;
    const elements = new Map([
        ['route-planner', { hidden: false }],
        ['route-activity-filter', { value: 'running' }],
        ['route-sort-filter', {}],
        ['routes-latest-section', {}],
        ['routes-latest-title', {}],
        ['routes-show-all', { addEventListener(_type, callback) { expand = callback; } }],
        ['community-tab', {}],
        ['routes-tab-hint', {}]
    ]);
    const context = vm.createContext({
        routesTab: 'done',
        routesShowAll: false,
        routeSortByTab: { done: 'recent', pending: 'recent', virtual: 'recent' },
        $: id => elements.get(id),
        document: { querySelectorAll: () => [] },
        routesUpdateImportAccess() {},
        renderSavedRoutes() {}
    });
    vm.runInContext(routesSource.slice(start, end) + routesSource.slice(buttonStart, buttonEnd), context);
    context.setRoutesTab('pending');
    assert.equal(context.routesShowAll, false);
    assert.equal(elements.get('routes-latest-section').hidden, false);
    assert.equal(elements.get('routes-show-all').hidden, false);
    assert.equal(elements.get('routes-latest-title').textContent, 'Últimas rutas guardadas');
    assert.equal(elements.get('route-activity-filter').value, 'all');
    expand();
    assert.equal(context.routesShowAll, true);
    expand();
    assert.equal(context.routesShowAll, false);
});

test('offline route planner is visible only in the completed-routes tab', () => {
    const start = routesSource.indexOf('function setRoutesTab(tab) {');
    const end = routesSource.indexOf("\ndocument.querySelectorAll('[data-routes-tab]')", start);
    const elements = new Map([
        ['route-planner', { hidden: false }],
        ['route-activity-filter', { value: 'all' }],
        ['route-sort-filter', { value: 'recent' }],
        ['routes-latest-section', { hidden: false }],
        ['routes-show-all', { hidden: false }],
        ['routes-latest-title', { textContent: '' }],
        ['community-tab', { hidden: true }],
        ['routes-tab-hint', { textContent: '' }]
    ]);
    const context = vm.createContext({
        routesTab: 'done',
        routesShowAll: false,
        routeSortByTab: { done: 'recent', pending: 'recent', virtual: 'recent' },
        $: id => elements.get(id),
        document: { querySelectorAll: () => [] },
        requireSignedIn: () => true,
        DB: { purgeExpiredTrashedRoutes: () => Promise.resolve() },
        refreshRouteTrash() {},
        routesUpdateImportAccess() {},
        renderSavedRoutes() {}
    });
    vm.runInContext(routesSource.slice(start, end), context);

    for (const tab of ['done', 'community', 'pending', 'virtual', 'trash']) {
        context.setRoutesTab(tab);
        assert.equal(elements.get('route-planner').hidden, tab !== 'done', `${tab} tab`);
    }
});

test('route tab buttons return the routes page to the beginning', () => {
    const start = routesSource.indexOf("document.querySelectorAll('[data-routes-tab]').forEach(b => b.addEventListener");
    const end = routesSource.indexOf('\nfunction routeCreatorName', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const page = { scrollTop: 500 };
    const selected = [];
    const buttons = ['done', 'community', 'pending', 'virtual', 'trash'].map(tab => ({
        dataset: { routesTab: tab },
        addEventListener(_type, callback) { this.click = callback; }
    }));
    const context = vm.createContext({
        document: { querySelectorAll: () => buttons },
        setRoutesTab: tab => selected.push(tab),
        $: () => page
    });
    vm.runInContext(routesSource.slice(start, end), context);
    for (const button of buttons) {
        page.scrollTop = 500;
        button.click();
        assert.equal(page.scrollTop, 0);
    }
    assert.deepEqual(selected, ['done', 'community', 'pending', 'virtual', 'trash']);
});

test('route filters do not include a user selector', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /id="route-user-filter(?:-field)?"/);
    assert.doesNotMatch(routesSource, /route-user-filter/);
});

test('route activity and sort filters share an aligned two-column row', () => {
    const styles = fs.readFileSync(path.join(root, 'app', 'styles.css'), 'utf8');
    assert.match(styles, /\.routes-filters\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)[^}]*align-items:\s*end/);
});

test('home selects the latest outdoor recorded route and skips virtual workouts', () => {
    const dashboardSource = fs.readFileSync(path.join(root, 'app', 'dashboard.js'), 'utf8');
    const start = dashboardSource.indexOf('function dashboardLatestRecordedRoute() {');
    const end = dashboardSource.indexOf('\nlet dashboardTerrainMap', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const virtual = { id: 'newest-virtual', kind: 'recorded', indoor: true, startedAt: '2026-12-01' };
    const outdoor = { id: 'latest-outdoor', kind: 'recorded', indoor: false, startedAt: '2026-11-30' };
    const imported = { id: 'imported', kind: 'imported', startedAt: '2026-12-02' };
    const context = vm.createContext({ savedRoutes: [outdoor, virtual, imported] });
    vm.runInContext(dashboardSource.slice(start, end), context);

    assert.equal(context.dashboardLatestRecordedRoute().id, 'latest-outdoor');
});
