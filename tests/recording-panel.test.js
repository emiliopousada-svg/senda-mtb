'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'recording-panel.js'), 'utf8');

function makeElement(dataset = {}) {
    const attributes = {};
    const properties = {};
    return {
        dataset: { ...dataset },
        style: {
            setProperty(name, value) { properties[name] = value; },
            removeProperty(name) { delete properties[name]; },
            getPropertyValue(name) { return properties[name] || ''; }
        },
        setAttribute(name, value) { attributes[name] = value; },
        getAttribute(name) { return attributes[name] || ''; },
        attributes,
        properties,
        hidden: false
    };
}

function recordingPanelContext() {
    const metrics = new Map([
        ['elev', makeElement()],
        ['map-distance', makeElement()],
        ['speed', makeElement()],
        ['moving', makeElement()],
        ['map-heart-rate', makeElement()],
        ['map-cadence', makeElement()],
        ['avg-speed', makeElement()]
    ]);
    const sensors = new Map([
        ['sensor-hr-enabled', { checked: true }],
        ['sensor-cadence-enabled', { checked: false }],
        ['sensor-power-enabled', { checked: true }]
    ]);
    const summary = makeElement();
    const bar = makeElement();
    const hrValue = { textContent: '160' };
    const cockpitValue = makeElement();
    const context = vm.createContext({
        document: {
            querySelector(selector) {
                if (selector === '.metrics-bar') return bar;
                if (selector === '.map-live-metrics') return summary;
                if (selector === '.m-box[data-metric="map-heart-rate"]') return metrics.get('map-heart-rate');
                const match = selector.match(/^\[data-metric="(.+)"\]$/);
                return match ? metrics.get(match[1]) || null : null;
            },
            getElementById(id) {
                if (id === 'cockpit-heart-rate') return cockpitValue;
                return sensors.get(id) || null;
            }
        },
        $: id => id === 'm-hr' ? hrValue : null,
        statsHeartRateMax: 200,
        STATS_HR_ZONES: [
            { label: 'Z1', min: 0.5, max: 0.6, color: '#4fc3f7' },
            { label: 'Z2', min: 0.6, max: 0.7, color: '#66bb6a' },
            { label: 'Z3', min: 0.7, max: 0.8, color: '#ffca28' },
            { label: 'Z4', min: 0.8, max: 0.9, color: '#ff7043' },
            { label: 'Z5', min: 0.9, max: Infinity, color: '#ef5350' }
        ]
    });
    vm.runInContext(source, context);
    return { context, metrics, sensors, summary, bar, hrValue, cockpitValue };
}

test('recording metrics keep sensor placeholders visible and center average speed', () => {
    const { context, metrics, sensors, summary, bar } = recordingPanelContext();
    context.applyRecordingPanelPreferences();

    assert.equal(metrics.get('map-cadence').hidden, false);
    assert.equal(metrics.get('map-heart-rate').hidden, false);
    assert.equal(summary.properties['--map-live-metric-columns'], '4');
    assert.equal(bar.properties['--recording-metric-columns'], '3');
    assert.equal(bar.properties['--recording-metric-max-width'], '420px');
    assert.equal(metrics.get('map-heart-rate').style.order, '4');
    assert.equal(metrics.get('avg-speed').style.order, '5');
    assert.equal(metrics.get('map-cadence').style.order, '6');

    sensors.get('sensor-power-enabled').checked = false;
    sensors.get('sensor-hr-enabled').checked = false;
    context.applyRecordingPanelPreferences();
    assert.equal(metrics.get('avg-speed').hidden, false);
    assert.equal(metrics.get('map-heart-rate').hidden, false);
    assert.equal(bar.properties['--recording-metric-columns'], '3');

    assert.equal(metrics.get('map-cadence').hidden, false);
});

test('recording heart rate uses the configured zone color and returns to neutral without a zone', () => {
    const { context, metrics, hrValue, cockpitValue } = recordingPanelContext();
    const metric = metrics.get('map-heart-rate');
    context.recordingPanelUpdateHeartRateZone();

    assert.equal(metric.dataset.hrZone, 'Z4');
    assert.equal(metric.properties['--recording-hr-zone-color'], '#ff7043');
    assert.equal(metric.getAttribute('aria-label'), 'Pulsaciones: 160 ppm, Z4');
    assert.equal(cockpitValue.style.color, '#ff7043');

    context.statsHeartRateMax = null;
    hrValue.textContent = '--';
    context.recordingPanelUpdateHeartRateZone();
    assert.equal(metric.dataset.hrZone, undefined);
    assert.equal(metric.properties['--recording-hr-zone-color'], undefined);
    assert.equal(cockpitValue.style.color, '');
});

