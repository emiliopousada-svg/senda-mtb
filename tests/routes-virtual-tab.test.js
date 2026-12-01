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

test('virtual tab ignores hidden activity and user filters', () => {
    const start = routesSource.indexOf('function renderSavedRoutes() {');
    const end = routesSource.indexOf('\nfunction appendRouteCardBatch()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const renderedRoutes = [];
    const list = { hidden: false, children: [], appendChild(node) { this.children.push(node); } };
    const userFilter = {
        value: 'Alice',
        replaceChildren() { this.options = []; },
        add(option) { this.options.push(option); }
    };
    const elements = new Map([
        ['saved-routes-list', list],
        ['route-list-controls', { hidden: false }],
        ['route-activity-filter-field', { hidden: false }],
        ['route-user-filter-field', { hidden: false }],
        ['routes-show-all', { hidden: false, innerHTML: '' }],
        ['route-user-filter', userFilter],
        ['route-activity-filter', { value: 'running' }],
        ['route-sort-filter', { value: 'recent' }]
    ]);
    const context = vm.createContext({
        routesTab: 'virtual',
        routesShowAll: true,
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
        routeCreatorName: route => route.user,
        activityTypeForRoute: route => route.activityType,
        sortRoutesForList: routes => routes,
        appendRouteCardBatch() { renderedRoutes.push(...context.routeRenderState.routes); },
        $: id => elements.get(id),
        Option: function Option(text, value) { this.text = text; this.value = value; },
        document: { createElement: () => ({}) }
    });
    vm.runInContext(routesSource.slice(start, end), context);
    context.renderSavedRoutes();

    assert.deepEqual(renderedRoutes.map(route => route.id), ['alice-mtb', 'bob-running']);
    assert.equal(elements.get('route-activity-filter-field').hidden, true);
    assert.equal(elements.get('route-user-filter-field').hidden, true);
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
