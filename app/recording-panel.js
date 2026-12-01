'use strict';

const RECORDING_PANEL_KEY = 'mtb_pro_recording_panel_v1';
const RECORDING_PANEL_VISIBLE_KEY = 'mtb_pro_recording_panel_visible_v1';
const RECORDING_PANEL_SCHEMA_KEY = 'mtb_pro_recording_panel_schema';
const RECORDING_PANEL_SCHEMA_VERSION = '6';
const RECORDING_PANEL_PREVIOUS_ORDER = ['map-heart-rate', 'map-cadence', 'avg-speed'];
const RECORDING_PANEL_DEFAULT_ORDER = ['map-heart-rate', 'avg-speed', 'map-cadence'];
const RECORDING_PANEL_METRICS = [
    { id: 'elev', label: 'Desnivel positivo', area: 'summary' },
    { id: 'map-distance', label: 'Distancia', area: 'summary' },
    { id: 'speed', label: 'Velocidad actual', area: 'summary' },
    { id: 'moving', label: 'Tiempo en movimiento', area: 'summary' },
    { id: 'map-heart-rate', label: 'Pulsaciones', area: 'panel', sensor: 'hr' },
    { id: 'avg-speed', label: 'Velocidad media', area: 'panel' },
    { id: 'map-cadence', label: 'Cadencia', area: 'panel', sensor: 'cadence' }
];
const RECORDING_PANEL_NEW_METRICS = ['elev', 'map-distance', 'speed', 'moving', 'avg-speed'];
let recordingPanelPreferences = RECORDING_PANEL_METRICS.map(metric => metric.id);

function normalizeRecordingPanelPreferences(value) {
    const allowed = new Set(RECORDING_PANEL_METRICS.map(metric => metric.id));
    const result = Array.isArray(value) ? value.filter((id, index) => allowed.has(id) && value.indexOf(id) === index) : [];
    RECORDING_PANEL_METRICS.forEach(metric => {
        if (!result.includes(metric.id)) result.push(metric.id);
    });
    return result;
}

function recordingPanelMetricElement(metric) {
    return document.querySelector(`[data-metric="${metric.id}"]`);
}

function recordingPanelMigrateDefaultOrder(schema) {
    if (Number(schema) >= Number(RECORDING_PANEL_SCHEMA_VERSION)) return;
    const panelMetrics = new Set(RECORDING_PANEL_PREVIOUS_ORDER);
    const positions = recordingPanelPreferences
        .map((id, index) => panelMetrics.has(id) ? index : -1)
        .filter(index => index >= 0);
    const previousOrder = positions.map(index => recordingPanelPreferences[index]);
    if (previousOrder.join('|') !== RECORDING_PANEL_PREVIOUS_ORDER.join('|')) return;
    positions.forEach((position, index) => {
        recordingPanelPreferences[position] = RECORDING_PANEL_DEFAULT_ORDER[index];
    });
}

function recordingPanelGridColumns(count) {
    return Math.max(1, Math.min(3, count));
}

function applyRecordingPanelPreferences() {
    const bar = document.querySelector('.metrics-bar');
    const summary = document.querySelector('.map-live-metrics');
    const panelContent = document.querySelector('.map-bottom-panel-content');
    const counts = { summary: 0, panel: 0 };
    RECORDING_PANEL_METRICS.forEach(metric => {
        const element = recordingPanelMetricElement(metric);
        if (!element) return;
        const visible = element.dataset.metricVisible !== 'false';
        element.hidden = !visible;
        element.style.order = String(recordingPanelPreferences.indexOf(metric.id));
        element.setAttribute('aria-hidden', String(!visible));
        element.tabIndex = visible ? 0 : -1;
        if (visible) counts[metric.area]++;
    });
    if (summary) {
        summary.style.setProperty('--map-live-metric-columns', String(Math.max(1, counts.summary)));
    }
    if (panelContent) panelContent.classList.toggle('recording-panel-no-metrics', counts.panel === 0);
    if (bar) {
        bar.style.setProperty('--recording-metric-columns', String(recordingPanelGridColumns(counts.panel)));
        bar.style.setProperty('--recording-metric-max-width', `${Math.max(1, counts.panel) * 140}px`);
        bar.hidden = counts.panel === 0;
    }
}

function applyRecordingPanelCloudPreferences(order, visible) {
    recordingPanelPreferences = normalizeRecordingPanelPreferences(order);
    const visibleIds = new Set(Array.isArray(visible)
        ? visible
        : RECORDING_PANEL_METRICS.map(metric => metric.id));
    if (!RECORDING_PANEL_METRICS.some(metric => visibleIds.has(metric.id))) {
        RECORDING_PANEL_METRICS.forEach(metric => visibleIds.add(metric.id));
    }
    RECORDING_PANEL_METRICS.forEach(metric => {
        const element = recordingPanelMetricElement(metric);
        if (element) element.dataset.metricVisible = String(visibleIds.has(metric.id));
    });
    applyRecordingPanelPreferences();
    renderRecordingPanelSettings();
}