test('recording panel schema 3 migration preserves a user-hidden selection', () => {
    const values = new Map([
        ['mtb_pro_recording_panel_v1', JSON.stringify(['speed'])],
        ['mtb_pro_recording_panel_visible_v1', JSON.stringify(['speed'])],
        ['mtb_pro_recording_panel_schema', '3']
    ]);
    const metricIds = [
        'elev', 'map-distance', 'speed', 'moving',
        'map-heart-rate', 'map-cadence', 'avg-speed'
    ];
    const metrics = new Map(metricIds.map(id => [id, makeElement()]));
    const sensors = new Map(['hr', 'cadence', 'power'].map(type => [
        `sensor-${type}-enabled`,
        { checked: true, dataset: {}, addEventListener() {} }
    ]));
    const settings = { dataset: {}, addEventListener() {} };
    const context = vm.createContext({
        localStorage: {
            getItem(key) { return values.get(key) || null; },
            setItem(key, value) { values.set(key, String(value)); }
        },
        document: {
            querySelector(selector) {
                const match = selector.match(/^\[data-metric="(.+)"\]$/);
                return match ? metrics.get(match[1]) || null : null;
            },
            getElementById(id) { return sensors.get(id) || null; }
        },
        $: id => id === 'recording-metric-config' ? settings : null
    });
    vm.runInContext(source, context);
    context.renderRecordingPanelSettings = () => {};
    context.applyRecordingPanelPreferences = () => {};

    context.initRecordingPanelSettings();

    assert.equal(values.get('mtb_pro_recording_panel_schema'), '6');
    assert.deepEqual(JSON.parse(values.get('mtb_pro_recording_panel_visible_v1')), ['speed']);
    assert.equal(metrics.get('speed').dataset.metricVisible, 'true');
    assert.equal(metrics.get('map-heart-rate').dataset.metricVisible, 'false');
});

test('recording panel schema 4 migration restores heart rate and cadence to visible metrics', () => {
    const values = new Map([
        ['mtb_pro_recording_panel_visible_v1', JSON.stringify(['speed', 'avg-speed'])],
        ['mtb_pro_recording_panel_schema', '4']
    ]);
    const metricIds = [
        'elev', 'map-distance', 'speed', 'moving',
        'map-heart-rate', 'map-cadence', 'avg-speed'
    ];
    const metrics = new Map(metricIds.map(id => [id, makeElement()]));
    const sensors = new Map(['hr', 'cadence', 'power'].map(type => [
        `sensor-${type}-enabled`,
        { checked: true, dataset: {}, addEventListener() {} }
    ]));
    const settings = { dataset: {}, addEventListener() {} };
    const context = vm.createContext({
        localStorage: {
            getItem(key) { return values.get(key) || null; },
            setItem(key, value) { values.set(key, String(value)); }
        },
        document: {
            querySelector(selector) {
                const match = selector.match(/^\[data-metric="(.+)"\]$/);
                return match ? metrics.get(match[1]) || null : null;
            },
            getElementById(id) { return sensors.get(id) || null; }
        },
        $: id => id === 'recording-metric-config' ? settings : null
    });
    vm.runInContext(source, context);
    context.renderRecordingPanelSettings = () => {};

    context.initRecordingPanelSettings();

    assert.equal(values.get('mtb_pro_recording_panel_schema'), '6');
    assert.equal(metrics.get('map-heart-rate').dataset.metricVisible, 'true');
    assert.equal(metrics.get('map-cadence').dataset.metricVisible, 'true');
    assert.equal(metrics.get('map-heart-rate').hidden, false);
    assert.equal(metrics.get('map-cadence').hidden, false);
});

test('recording panel schema 5 migration enables sensors and centers average speed', () => {
    const values = new Map([
        ['mtb_pro_recording_panel_v1', JSON.stringify([
            'elev', 'map-distance', 'speed', 'moving',
            'map-heart-rate', 'map-cadence', 'avg-speed'
        ])],
        ['mtb_pro_recording_panel_visible_v1', JSON.stringify(['elev', 'avg-speed'])],
        ['mtb_pro_recording_panel_schema', '5']
    ]);
    const metricIds = [
        'elev', 'map-distance', 'speed', 'moving',
        'map-heart-rate', 'map-cadence', 'avg-speed'
    ];
    const metrics = new Map(metricIds.map(id => [id, makeElement()]));
    const settings = { dataset: {}, addEventListener() {} };
    const context = vm.createContext({
        localStorage: {
            getItem(key) { return values.get(key) || null; },
            setItem(key, value) { values.set(key, String(value)); }
        },
        document: {
            querySelector(selector) {
                const match = selector.match(/^\[data-metric="(.+)"\]$/);
                return match ? metrics.get(match[1]) || null : null;
            },
            getElementById() { return null; }
        },
        $: id => id === 'recording-metric-config' ? settings : null,
        console
    });
    vm.runInContext(source, context);
    context.renderRecordingPanelSettings = () => {};

    context.initRecordingPanelSettings();

    assert.deepEqual(JSON.parse(values.get('mtb_pro_recording_panel_v1')), [
        'elev', 'map-distance', 'speed', 'moving',
        'map-heart-rate', 'avg-speed', 'map-cadence'
    ]);
    assert.deepEqual(JSON.parse(values.get('mtb_pro_recording_panel_visible_v1')), [
        'elev', 'map-heart-rate', 'avg-speed', 'map-cadence'
    ]);
    assert.equal(values.get('mtb_pro_recording_panel_schema'), '6');
});
