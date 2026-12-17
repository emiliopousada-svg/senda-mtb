'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const readAppFile = fileName => fs.readFileSync(path.join(__dirname, '..', 'app', fileName), 'utf8');

function loadAppFunction(fileName, functionName, context) {
    const source = readAppFile(fileName);
    const helper = source.match(new RegExp(`function ${functionName}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
    assert.ok(helper, `${functionName} is present`);
    vm.runInContext(helper[0], context);
    return context[functionName];
}

function loadRequireSignedIn(isLoggedIn) {
    const cloudSource = readAppFile('cloud.js');
    const helper = cloudSource.match(/function requireSignedIn\(message\) \{[\s\S]*?\n\}/);
    assert.ok(helper, 'requireSignedIn helper is present');

    const calls = [];
    const context = vm.createContext({
        Cloud: { loggedIn: () => isLoggedIn },
        toast: message => calls.push(['toast', message]),
        goToPage: page => calls.push(['page', page])
    });
    vm.runInContext(helper[0], context);
    return { requireSignedIn: context.requireSignedIn, calls };
}

function loadRouteTabHelper(isLoggedIn) {
    const source = readAppFile('routes.js');
    const helper = source.match(/function routeBelongsInRoutesTab\(route, tab\) \{[\s\S]*?\n\}/);
    assert.ok(helper, 'routeBelongsInRoutesTab helper is present');
    const context = vm.createContext({ Cloud: { loggedIn: () => isLoggedIn } });
    vm.runInContext(helper[0], context);
    return context.routeBelongsInRoutesTab;
}

test('legacy indoor rides remain visible in completed routes', () => {
    const belongsInTab = loadRouteTabHelper(false);

    assert.equal(belongsInTab({ kind: 'recorded', indoor: true }, 'done'), true);
    assert.equal(belongsInTab({ kind: 'recorded', indoor: true }, 'pending'), false);
});

test('shared account gate allows signed-in users and redirects anonymous users', () => {
    const authenticated = loadRequireSignedIn(true);
    assert.equal(authenticated.requireSignedIn('restricted'), true);
    assert.deepEqual(authenticated.calls, []);

    const anonymous = loadRequireSignedIn(false);
    assert.equal(anonymous.requireSignedIn('restricted'), false);
    assert.deepEqual(anonymous.calls, [['toast', 'restricted'], ['page', 4]]);
});

test('offline map download controls follow account state and stop after logout', () => {
    const hasAccount = { value: false };
    const elements = {
        'offline-download-controls': { hidden: true },
        'offline-login-required': { hidden: true },
        'offline-storage-note': { textContent: '' }
    };
    const context = vm.createContext({
        Cloud: { loggedIn: () => hasAccount.value },
        $: id => elements[id],
        offlineDownloadRunning: true,
        stopOfflineDownload: false
    });
    const updateAccess = loadAppFunction('offline-maps.js', 'offlineMapsUpdateAccessState', context);

    updateAccess();
    assert.equal(elements['offline-download-controls'].hidden, true);
    assert.equal(elements['offline-login-required'].hidden, false);
    assert.equal(context.stopOfflineDownload, true);

    hasAccount.value = true;
    context.offlineDownloadRunning = false;
    updateAccess();
    assert.equal(elements['offline-download-controls'].hidden, false);
    assert.equal(elements['offline-login-required'].hidden, true);
});

test('offline map startup waits for Cloud initialization before reading account state', () => {
    const source = readAppFile('offline-maps.js');
    const accessState = source.match(/function offlineMapsUpdateAccessState\(\) \{[\s\S]*?\n\}/);
    const initialization = source.match(/if \(typeof \$ === 'function'\) \{[\s\S]*?\n\}/);
    assert.ok(accessState, 'offlineMapsUpdateAccessState is present');
    assert.ok(initialization, 'offline map event handlers are initialized');

    let domReadyCallback;
    const context = vm.createContext({
        $: () => null,
        document: {
            addEventListener: (eventName, callback) => {
                if (eventName === 'DOMContentLoaded') domReadyCallback = callback;
            }
        },
        offlineDownloadRunning: false,
        updateOfflineEstimateUI() {},
        updateQuickMapStyleButton() {}
    });

    assert.doesNotThrow(() => vm.runInContext(
        `${accessState[0]}\n${initialization[0]}\nconst Cloud = { loggedIn: () => false };`,
        context
    ));
    assert.equal(typeof domReadyCallback, 'function');
    assert.doesNotThrow(() => domReadyCallback());
});

test('cockpit startup waits for sensor state initialization', () => {
    const source = readAppFile('cockpit.js');
    const render = source.match(/function cockpitRender\(\) \{[\s\S]*?\n\}/);
    const initialization = source.match(/document\.addEventListener\('DOMContentLoaded', cockpitRender, \{ once: true \}\);/);
    assert.ok(render, 'cockpitRender is present');
    assert.ok(initialization, 'cockpit rendering is deferred until DOM readiness');

    let domReadyCallback;
    const context = vm.createContext({
        $: () => null,
        document: {
            addEventListener: (eventName, callback) => {
                if (eventName === 'DOMContentLoaded') domReadyCallback = callback;
            }
        },
        cockpitMetricBindings: [],
        cockpitSensorBindings: [],
        isRecording: false,
        isPaused: false
    });

    assert.doesNotThrow(() => vm.runInContext(
        `${render[0]}\n${initialization[0]}\nconst sensorStates = {};`,
        context
    ));
    assert.equal(typeof domReadyCallback, 'function');
    assert.doesNotThrow(() => domReadyCallback());
});

test('dashboard greeting waits for Cloud initialization', () => {
    const source = readAppFile('dashboard.js');
    const greeting = source.match(/function dashboardUpdateGreeting\(\) \{[\s\S]*?\n\}/);
    const initialization = source.match(/document\.addEventListener\('DOMContentLoaded', dashboardUpdateGreeting, \{ once: true \}\);/);
    assert.ok(greeting, 'dashboardUpdateGreeting is present');
    assert.ok(initialization, 'dashboard greeting is deferred until DOM readiness');
    assert.doesNotMatch(source, /^dashboardUpdateGreeting\(\);$/m, 'greeting is not called during bundle evaluation');

    let domReadyCallback;
    const greetingElement = { textContent: '' };
    const context = vm.createContext({
        $: id => id === 'home-greeting' ? greetingElement : null,
        document: {
            addEventListener: (eventName, callback) => {
                if (eventName === 'DOMContentLoaded') domReadyCallback = callback;
            }
        }
    });

    assert.doesNotThrow(() => vm.runInContext(
        `${greeting[0]}\n${initialization[0]}\nconst Cloud = { nickname: 'Biker' };`,
        context
    ));
    assert.equal(typeof domReadyCallback, 'function');
    assert.doesNotThrow(() => domReadyCallback());
    assert.equal(greetingElement.textContent, '¡Hola, Biker!');
});

test('dashboard network status waits for account UI initialization', () => {
    const source = readAppFile('dashboard.js');
    const updateStatus = source.match(/function dashboardUpdateNetworkStatus\(\) \{[\s\S]*?\n\}/);
    const initialization = source.match(/document\.addEventListener\('DOMContentLoaded', dashboardUpdateNetworkStatus, \{ once: true \}\);/);
    assert.ok(updateStatus, 'dashboardUpdateNetworkStatus is present');
    assert.ok(initialization, 'network status is deferred until DOM readiness');
    assert.doesNotMatch(source, /^dashboardUpdateNetworkStatus\(\);$/m, 'network status is not called during bundle evaluation');

    let domReadyCallback;
    const context = vm.createContext({
        $: () => null,
        document: {
            addEventListener: (eventName, callback) => {
                if (eventName === 'DOMContentLoaded') domReadyCallback = callback;
            }
        },
        navigator: { onLine: true }
    });

    assert.doesNotThrow(() => vm.runInContext(
        `function renderProfileManualSyncButton() { return manualAccountSyncInFlight; }\n`
        + `${updateStatus[0]}\n`
        + `${initialization[0]}\n`
        + 'const manualAccountSyncInFlight = false;',
        context
    ));
    assert.equal(typeof domReadyCallback, 'function');
    assert.doesNotThrow(() => domReadyCallback());
});

test('safety UI waits for Cloud initialization', () => {
    const source = readAppFile('safety.js');
    const accountReady = source.match(/function safetyAccountReady\(\) \{[\s\S]*?\n\}/);
    const initialization = source.match(/document\.addEventListener\('DOMContentLoaded', safetyBindUI, \{ once: true \}\);/);
    assert.ok(accountReady, 'safetyAccountReady is present');
    assert.ok(initialization, 'safety UI binding is deferred until DOM readiness');
    assert.doesNotMatch(source, /^\s*safetyBindUI\(\);$/m, 'safety UI is not bound during bundle evaluation');

    let domReadyCallback;
    const context = vm.createContext({
        document: {
            addEventListener: (eventName, callback) => {
                if (eventName === 'DOMContentLoaded') domReadyCallback = callback;
            }
        }
    });

    assert.doesNotThrow(() => vm.runInContext(
        `${accountReady[0]}\nfunction safetyBindUI() { return safetyAccountReady(); }\n`
        + `${initialization[0]}\nconst Cloud = { loggedIn: () => false };`,
        context
    ));
    assert.equal(typeof domReadyCallback, 'function');
    assert.equal(domReadyCallback(), false);
});

test('application initialization waits until all core modules are evaluated', async () => {
    const source = readAppFile('cloud.js');
    const initializationStart = source.lastIndexOf("document.addEventListener('DOMContentLoaded', () => {");
    const serviceWorkerStart = source.indexOf('// Service Worker', initializationStart);
    const initialization = source.slice(initializationStart, serviceWorkerStart).trim();
    assert.match(initialization, /void init\(\)\.catch\(error =>/);
    assert.match(initialization, /\}, \{ once: true \}\);$/, 'startup listener is registered once');
    assert.doesNotMatch(source, /^init\(\);$/m, 'application initialization is not called during bundle evaluation');

    let domReadyCallback;
    const initializedValues = [];
    const context = vm.createContext({
        document: {
            addEventListener: (eventName, callback) => {
                if (eventName === 'DOMContentLoaded') domReadyCallback = callback;
            }
        },
        console: { error() {} },
        toast() {},
        initializedValues
    });

    vm.runInContext(
        `async function init() { initializedValues.push(PROFILE_LOCATION_KEY); }\n`
        + `${initialization}\nconst PROFILE_LOCATION_KEY = 'ready';`,
        context
    );
    assert.deepEqual(initializedValues, []);
    assert.equal(typeof domReadyCallback, 'function');
    domReadyCallback();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(initializedValues, ['ready']);
});

test('route import controls stay hidden until an account is active', () => {
    const hasAccount = { value: false };
    const elements = {
        'routes-import-box': { hidden: true },
        'routes-import-login': { hidden: true }
    };
    const context = vm.createContext({
        Cloud: { loggedIn: () => hasAccount.value },
        $: id => elements[id],
        routesTab: 'pending'
    });
    const updateAccess = loadAppFunction('routes.js', 'routesUpdateImportAccess', context);

    updateAccess();
    assert.equal(elements['routes-import-box'].hidden, true);
    assert.equal(elements['routes-import-login'].hidden, false);

    hasAccount.value = true;
    updateAccess();
    assert.equal(elements['routes-import-box'].hidden, false);
    assert.equal(elements['routes-import-login'].hidden, true);
});

test('anonymous users cannot view saved community copies but retain their own imports', () => {
    const anonymous = loadRouteTabHelper(false);
    const authenticated = loadRouteTabHelper(true);

    assert.equal(anonymous({ kind: 'imported', communityRouteId: 'community-id' }, 'pending'), false);
    assert.equal(anonymous({ kind: 'imported' }, 'pending'), true);
    assert.equal(authenticated({ kind: 'imported', communityRouteId: 'community-id' }, 'pending'), true);
});

test('community routes, offline map downloads, and route imports use the account gate', () => {
    const community = readAppFile('community-routes.js');
    const offlineMaps = readAppFile('offline-maps.js');
    const routes = readAppFile('routes.js');
    const routeSync = readAppFile('cloud-routes-sync.js');

    assert.match(community, /async function loadCommunityRoutes\(\) \{\s*if \(!requireSignedIn\(/);
    assert.match(community, /async function saveCommunityOffline\([^)]*\) \{\s*if \(!requireSignedIn\(/);
    assert.match(community, /gpx\.addEventListener\('click', \(\) => \{\s*if \(!requireSignedIn\(/);
    assert.match(offlineMaps, /async function downloadRegionOffline\(\) \{\s*if \(!offlineMapsRequireAccount\(\)\) return;/);
    assert.match(offlineMaps, /async function downloadVisibleDetailOffline\(\) \{\s*if \(!offlineMapsRequireAccount\(\)\) return;/);
    assert.match(offlineMaps, /async function downloadTileSetOffline\([^)]*\) \{\s*if \(!offlineMapsRequireAccount\(\)\) return;/);
    assert.match(routes, /if \(tab === 'community' && !requireSignedIn\(/);
    assert.match(routes, /\$\('btn-import-route'\)\.addEventListener\('click', async \(\) => \{\s*if \(!requireSignedIn\(/);
    assert.match(routes, /const inTrash = routesTab === 'trash';\s*const r = \(inTrash \? trashedRoutes : savedRoutes\)\.find\(x => x\.id === id\);\s*if \(!r\) return;\s*if \(inTrash\) \{/);
    assert.match(routes, /if \(r\.communityRouteId\s*&& !requireSignedIn\(/);
    assert.match(routeSync, /async function syncRoutes\(manual = false\) \{\s*if \(!Cloud\.loggedIn\(\) \|\| Cloud\.accountDeletionInProgress\) return false;/);
});
