'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const uiSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'ui.js'), 'utf8');
const recordingSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'recording.js'), 'utf8');

function classList() {
    const values = new Set();
    return {
        contains(name) { return values.has(name); },
        toggle(name, force) {
            const enabled = force === undefined ? !values.has(name) : force;
            if (enabled) values.add(name);
            else values.delete(name);
            return enabled;
        }
    };
}

test('map toggle stops bubbling before it replaces its contents', () => {
    const calls = [];
    const page = { classList: classList() };
    page.classList.toggle('panel-collapsed', true);
    const context = vm.createContext({
        $: () => page,
        mapPanelSetExpanded(expanded) { calls.push(expanded); }
    });
    const start = uiSource.indexOf('function mapPanelToggleHandleClick(event) {');
    const end = uiSource.indexOf('\nfunction updateGauge', start);
    vm.runInContext(
        `${uiSource.slice(start, end)}\nglobalThis.testMapPanelToggleHandleClick = mapPanelToggleHandleClick;`,
        context
    );
    let propagationStopped = false;
    context.testMapPanelToggleHandleClick({
        stopPropagation() { propagationStopped = true; }
    });
    assert.equal(propagationStopped, true);
    assert.deepEqual(calls, [true]);
});

test('map finish action stays visible and is enabled only while recording', () => {
    const elements = new Map([
        ['btn-follow-route', {
            hidden: true,
            classList: { toggle() {} },
            setAttribute() {}
        }],
        ['btn-follow-route-label', { textContent: '' }],
        ['btn-follow-route-icon', { textContent: '' }],
        ['btn-stop', { hidden: true, disabled: false, title: '' }]
    ]);
    const actions = { classList: classList() };
    const context = vm.createContext({
        $: id => elements.get(id),
        document: { querySelector: () => actions },
        followedRoute: false,
        isRecording: false
    });
    const start = uiSource.indexOf('function mapPanelSyncActions() {');
    const end = uiSource.indexOf('\nfunction mapPanelToggleHandleClick', start);
    vm.runInContext(
        `${uiSource.slice(start, end)}\nglobalThis.testMapPanelSyncActions = mapPanelSyncActions;`,
        context
    );

    context.testMapPanelSyncActions();
    assert.equal(elements.get('btn-stop').hidden, false);
    assert.equal(elements.get('btn-stop').disabled, true);
    assert.equal(elements.get('btn-stop').title, 'Inicia una actividad para poder finalizarla');
    assert.equal(actions.classList.contains('is-recording'), false);

    context.isRecording = true;
    context.testMapPanelSyncActions();
    assert.equal(elements.get('btn-stop').hidden, false);
    assert.equal(elements.get('btn-stop').disabled, false);
    assert.equal(elements.get('btn-stop').title, 'Mantén pulsado 1 segundo para finalizar la ruta');
    assert.equal(actions.classList.contains('is-recording'), true);
});

test('recording hides the map panel and reopening restores its accessible controls', () => {
    const page = { classList: classList() };
    const profile = { classList: classList() };
    const panel = {
        inert: false,
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; }
    };
    const toggle = {
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        innerHTML: ''
    };
    const elements = new Map([
        ['page-map', page],
        ['map-route-profile', profile],
        ['map-bottom-panel', panel],
        ['map-panel-toggle', toggle]
    ]);
    const scheduledDelays = [];
    const context = vm.createContext({
        $: id => elements.get(id),
        isRecording: true,
        isPaused: false,
        followedRoute: false,
        setTimeout: (_callback, delay) => { scheduledDelays.push(delay); return scheduledDelays.length; },
        clearTimeout() {}
    });
    vm.runInContext(uiSource, context);

    context.mapPanelSetExpanded(false);
    assert.equal(page.classList.contains('activity-panel-hidden'), true);
    assert.equal(page.classList.contains('panel-collapsed'), true);
    assert.equal(panel.inert, true);
    assert.equal(panel.attributes['aria-hidden'], 'true');
    assert.equal(toggle.attributes['aria-label'], 'Mostrar panel de actividad');

    context.mapPanelSetExpanded(true);
    assert.equal(page.classList.contains('activity-panel-hidden'), false);
    assert.equal(page.classList.contains('panel-collapsed'), false);
    assert.equal(panel.inert, false);
    assert.equal(panel.attributes['aria-hidden'], 'false');
    assert.equal(toggle.attributes['aria-expanded'], 'true');
    assert.equal(toggle.attributes['aria-label'], 'Plegar panel de actividad');

    context.isPaused = true;
    context.mapPanelSetExpanded(true);
    assert.deepEqual(scheduledDelays, [20_000]);
});

