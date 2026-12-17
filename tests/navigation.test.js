'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const navigationSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'navigation.js'), 'utf8');
const backButtonSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'back-button.js'), 'utf8');
const toolsSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'tools.js'), 'utf8');

function navigationContext(offsets, widths) {
    const wrapperLeft = 244;
    const elements = new Map();
    const queryResults = new Map();
    const queryOneResults = new Map();
    const bodyClasses = new Set();
    const mapPageListeners = new Map();
    const timers = [];
    const domainScripts = [];
    const routeResourceEvents = [];
    const dashboardMapEvents = [];
    const documentListeners = new Map();
    let positionReads = 0;
    const mapPage = {
        addEventListener(type, callback) { mapPageListeners.set(type, callback); }
    };
    const body = {
        dataset: {},
        classList: {
            add(name) { bodyClasses.add(name); },
            remove(name) { bodyClasses.delete(name); }
        }
    };
    const navButtons = [5, 3, 0, 2, 1, 4].map(page => ({
        dataset: { page: String(page) },
        classList: { toggle() {} }
    }));
    const swiper = {
        getBoundingClientRect: () => {
            positionReads++;
            return { left: wrapperLeft };
        },
        children: offsets.map((offsetLeft, index) => ({
            offsetLeft: offsetLeft + wrapperLeft,
            getBoundingClientRect: () => {
                positionReads++;
                return { left: wrapperLeft + offsetLeft, width: widths[index] };
            }
        })),
        style: {}
    };
    const fakeDocument = {
        addEventListener(type, callback) { documentListeners.set(type, callback); },
        querySelectorAll(selector) {
            return selector === '.nav-btn' ? navButtons : (queryResults.get(selector) || []);
        },
        querySelector(selector) { return queryOneResults.get(selector) || null; },
        getElementById(id) { return id === 'page-map' ? mapPage : (elements.get(id) || null); },
        createElement() {
            return {
                listeners: {},
                addEventListener(type, callback) { this.listeners[type] = callback; }
            };
        },
        head: {
            appendChild(script) {
                domainScripts.push(script);
                Promise.resolve().then(() => script.listeners.load());
            }
        },
        documentElement: { clientWidth: widths[0] },
        body
    };
    const context = vm.createContext({
        $: selector => elements.get(selector) || (selector === 'swiper' ? swiper : null),
        document: fakeDocument,
        map: null,
        statsNeedsRefresh: false,
        setTimeout(callback, delay) {
            const timer = { callback, delay, cleared: false };
            timers.push(timer);
            return timer;
        },
        clearTimeout(timer) { if (timer) timer.cleared = true; },
        requestAnimationFrame(callback) { callback(); },
        dashboardUpdateNav() {},
        toast() {},
        ResizeObserver: undefined,
        routesDisposePageResources() { routeResourceEvents.push('dispose'); },
        renderSavedRoutes() { routeResourceEvents.push('render'); },
        dashboardDisposeMapPreview() { dashboardMapEvents.push('dispose'); },
        toolsCloseWorkspaces() { context.closedToolWorkspaces += 1; },
        closedToolWorkspaces: 0,
        toolsHandleBackButton() {
            context.toolsBackCalls += 1;
            if (!context.closeToolsWorkspaceOnBack) return false;
            context.toolsCloseWorkspaces();
            return true;
        },
        toolsBackCalls: 0,
        closeToolsWorkspaceOnBack: false,
        exitPromptCalls: 0,
        isRecording: false,
        window: {
            addEventListener() {},
            innerWidth: widths[0],
            matchMedia() { return { matches: true }; },
            mtbRequestAppExit() { context.exitPromptCalls += 1; }
        },
        console: { error() {}, warn() {} }
    });
    vm.runInContext(navigationSource, context);
    return {
        context, swiper, elements, queryResults, queryOneResults, bodyClasses, mapPageListeners, timers, domainScripts,
        routeResourceEvents, dashboardMapEvents, documentListeners,
        get positionReads() { return positionReads; }
    };
}