function saveRecordingPanelPreferences() {
    try { localStorage.setItem(RECORDING_PANEL_KEY, JSON.stringify(recordingPanelPreferences)); }
    catch (error) { console.warn('No se pudo guardar el orden de las métricas:', error); }
    if (typeof queueCloudPreferencesSync === 'function') queueCloudPreferencesSync();
}

function saveRecordingPanelVisibility() {
    const visible = RECORDING_PANEL_METRICS
        .filter(metric => recordingPanelMetricElement(metric)?.dataset.metricVisible !== 'false')
        .map(metric => metric.id);
    try { localStorage.setItem(RECORDING_PANEL_VISIBLE_KEY, JSON.stringify(visible)); }
    catch (error) { console.warn('No se pudo guardar la visibilidad de las métricas:', error); }
    if (typeof queueCloudPreferencesSync === 'function') queueCloudPreferencesSync();
}

function renderRecordingPanelSettings() {
    const container = $('recording-metric-config');
    if (!container) return;
    container.replaceChildren();
    [
        { area: 'summary', title: 'Resumen superior' },
        { area: 'panel', title: 'Panel inferior' }
    ].forEach(group => {
        const heading = document.createElement('h3');
        heading.className = 'recording-metric-group-title';
        heading.textContent = group.title;
        container.appendChild(heading);
        const groupOrder = recordingPanelPreferences.filter(id =>
            RECORDING_PANEL_METRICS.some(metric => metric.id === id && metric.area === group.area)
        );
        groupOrder.forEach(id => {
            const metric = RECORDING_PANEL_METRICS.find(item => item.id === id);
            const row = document.createElement('div');
            row.className = 'recording-metric-row';
            const label = document.createElement('label');
            label.className = 'recording-metric-choice';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = recordingPanelMetricElement(metric)?.dataset.metricVisible !== 'false';
            checkbox.dataset.metricVisible = metric.id;
            label.append(checkbox, document.createTextNode(metric.label));
            if (metric.sensor) {
                const note = document.createElement('small');
                note.className = 'recording-metric-sensor-note';
                note.textContent = 'Requiere sensor activado';
                label.appendChild(note);
            }
            const controls = document.createElement('span');
            controls.className = 'recording-metric-order';
            const index = groupOrder.indexOf(metric.id);
            [['up', 'Subir'], ['down', 'Bajar']].forEach(([direction, labelText]) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn-small secondary';
                button.dataset.metricMove = direction;
                button.dataset.metric = metric.id;
                button.textContent = direction === 'up' ? '↑' : '↓';
                button.setAttribute('aria-label', `${labelText} ${metric.label}`);
                button.disabled = direction === 'up' ? index === 0 : index === groupOrder.length - 1;
                controls.appendChild(button);
            });
            row.append(label, controls);
            container.appendChild(row);
        });
    });
}

