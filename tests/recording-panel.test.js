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
        ['map-total-time', makeElement()],
        ['map-heart-rate', makeElement()],
        ['map-cadence', makeElement()],
        ['map-power', makeElement()],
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

test('recording metrics hide inactive sensors and resize the grid', () => {
    const { context, metrics, sensors, summary, bar } = recordingPanelContext();
    context.applyRecordingPanelPreferences();

    assert.equal(metrics.get('map-cadence').hidden, true);
    assert.equal(metrics.get('map-power').hidden, false);
    assert.equal(summary.properties['--map-live-metric-columns'], '4');
    assert.equal(bar.properties['--recording-metric-columns'], '3');

    sensors.get('sensor-power-enabled').checked = false;
    sensors.get('sensor-hr-enabled').checked = false;
    context.applyRecordingPanelPreferences();
    assert.equal(metrics.get('map-power').hidden, true);
    assert.equal(bar.properties['--recording-metric-columns'], '2');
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