function requestExitContext({
    recording = true,
    confirmed = true,
    warningConfirmed = true,
    prepareAppExit = async () => {},
    cancelExit = () => {},
    exitError
} = {}) {
    const calls = [];
    const toasts = [];
    let modalCount = 0;
    const start = backButtonSource.indexOf('let exitPromptOpen = false;');
    const end = backButtonSource.indexOf('\nwindow.mtbRequestAppExit = requestAppExit;', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const context = vm.createContext({
        isRecording: recording,
        async modal() {
            modalCount++;
            calls.push(modalCount === 1 ? 'confirm' : 'warning');
            return modalCount === 1 ? confirmed : warningConfirmed;
        },
        prepareAppExit() {
            calls.push('prepare');
            return prepareAppExit();
        },
        cancelAppExitPreparation: cancelExit,
        window: {
            MTBNativeApp: {
                async exitApp() {
                    calls.push('exit');
                    if (exitError) throw exitError;
                }
            }
        },
        toast: message => toasts.push(message),
        console: { warn() {} }
    });
    vm.runInContext(
        `${backButtonSource.slice(start, end)}\nglobalThis.requestAppExit = requestAppExit;`,
        context
    );
    return { context, calls, toasts };
}

test('exiting during a recording waits for safe shutdown before native exit', async () => {
    let resolvePreparation;
    const { context, calls } = requestExitContext({
        prepareAppExit: () => new Promise(resolve => { resolvePreparation = resolve; })
    });

    const exiting = context.requestAppExit();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['confirm', 'prepare']);

    resolvePreparation();
    await exiting;
    assert.deepEqual(calls, ['confirm', 'prepare', 'exit']);
});

test('exiting stays open when safe shutdown fails', async () => {
    const { context, calls, toasts } = requestExitContext({
        prepareAppExit: async () => { throw new Error('GPS stop failed'); }
    });

    await context.requestAppExit();

    assert.deepEqual(calls, ['confirm', 'prepare']);
    assert.match(toasts[toasts.length - 1], /seguirá abierta/);
    assert.match(toasts[toasts.length - 1], /Motivo: GPS stop failed/);
});

test('exiting reports native app shutdown errors', async () => {
    const { context, calls, toasts } = requestExitContext({
        recording: false,
        exitError: new Error('Native exit failed')
    });

    await context.requestAppExit();

    assert.deepEqual(calls, ['confirm', 'prepare', 'exit']);
    assert.match(toasts[toasts.length - 1], /Motivo: Native exit failed/);
});

test('exiting while idle also prepares native services before exit', async () => {
    const { context, calls } = requestExitContext({ recording: false });

    await context.requestAppExit();

    assert.deepEqual(calls, ['confirm', 'prepare', 'exit']);
});

test('exit warns and asks for confirmation before closing with incomplete cleanup', async () => {
    const { context, calls, toasts } = requestExitContext({
        recording: false,
        prepareAppExit: async () => ['GPS cleanup is pending.']
    });

    await context.requestAppExit();

    assert.deepEqual(calls, ['confirm', 'prepare', 'warning', 'exit']);
    assert.deepEqual(toasts, []);
});

test('canceling the incomplete-cleanup warning restores app operation', async () => {
    let canceled = false;
    const { context, calls } = requestExitContext({
        recording: false,
        warningConfirmed: false,
        prepareAppExit: async () => ['GPS cleanup is pending.'],
        cancelExit: () => { canceled = true; }
    });

    await context.requestAppExit();

    assert.deepEqual(calls, ['confirm', 'prepare', 'warning']);
    assert.equal(canceled, true);
});

test('native exit confirmation skips the duplicate in-app prompt', async () => {
    const { context, calls } = requestExitContext({ recording: false, confirmed: false });

    await context.requestAppExit(true);

    assert.deepEqual(calls, ['prepare', 'exit']);
});

test('a native exit failure releases the recording shutdown gate', async () => {
    let cancellations = 0;
    const { context, calls } = requestExitContext({
        recording: false,
        exitError: new Error('native exit failed'),
        cancelExit() { cancellations++; }
    });

    await context.requestAppExit();

    assert.deepEqual(calls, ['confirm', 'prepare', 'exit']);
    assert.equal(cancellations, 1);
});

test('page navigation translates to each page actual offset', () => {
    const offsets = [0, 390, 780, 1170, 1560, 1950, 2340];
    const widths = [390, 390, 412, 390, 428, 390, 390];
    const { context, swiper } = navigationContext(offsets, widths);

    offsets.forEach((offset, index) => {
        context.setSwiperPosition(index);
        assert.equal(swiper.style.transform, `translate3d(-${offset}px,0,0)`);
    });
});