function initRecordingPanelSettings() {
    try { recordingPanelPreferences = normalizeRecordingPanelPreferences(JSON.parse(localStorage.getItem(RECORDING_PANEL_KEY) || 'null')); }
    catch (error) { recordingPanelPreferences = normalizeRecordingPanelPreferences(null); }
    let schema = null;
    try { schema = localStorage.getItem(RECORDING_PANEL_SCHEMA_KEY); }
    catch (error) { console.warn('No se pudo leer la versión de las métricas:', error); }
    recordingPanelMigrateDefaultOrder(schema);
    let visibleMetrics = new Set(RECORDING_PANEL_METRICS
        .filter(metric => recordingPanelMetricElement(metric)?.dataset.defaultVisible !== 'false')
        .map(metric => metric.id));
    try {
        const saved = JSON.parse(localStorage.getItem(RECORDING_PANEL_VISIBLE_KEY) || 'null');
        if (Array.isArray(saved)) {
            visibleMetrics = new Set(saved);
            if (schema === '1') visibleMetrics.add('map-cadence');
            if (schema === '4') {
                visibleMetrics.add('map-heart-rate');
                visibleMetrics.add('map-cadence');
            }
            if (schema === '5') {
                visibleMetrics.add('map-heart-rate');
                visibleMetrics.add('map-cadence');
            }
            if (schema !== '3' && schema !== '4' && schema !== '5' && schema !== RECORDING_PANEL_SCHEMA_VERSION) {
                RECORDING_PANEL_NEW_METRICS.forEach(id => visibleMetrics.add(id));
            }
        }
    } catch (error) {}
    if (!RECORDING_PANEL_METRICS.some(metric => visibleMetrics.has(metric.id))) {
        visibleMetrics = new Set(RECORDING_PANEL_METRICS
            .filter(metric => recordingPanelMetricElement(metric)?.dataset.defaultVisible !== 'false')
            .map(metric => metric.id));
    }
    RECORDING_PANEL_METRICS.forEach(metric => {
        const element = recordingPanelMetricElement(metric);
        if (element) element.dataset.metricVisible = String(visibleMetrics.has(metric.id));
    });
    try {
        localStorage.setItem(RECORDING_PANEL_SCHEMA_KEY, RECORDING_PANEL_SCHEMA_VERSION);
        localStorage.setItem(RECORDING_PANEL_KEY, JSON.stringify(recordingPanelPreferences));
        localStorage.setItem(RECORDING_PANEL_VISIBLE_KEY, JSON.stringify(RECORDING_PANEL_METRICS
            .filter(metric => recordingPanelMetricElement(metric)?.dataset.metricVisible !== 'false')
            .map(metric => metric.id)));
    } catch (error) {}
    renderRecordingPanelSettings();
    applyRecordingPanelPreferences();
    ['hr', 'cadence', 'power'].forEach(type => {
        const toggle = document.getElementById(`sensor-${type}-enabled`);
        if (toggle && !toggle.dataset.recordingPanelBound) {
            toggle.dataset.recordingPanelBound = 'true';
            toggle.addEventListener('change', applyRecordingPanelPreferences);
        }
    });
    const container = $('recording-metric-config');
    if (!container || container.dataset.initialized) return;
    container.dataset.initialized = 'true';
    container.addEventListener('change', event => {
        const checkbox = event.target.closest('[data-metric-visible]');
        if (!checkbox) return;
        const hasVisibleMetric = RECORDING_PANEL_METRICS.some(metric => {
            const selected = metric.id === checkbox.dataset.metricVisible
                ? checkbox.checked
                : recordingPanelMetricElement(metric)?.dataset.metricVisible !== 'false';
            return selected;
        });
        if (!hasVisibleMetric) {
            checkbox.checked = true;
            toast('Mantén al menos una medición visible en la ruta.');
            return;
        }
        const metric = RECORDING_PANEL_METRICS.find(item => item.id === checkbox.dataset.metricVisible);
        const element = metric && recordingPanelMetricElement(metric);
        if (element) element.dataset.metricVisible = String(checkbox.checked);
        saveRecordingPanelVisibility();
        applyRecordingPanelPreferences();
    });
    container.addEventListener('click', event => {
        const button = event.target.closest('[data-metric-move]');
        if (!button) return;
        const metric = RECORDING_PANEL_METRICS.find(item => item.id === button.dataset.metric);
        if (!metric) return;
        const groupOrder = recordingPanelPreferences.filter(id =>
            RECORDING_PANEL_METRICS.some(item => item.id === id && item.area === metric.area)
        );
        const groupIndex = groupOrder.indexOf(metric.id);
        const targetId = groupOrder[groupIndex + (button.dataset.metricMove === 'up' ? -1 : 1)];
        if (!targetId) return;
        const from = recordingPanelPreferences.indexOf(button.dataset.metric);
        const to = recordingPanelPreferences.indexOf(targetId);
        if (from < 0 || to < 0) return;
        [recordingPanelPreferences[from], recordingPanelPreferences[to]] = [recordingPanelPreferences[to], recordingPanelPreferences[from]];
        saveRecordingPanelPreferences();
        applyRecordingPanelPreferences();
        renderRecordingPanelSettings();
    });
}

function recordingPanelUpdateHeartRateZone() {
    const metric = document.querySelector('.m-box[data-metric="map-heart-rate"]');
    const heartRate = Number($('m-hr')?.textContent);
    const heartRateMax = typeof statsHeartRateMax === 'number' ? statsHeartRateMax : null;
    const zones = typeof STATS_HR_ZONES !== 'undefined' ? STATS_HR_ZONES : [];
    const zoneIndex = Number.isFinite(heartRate) && Number.isFinite(heartRateMax) && heartRateMax > 0
        ? zones.findIndex(zone => heartRate / heartRateMax >= zone.min && heartRate / heartRateMax < zone.max)
        : -1;
    const zone = zoneIndex >= 0 ? zones[zoneIndex] : null;
    if (metric) {
        if (zone) {
            metric.dataset.hrZone = zone.label;
            metric.style.setProperty('--recording-hr-zone-color', zone.color);
            metric.setAttribute('aria-label', `Pulsaciones: ${heartRate} ppm, ${zone.label}`);
        } else {
            delete metric.dataset.hrZone;
            metric.style.removeProperty('--recording-hr-zone-color');
            metric.setAttribute('aria-label', `Pulsaciones: ${$('m-hr')?.textContent || '--'} ppm`);
        }
    }
    const cockpitValue = document.getElementById('cockpit-heart-rate');
    if (cockpitValue) cockpitValue.style.color = zone ? zone.color : '';
}
