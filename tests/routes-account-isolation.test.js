'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8')
    .replace(/\r\n/g, '\n');
const start = source.indexOf('function routeLocalAccountIdentity(');
const end = source.indexOf('\nfunction updateRouteSummaryCounts()', start);
const claimStart = source.indexOf('async function routesClaimUnassignedRoutes()');
const claimEnd = source.indexOf('\nfunction routeCanPublishCommunity(', claimStart);
assert.notEqual(start, -1);
assert.notEqual(end, -1);
assert.notEqual(claimStart, -1);
assert.notEqual(claimEnd, -1);
const accountScopeSource = source.slice(start, end);
const claimSource = source.slice(claimStart, claimEnd);

function createContext({ loggedIn, identity, routes, trashedRoutes = [] }) {
    const context = vm.createContext({
        DB: {
            db: {},
            async all() { return routes; },
            async allTrashedRoutes() { return trashedRoutes; }
        },
        Cloud: {
            loggedIn: () => loggedIn,
            sessionState: loggedIn ? 'active' : 'none',
            localAccountIdentity: identity
        },
        savedRoutes: [],
        trashedRoutes: [],
        routesLoadedIdentity: null,
        unassignedRouteCount: 0,
        updateRouteSummaryCounts() {},
        renderSavedRoutes() {},
        refreshStats() {},
        dashboardRender() {}
    });
    vm.runInContext(
        `${accountScopeSource}
        globalThis.belongsToAccount = routeBelongsToLocalAccount;
        globalThis.canBeClaimedByAccount = routeCanBeClaimedByAccount;
        globalThis.reloadRoutes = routesReloadForCurrentAccount;`,
        context
    );
    return context;
}

test('local routes are visible only to their owning account or their device scope', () => {
    const identityA = JSON.stringify(['https://pb.example', 'alice']);
    const identityB = JSON.stringify(['https://pb.example', 'bob']);
    const context = createContext({ loggedIn: true, identity: identityA, routes: [] });

    assert.equal(context.belongsToAccount({ accountOwnerIdentity: identityA }, identityA), true);
    assert.equal(context.belongsToAccount({ garageOwnerIdentity: identityA }, identityA), true);
    assert.equal(context.belongsToAccount({ accountOwnerIdentity: identityA }, identityB), false);
    assert.equal(context.belongsToAccount({
        localDataScope: 'device',
        garageOwnerIdentity: identityA
    }, identityB), false);
    assert.equal(context.belongsToAccount({}, identityA), false);
    assert.equal(context.belongsToAccount({
        localDataScope: 'device',
        garageOwnerIdentity: identityA
    }, ''), true);
    assert.equal(context.belongsToAccount({}, ''), false);
});

test('routes with partial remote ownership metadata cannot be claimed', () => {
    const context = createContext({ loggedIn: true, identity: '[]', routes: [] });

    assert.equal(context.canBeClaimedByAccount({ remoteOwnerId: 'alice' }), false);
    assert.equal(context.canBeClaimedByAccount({ remoteServer: 'https://pb.example' }), false);
    assert.equal(context.canBeClaimedByAccount({ remoteId: 'remote-route-id' }), false);
    assert.equal(context.canBeClaimedByAccount({ localDataScope: 'device' }), true);
});

test('account reload excludes other accounts and unassigned legacy routes from app state', async () => {
    const identityA = JSON.stringify(['https://pb.example', 'alice']);
    const identityB = JSON.stringify(['https://pb.example', 'bob']);
    const routes = [
        { id: 1, accountOwnerIdentity: identityA },
        { id: 2, accountOwnerIdentity: identityB },
        { id: 3 },
        { id: 4, localDataScope: 'device' },
        { id: 5, localDataScope: 'device', accountOwnerIdentity: identityB },
        { id: 6, remoteOwnerId: 'alice' },
        { id: 7, remoteServer: 'https://pb.example' }
    ];
    const trashedRoutes = [
        { id: 8, trashedAt: '2026-12-01T00:00:00.000Z' },
        { id: 9, trashedAt: '2026-12-02T00:00:00.000Z', remoteId: 'remote-route-id' }
    ];
    const context = createContext({ loggedIn: true, identity: identityA, routes, trashedRoutes });

    assert.equal(await context.reloadRoutes(), true);
    assert.deepEqual(Array.from(context.savedRoutes, route => route.id), [1]);
    assert.equal(context.unassignedRouteCount, 3);
});

test('logged-out route reload keeps new device-only routes but hides account and legacy data', async () => {
    const identityA = JSON.stringify(['https://pb.example', 'alice']);
    const routes = [
        { id: 1, accountOwnerIdentity: identityA },
        { id: 2 },
        { id: 3, localDataScope: 'device' }
    ];
    const context = createContext({ loggedIn: false, identity: '', routes });

    assert.equal(await context.reloadRoutes(), true);
    assert.deepEqual(Array.from(context.savedRoutes, route => route.id), [3]);
});

test('device routes stay hidden until startup account restoration finishes', async () => {
    const context = createContext({
        loggedIn: false,
        identity: '',
        routes: [{ id: 1, localDataScope: 'device' }]
    });
    context.Cloud.sessionState = 'pending';

    assert.equal(await context.reloadRoutes(), true);
    assert.deepEqual(Array.from(context.savedRoutes), []);

    context.Cloud.sessionState = 'none';
    assert.equal(await context.reloadRoutes(), true);
    assert.deepEqual(Array.from(context.savedRoutes, route => route.id), [1]);
});

test('claiming routes assigns only unowned legacy and device routes to the confirmed account', async () => {
    const identityA = JSON.stringify(['https://pb.example', 'alice']);
    const identityB = JSON.stringify(['https://pb.example', 'bob']);
    const routes = [
        { id: 1 },
        { id: 2, accountOwnerIdentity: identityA },
        { id: 3, localDataScope: 'device', garageOwnerIdentity: identityA },
        { id: 4, localDataScope: 'device' }
    ];
    const trashedRoute = { id: 5, trashedAt: '2026-12-01T00:00:00.000Z' };
    let syncCount = 0;
    let confirmationMessage = '';
    const context = vm.createContext({
        Cloud: { loggedIn: () => true, localAccountIdentity: identityB },
        DB: {
            async all() { return routes; },
            async allTrashedRoutes() { return [trashedRoute]; },
            async put() {}
        },
        modal: async ({ message }) => {
            confirmationMessage = message;
            return true;
        },
        routesReloadForCurrentAccount: async () => true,
        syncRoutes: async () => { syncCount++; },
        toast() {},
        console
    });
    vm.runInContext(
        `${accountScopeSource}\n${claimSource}
        globalThis.claimLegacyRoutes = routesClaimUnassignedRoutes;`,
        context
    );

    assert.equal(await context.claimLegacyRoutes(), true);
    assert.equal(routes[0].accountOwnerIdentity, identityB);
    assert.equal(routes[0].localDataScope, 'account');
    assert.equal(routes[1].accountOwnerIdentity, identityA);
    assert.equal(routes[2].accountOwnerIdentity, undefined);
    assert.equal(routes[3].accountOwnerIdentity, identityB);
    assert.equal(routes[3].localDataScope, 'account');
    assert.equal(trashedRoute.accountOwnerIdentity, identityB);
    assert.equal(trashedRoute.localDataScope, 'account');
    assert.match(confirmationMessage, /todas te pertenecen/);
    assert.match(confirmationMessage, /dispositivo es compartido/);
    assert.equal(syncCount, 1);
});