test('initial carousel positioning runs once after the DOM is ready', () => {
    const fixture = navigationContext(
        [0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]
    );

    assert.equal(fixture.positionReads, 0, 'bundle evaluation should not position the carousel');
    fixture.documentListeners.get('DOMContentLoaded')();

    assert.equal(fixture.positionReads, 4, 'the DOM-ready position and one layout correction should run once each');
    assert.equal(fixture.swiper.style.transform, 'translate3d(-1950px,0,0)');
});

test('bottom navigation resets each destination even when already selected', () => {
    const { context, swiper } = navigationContext(
        [0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]
    );
    for (const index of [5, 3, 0, 2, 1, 4]) {
        swiper.children[index].scrollTop = 300;
        context.goToPage(index, { resetScroll: true });
        assert.equal(swiper.children[index].scrollTop, 0);
        swiper.children[index].scrollTop = 200;
        context.goToPage(index, { resetScroll: true });
        assert.equal(swiper.children[index].scrollTop, 0);
    }
    swiper.children[3].scrollTop = 150;
    context.goToPage(3);
    assert.equal(swiper.children[3].scrollTop, 150);
});

test('route page resources are released on exit and refreshed on return', () => {
    const { context, routeResourceEvents } = navigationContext(
        [0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]
    );

    context.goToPage(3);
    context.goToPage(0);
    context.goToPage(3);

    assert.deepEqual(routeResourceEvents, ['render', 'dispose', 'render']);
});

test('dashboard map resources are released whenever home is left', () => {
    const { context, dashboardMapEvents } = navigationContext(
        [0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]
    );

    context.goToPage(0);
    context.goToPage(5);
    context.goToPage(3);

    assert.deepEqual(dashboardMapEvents, ['dispose', 'dispose']);
});

test('swiping from home follows the first route in carousel order', () => {
    const { context } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);

    context.goToAdjacentPage(1);
    assert.equal(vm.runInContext('currentPage', context), 3);

    context.goToAdjacentPage(-1);
    assert.equal(vm.runInContext('currentPage', context), 5);
});

test('navigating away from tools closes its nested workspaces', () => {
    const { context } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);

    context.goToPage(7);
    assert.equal(context.closedToolWorkspaces, 0);
    context.goToPage(3);
    assert.equal(context.closedToolWorkspaces, 1);
});

test('community and tools bundles load once when their pages are first opened', async () => {
    const offsets = Array.from({ length: 8 }, (_, index) => index * 100);
    const widths = offsets.map(() => 100);
    const { context, domainScripts } = navigationContext(offsets, widths);

    context.goToPage(2);
    context.goToPage(2);
    await Promise.resolve();
    assert.deepEqual(domainScripts.map(script => script.src), ['app/community.bundle.js']);

    context.goToPage(7);
    context.goToPage(7);
    await Promise.resolve();
    assert.deepEqual(domainScripts.map(script => script.src), [
        'app/community.bundle.js',
        'app/tools.bundle.js'
    ]);
});

test('hardware back closes an open control-center workspace before leaving tools', () => {
    const { context } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(7);
    context.closeToolsWorkspaceOnBack = true;

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(vm.runInContext('currentPage', context), 7);
    assert.equal(context.closedToolWorkspaces, 1);
});

test('hardware back requests exit confirmation at home, including during recording', () => {
    const { context } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(5);
    context.isRecording = true;
    context.handleAppBack = () => false;

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(context.exitPromptCalls, 1);
});

test('hardware back follows the visible main-tab order from profile to home', () => {
    const { context } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(4);
    const expectedPages = [1, 2, 0, 3, 5];

    for (const page of expectedPages) {
        assert.equal(context.window.mtbHandleHardwareBack(), true);
        assert.equal(vm.runInContext('currentPage', context), page);
    }
    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(context.exitPromptCalls, 1);
});

test('native hardware back closes a route detail before changing the page behind it', () => {
    const { context } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(3);
    let detailClosed = 0;
    context.handleCommunityBackButton = () => {
        detailClosed++;
        return true;
    };
    context.$ = id => {
        if (id === 'screen-dim-overlay') return { hidden: true };
        if (id === 'modal') return { classList: { contains: () => false } };
        return null;
    };
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(detailClosed, 1);
    assert.equal(vm.runInContext('currentPage', context), 3);
});