test('paused recording states expand the map controls', () => {
    const calls = [];
    const elements = new Map([
        ['page-map', { dataset: {} }],
        ['map-live-title', { textContent: '' }],
        ['btn-route-photo', { hidden: true }]
    ]);
    const context = vm.createContext({
        btnStart: { classList: { toggle() {} } },
        lblStart: { textContent: '' },
        icoStart: { textContent: '' },
        mapPanelSyncActions() {},
        mapPanelSetExpanded(expanded) { calls.push(['panel', expanded]); },
        $: id => elements.get(id)
    });
    const start = recordingSource.indexOf('function setBtnState(s) {');
    const end = recordingSource.indexOf('\nfunction autoPauseMovementThreshold', start);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.testSetBtnState = setBtnState;`,
        context
    );

    context.testSetBtnState('paused');
    context.testSetBtnState('auto-paused');

    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['panel', true], ['panel', true]]);
});

function holdButtonHarness() {
    const listeners = new Map();
    const classes = new Set();
    const timers = new Map();
    let timerId = 0;
    let clicks = 0;
    const button = {
        disabled: false,
        addEventListener(type, listener) {
            const typeListeners = listeners.get(type) || [];
            typeListeners.push(listener);
            listeners.set(type, typeListeners);
        },
        setPointerCapture() {},
        classList: {
            add(name) { classes.add(name); },
            remove(name) { classes.delete(name); }
        },
        click() { clicks++; },
        dispatch(type, event) {
            for (const listener of listeners.get(type) || []) listener(event);
        }
    };
    const context = vm.createContext({
        window: {
            setTimeout(callback, delay) {
                const id = ++timerId;
                timers.set(id, { callback, delay });
                return id;
            },
            clearTimeout(id) { timers.delete(id); }
        }
    });
    const start = recordingSource.indexOf('const MAP_RECORDING_HOLD_MS = 1000;');
    const end = recordingSource.indexOf('\nconst LAST_RECORDING_ACTIVITY_TYPE_KEY', start);
    vm.runInContext(
        `${recordingSource.slice(start, end)}\nglobalThis.testBindMapRecordingHold = bindMapRecordingHold;`,
        context
    );
    context.testBindMapRecordingHold(button);
    return { button, classes, timers, clicks: () => clicks };
}

test('map hold buttons tolerate normal finger drift but cancel an intentional drag', () => {
    const tolerantHold = holdButtonHarness();
    tolerantHold.button.dispatch('pointerdown', {
        isPrimary: true, button: 0, pointerId: 1, clientX: 100, clientY: 100
    });
    tolerantHold.button.dispatch('pointermove', {
        pointerId: 1, clientX: 120, clientY: 100
    });
    assert.equal(tolerantHold.timers.size, 1);
    const hold = Array.from(tolerantHold.timers.values())[0];
    hold.callback();
    assert.equal(tolerantHold.clicks(), 1);

    const cancelledHold = holdButtonHarness();
    cancelledHold.button.dispatch('pointerdown', {
        isPrimary: true, button: 0, pointerId: 2, clientX: 100, clientY: 100
    });
    cancelledHold.button.dispatch('pointermove', {
        pointerId: 2, clientX: 140, clientY: 100
    });
    assert.equal(cancelledHold.timers.size, 0);
    assert.equal(cancelledHold.classes.has('is-holding'), false);
    assert.equal(cancelledHold.clicks(), 0);
});