test('hardware back closes a native dialog before its control-center workspace', () => {
    const { context, queryResults } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(7);
    context.closeToolsWorkspaceOnBack = true;
    const dialog = {
        open: true,
        getClientRects: () => [{}],
        close() { this.open = false; }
    };
    queryResults.set('dialog[open]', [dialog]);
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(dialog.open, false);
    assert.equal(context.toolsBackCalls, 0);
    assert.equal(vm.runInContext('currentPage', context), 7);
});

test('hardware back closes an expanded inline editor before leaving its page', () => {
    const { context, elements, queryResults } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(4);
    const editor = { hidden: false, getClientRects: () => [{}] };
    const button = {
        getClientRects: () => [{}],
        getAttribute: name => name === 'aria-controls' ? 'profile-editor' : null,
        setAttribute(name, value) { this[name] = value; }
    };
    elements.set('profile-editor', editor);
    queryResults.set('[aria-expanded="true"][aria-controls]', [button]);
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(editor.hidden, true);
    assert.equal(button['aria-expanded'], 'false');
    assert.equal(vm.runInContext('currentPage', context), 4);
});

test('hardware back closes an open disclosure before leaving its page', () => {
    const { context, queryResults } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(2);
    const disclosure = {
        open: true,
        getClientRects: () => [{}]
    };
    queryResults.set('details[open]', [disclosure]);
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(disclosure.open, false);
    assert.equal(vm.runInContext('currentPage', context), 2);
});

test('hardware back ignores disclosures on pages behind the current page', () => {
    const { context, swiper, queryResults } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(0);
    let disclosureClosed = false;
    const disclosure = {
        open: true,
        getClientRects: () => [{}],
        closest: () => swiper.children[3]
    };
    Object.defineProperty(disclosure, 'open', {
        get() { return !disclosureClosed; },
        set(value) { disclosureClosed = !value; }
    });
    queryResults.set('details[open]', [disclosure]);
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(disclosureClosed, false);
    assert.equal(vm.runInContext('currentPage', context), 3);
});

test('hardware back closes an enlarged map metric before changing tabs', () => {
    const { context, elements } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(0);
    let metricCollapsed = false;
    elements.set('big-metric', { classList: { contains: name => name === 'show' } });
    context.collapseMetric = () => { metricCollapsed = true; };
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(metricCollapsed, true);
    assert.equal(vm.runInContext('currentPage', context), 0);
});

test('hardware back closes an open map popup before changing tabs', () => {
    const { context, swiper } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(0);
    let popupClosed = false;
    const mapPage = swiper.children[0];
    context.map = {
        getContainer() {
            return {
                closest: () => mapPage,
                querySelector: selector => selector === '.leaflet-popup' ? {} : null
            };
        },
        closePopup() { popupClosed = true; }
    };
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(popupClosed, true);
    assert.equal(vm.runInContext('currentPage', context), 0);
});

test('tapping the landscape map reveals the bottom menu briefly', () => {
    const { context, bodyClasses, mapPageListeners, timers } = navigationContext(
        [0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]
    );

    context.goToPage(0);
    mapPageListeners.get('click')();

    assert.equal(bodyClasses.has('map-nav-visible'), true);
    assert.equal(timers.at(-1).delay, 4000);
    timers.at(-1).callback();
    assert.equal(bodyClasses.has('map-nav-visible'), false);
});

test('hardware back returns from a community section to its default section', () => {
    const { context, queryOneResults } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(2);
    let selectedSection = 'segments';
    queryOneResults.set('[data-community-section][aria-selected="true"]', {
        dataset: { communitySection: selectedSection }
    });
    context.communitySetSection = section => { selectedSection = section; };
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(selectedSection, 'ranking');
    assert.equal(vm.runInContext('currentPage', context), 2);
});

test('hardware back moves to the previous statistics slide before changing tabs', () => {
    const { context } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(1);
    context.activeStatsSlide = 2;
    context.setStatsSlide = index => { context.activeStatsSlide = index; };
    vm.runInContext(backButtonSource, context);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(context.activeStatsSlide, 1);
    assert.equal(vm.runInContext('currentPage', context), 1);
});

test('hardware back dismisses an open modal instead of requesting app exit', () => {
    const { context, elements } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(0);
    let cancelClicked = false;
    elements.set('modal', { classList: { contains: () => true } });
    elements.set('modal-cancel', { click() { cancelClicked = true; } });

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(cancelClicked, true);
    assert.equal(context.exitPromptCalls, 0);
});

test('hardware back closes the enlarged avatar before navigating away', () => {
    const { context, elements } = navigationContext([0, 390, 780, 1170, 1560, 1950, 2340, 2730],
        [390, 390, 390, 390, 390, 390, 390, 390]);
    context.goToPage(5);
    const avatarDialog = { open: true, close() { this.open = false; } };
    elements.set('home-avatar-dialog', avatarDialog);

    assert.equal(context.window.mtbHandleHardwareBack(), true);
    assert.equal(avatarDialog.open, false);
    assert.equal(vm.runInContext('currentPage', context), 5);
});

test('closing tool workspaces restores the hub', () => {
    class FakeElement {
        constructor(hidden = true) { this.hidden = hidden; }

        addEventListener() {}
        scrollTo() {}
    }

    const elements = new Map([
        ['.tools-grid', new FakeElement()],
        ['.tools-page', new FakeElement()],
        ['.tools-hub', new FakeElement(true)],
        ['.tools-page-heading', new FakeElement(true)],
        ['safety-workspace', new FakeElement(false)],
        ['garage-workspace', new FakeElement(false)],
        ['recording-settings-workspace', new FakeElement(false)],
        ['sensors-workspace', new FakeElement(false)],
        ['maps-workspace', new FakeElement(false)],
        ['pois-workspace', new FakeElement(false)],
        ['misc-settings-workspace', new FakeElement(false)]
    ]);
    const context = vm.createContext({
        document: {
            querySelector: selector => elements.get(selector) || null,
            getElementById: id => elements.get(id) || null
        }
    });
    vm.runInContext(toolsSource, context);

    assert.equal(context.toolsHandleBackButton(), true);

    assert.equal(elements.get('.tools-hub').hidden, false);
    assert.equal(elements.get('.tools-page-heading').hidden, false);
    assert.equal(elements.get('safety-workspace').hidden, true);
    assert.equal(elements.get('garage-workspace').hidden, true);
    assert.equal(elements.get('recording-settings-workspace').hidden, true);
    assert.equal(elements.get('sensors-workspace').hidden, true);
    assert.equal(elements.get('maps-workspace').hidden, true);
    assert.equal(elements.get('pois-workspace').hidden, true);
    assert.equal(elements.get('misc-settings-workspace').hidden, true);
    assert.equal(context.toolsHandleBackButton(), false);
});

test('opening a control-center workspace hides the hub and shows only the chosen panel', () => {
    class FakeElement {
        constructor(hidden = false) {
            this.hidden = hidden;
            this.scrollCalls = [];
        }
        addEventListener() {}
        scrollTo(options) { this.scrollCalls.push(options); }
    }

    const workspaceIds = [
        'safety-workspace', 'garage-workspace',
        'recording-settings-workspace', 'sensors-workspace',
        'maps-workspace', 'pois-workspace',
        'misc-settings-workspace'
    ];
    const elements = new Map([
        ['.tools-grid', new FakeElement()],
        ['.tools-page', new FakeElement()],
        ['.tools-hub', new FakeElement()],
        ['.tools-page-heading', new FakeElement()],
        ...workspaceIds.map(id => [id, new FakeElement()])
    ]);
    const context = vm.createContext({
        document: {
            querySelector: selector => elements.get(selector) || null,
            getElementById: id => elements.get(id) || null
        },
        console: { error() {} }
    });
    vm.runInContext(toolsSource, context);

    context.toolsOpenWorkspace('sensors-workspace');

    assert.equal(elements.get('.tools-hub').hidden, true);
    assert.equal(elements.get('.tools-page-heading').hidden, true);
    for (const id of workspaceIds) {
        assert.equal(elements.get(id).hidden, id !== 'sensors-workspace');
    }
    const [scrollCall] = elements.get('.tools-page').scrollCalls;
    assert.equal(scrollCall.top, 0);
    assert.equal(scrollCall.behavior, 'auto');
});

test('calendar is removed from the control center and application bundle', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const prepareWeb = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'prepare-web.js'), 'utf8');

    assert.doesNotMatch(html, /data-tool="calendar"|id="calendar-workspace"/);
    assert.doesNotMatch(toolsSource, /calendar/);
    assert.doesNotMatch(prepareWeb, /app\/calendar\.js/);
});
