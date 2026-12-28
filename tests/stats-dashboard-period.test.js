'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const MTBElevationCorrection = require('../app/elevation-correction.js');

const statsSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'stats.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('statistics show an empty state when the selected period has no rides', () => {
    const start = statsSource.indexOf('function refreshStats() {');
    const end = statsSource.indexOf('\nfunction setStatsPeriod(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    let rides = [];
    const emptyState = { hidden: true };
    const context = vm.createContext({
        currentPage: 1,
        statsPeriod: 'weekly',
        statsNeedsRefresh: true,
        $: id => id === 'stats-empty-state' ? emptyState : null,
        statsRangeRides: () => rides,
        statsAnalyzeRoute: route => route,
        statsAggregate: () => ({}),
        statsRenderSummary() {},
        statsRenderMtb() {},
        statsRenderOverviewCharts() {},
        statsRenderComparisons() {},
        statsRenderEvolutionSummary() {},
        statsRenderEvolutionChart() {},
        statsRenderRecords() {},
        statsRenderDashboard() {}
    });
    vm.runInContext(statsSource.slice(start, end), context);

    context.refreshStats();
    assert.equal(emptyState.hidden, false);

    rides = [{}];
    context.refreshStats();
    assert.equal(emptyState.hidden, true);
});

test('weekly goal editor validates, stores, synchronizes, and rerenders the goal', async () => {
    const start = statsSource.indexOf('async function statsEditWeeklyGoal() {');
    const end = statsSource.indexOf('\nfunction statsRenderDashboard(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const values = new Map();
    const responses = ['45', '2', null];
    let syncCount = 0;
    let renderCount = 0;
    const context = vm.createContext({
        localStorage: {
            getItem: key => values.get(key) || null,
            setItem: (key, value) => values.set(key, String(value))
        },
        modal: async () => responses.shift(),
        queueCloudPreferencesSync: () => { syncCount += 1; },
        statsRenderDashboard: () => { renderCount += 1; },
        toast() {},
        console
    });
    vm.runInContext(statsSource.slice(start, end), context);

    assert.equal(await context.statsEditWeeklyGoal(), true);
    assert.equal(values.get('mtb_pro_weekly_goal_km'), '45');
    assert.equal(syncCount, 1);
    assert.equal(renderCount, 1);
    assert.equal(await context.statsEditWeeklyGoal(), false);
    assert.equal(syncCount, 1);
    assert.equal(await context.statsEditWeeklyGoal(), false);
    assert.equal(syncCount, 1);
});

test('mobile navigation and offline planner use clear Spanish labels', () => {
    assert.match(indexSource, /<span>Estadísticas<\/span>/);
    assert.doesNotMatch(indexSource, /<span>Stats<\/span>/);
    assert.match(indexSource, /Planificar ruta offline/);
    assert.match(indexSource, /grafo regional descargado/);
});

test('legacy personal heart-rate maximum is session-only on web and can be reset to the age estimate', async () => {
    const start = statsSource.indexOf('let statsWeightKg = null;');
    const end = statsSource.indexOf('\nfunction statsApplyAccountProfile(', start);
    const values = new Map([
        ['mtb_pro_stats_age', '34'],
        ['mtb_pro_stats_hr_max', '203'],
        ['mtb_pro_stats_hr_max_custom', '1']
    ]);
    const elements = new Map([
        ['stats-weight', { textContent: '' }],
        ['stats-age', { textContent: '' }],
        ['stats-hr-max-config', { value: '' }],
        ['stats-power-ftp', { value: '', placeholder: '' }]
    ]);
    const context = vm.createContext({
        $: id => elements.get(id),
        window: {},
        statsHeartRatePreferenceGeneration: 0,
        statsAnalysisCache: new WeakMap(),
        localStorage: {
            getItem(key) { return values.has(key) ? values.get(key) : null; },
            setItem(key, value) { values.set(key, String(value)); },
            removeItem(key) { values.delete(key); }
        },
        console: { warn() {} },
        toast() {},
        refreshStats() {},
        queueCloudPreferencesSync() {}
    });
    vm.runInContext(statsSource.slice(start, end), context);

    context.statsLoadPreferences();
    await vm.runInContext('statsHeartRateStorageReady', context);
    assert.equal(vm.runInContext('statsHeartRateMax', context), 203);
    assert.equal(values.has('mtb_pro_stats_hr_max'), false);
    assert.equal(values.has('mtb_pro_stats_hr_max_custom'), false);
    elements.get('stats-hr-max-config').value = '205';
    context.statsSaveHeartRateMax();
    assert.equal(vm.runInContext('statsHeartRateMax', context), 205);
    assert.equal(values.has('mtb_pro_stats_hr_max'), false);
    assert.equal(values.has('mtb_pro_stats_hr_max_custom'), false);

    vm.runInContext('statsAge = 35', context);
    context.statsSavePreferences(true, false);
    assert.equal(vm.runInContext('statsHeartRateMax', context), 205);

    elements.get('stats-hr-max-config').value = '';
    context.statsSaveHeartRateMax();
    assert.equal(vm.runInContext('statsHeartRateMax', context), 185);
    assert.equal(values.has('mtb_pro_stats_hr_max'), false);
    assert.equal(values.has('mtb_pro_stats_hr_max_custom'), false);
});

test('native personal heart-rate maximum migrates to secure storage and never enters local preferences', async () => {
    const start = statsSource.indexOf('let statsWeightKg = null;');
    const end = statsSource.indexOf('\nfunction statsApplyAccountProfile(', start);
    const values = new Map([
        ['mtb_pro_stats_age', '34'],
        ['mtb_pro_stats_hr_max', '203'],
        ['mtb_pro_stats_hr_max_custom', '1']
    ]);
    const secureValues = new Map();
    const warnings = [];
    const elements = new Map([
        ['stats-weight', { textContent: '' }],
        ['stats-age', { textContent: '' }],
        ['stats-hr-max-config', { value: '' }],
        ['stats-power-ftp', { value: '', placeholder: '' }]
    ]);
    const context = vm.createContext({
        $: id => elements.get(id),
        statsHeartRatePreferenceGeneration: 0,
        statsAnalysisCache: new WeakMap(),
        window: {
            MTBNativeApp: {
                isNativePlatform: () => true,
                async getSecureItem(key) { return secureValues.get(key) || null; },
                async setSecureItem(key, value) { secureValues.set(key, value); },
                async removeSecureItem(key) { secureValues.delete(key); }
            }
        },
        localStorage: {
            getItem(key) { return values.has(key) ? values.get(key) : null; },
            setItem(key, value) { values.set(key, String(value)); },
            removeItem(key) { values.delete(key); }
        },
        console: { warn(...args) { warnings.push(args.map(String).join(' ')); } },
        toast() {},
        refreshStats() {},
        queueCloudPreferencesSync() {}
    });
    vm.runInContext(statsSource.slice(start, end), context);

    assert.equal(vm.runInContext('Boolean(statsNativeSecureStorage())', context), true);
    context.statsLoadPreferences();
    await vm.runInContext('statsHeartRateStorageReady', context);
    assert.equal(secureValues.get('statsHeartRateMax'), '203', warnings.join('; '));
    assert.equal(values.has('mtb_pro_stats_hr_max'), false);
    assert.equal(values.has('mtb_pro_stats_hr_max_custom'), false);

    elements.get('stats-hr-max-config').value = '205';
    context.statsSaveHeartRateMax();
    await Promise.resolve();
    assert.equal(secureValues.get('statsHeartRateMax'), '205');
    assert.equal(values.has('mtb_pro_stats_hr_max'), false);
    assert.equal(values.has('mtb_pro_stats_hr_max_custom'), false);
});

test('native heart-rate maximum preserves legacy values when secure migration fails', async () => {
    for (const failure of ['read', 'write']) {
        const start = statsSource.indexOf('let statsWeightKg = null;');
        const end = statsSource.indexOf('\nfunction statsApplyAccountProfile(', start);
        const values = new Map([
            ['mtb_pro_stats_age', '34'],
            ['mtb_pro_stats_hr_max', '203'],
            ['mtb_pro_stats_hr_max_custom', '1']
        ]);
        const warnings = [];
        const elements = new Map([
            ['stats-weight', { textContent: '' }],
            ['stats-age', { textContent: '' }],
            ['stats-hr-max-config', { value: '' }],
            ['stats-power-ftp', { value: '', placeholder: '' }]
        ]);
        const context = vm.createContext({
            $: id => elements.get(id),
            statsHeartRatePreferenceGeneration: 0,
            statsAnalysisCache: new WeakMap(),
            window: {
                MTBNativeApp: {
                    isNativePlatform: () => true,
                    async getSecureItem() {
                        if (failure === 'read') throw new Error('SecureStorage read failed');
                        return null;
                    },
                    async setSecureItem() {
                        throw new Error('SecureStorage write failed');
                    },
                    async removeSecureItem() {}
                }
            },
            localStorage: {
                getItem(key) { return values.has(key) ? values.get(key) : null; },
                setItem(key, value) { values.set(key, String(value)); },
                removeItem(key) { values.delete(key); }
            },
            console: { warn(...args) { warnings.push(args.map(String).join(' ')); } },
            toast() {},
            refreshStats() {},
            queueCloudPreferencesSync() {}
        });

        vm.runInContext(statsSource.slice(start, end), context);
        context.statsLoadPreferences();
        await vm.runInContext('statsHeartRateStorageReady', context);

        assert.equal(values.get('mtb_pro_stats_hr_max'), '203', failure);
        assert.equal(values.get('mtb_pro_stats_hr_max_custom'), '1', failure);
        assert.equal(vm.runInContext('statsHeartRateMax', context), 203, failure);
        assert.ok(warnings.length > 0, failure);
    }
});

test('period comparisons show missing ascent and descent as unavailable', () => {
    const start = statsSource.indexOf('function statsRenderComparisons() {');
    const end = statsSource.indexOf('\nfunction statsRenderEvolutionSummary', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const makeElement = () => ({
        children: [],
        className: '',
        textContent: '',
        replaceChildren(...children) { this.children = children; },
        appendChild(child) { this.children.push(child); }
    });
    const container = makeElement();
    const summaries = {
        current: {
            distanceKm: 12, movingTimeSec: 3600, ascentM: 0, descentM: 0,
            ascentSampleCount: 0, descentSampleCount: 0,
            averageSpeed: 12, rideCount: 1, averageDuration: 3600, vam: null
        },
        previous: {
            distanceKm: 10, movingTimeSec: 3000, ascentM: 0, descentM: 0,
            ascentSampleCount: 0, descentSampleCount: 0,
            averageSpeed: 12, rideCount: 1, averageDuration: 3000, vam: null
        }
    };
    const context = vm.createContext({
        $: id => id === 'stats-comparisons' ? container : null,
        document: { createElement: makeElement },
        statsPreviousRanges: () => [{ label: 'Semana', current: [{ id: 'current' }], previous: [{ id: 'previous' }] }],
        statsMetricSummary: items => summaries[items[0].id],
        fmtDur: seconds => `${seconds}s`
    });
    vm.runInContext(statsSource.slice(start, end), context);
    context.statsRenderComparisons();

    const rows = container.children[0].children.slice(1).map(row => row.textContent);
    assert.ok(rows.includes('Desnivel positivo: Sin datos'));
    assert.ok(rows.includes('Desnivel negativo: Sin datos'));
    assert.ok(!rows.some(row => /Desnivel (positivo|negativo): 0 m/.test(row)));
});

test('period comparisons retain valid ascent and descent values and percentages', () => {
    const start = statsSource.indexOf('function statsRenderComparisons() {');
    const end = statsSource.indexOf('\nfunction statsRenderEvolutionSummary', start);
    const makeElement = () => ({
        children: [],
        className: '',
        textContent: '',
        replaceChildren(...children) { this.children = children; },
        appendChild(child) { this.children.push(child); }
    });
    const container = makeElement();
    const summaries = {
        current: {
            distanceKm: 12, movingTimeSec: 3600, ascentM: 600, descentM: 500,
            ascentSampleCount: 1, descentSampleCount: 1,
            averageSpeed: 12, rideCount: 1, averageDuration: 3600, vam: 600
        },
        previous: {
            distanceKm: 10, movingTimeSec: 3000, ascentM: 400, descentM: 250,
            ascentSampleCount: 1, descentSampleCount: 1,
            averageSpeed: 10, rideCount: 1, averageDuration: 3000, vam: 500
        }
    };
    const context = vm.createContext({
        $: id => id === 'stats-comparisons' ? container : null,
        document: { createElement: makeElement },
        statsPreviousRanges: () => [{ label: 'Semana', current: [{ id: 'current' }], previous: [{ id: 'previous' }] }],
        statsMetricSummary: items => summaries[items[0].id],
        fmtDur: seconds => `${seconds}s`
    });
    vm.runInContext(statsSource.slice(start, end), context);
    context.statsRenderComparisons();

    const rows = container.children[0].children.slice(1).map(row => row.textContent);
    assert.ok(rows.includes('Desnivel positivo: 600 m (+50%)'));
    assert.ok(rows.includes('Desnivel negativo: 500 m (+100%)'));
});

test('statistics evolution omits the route comparison block', () => {
    assert.doesNotMatch(indexSource, /stats-route-compare|Comparación de rutas/);
    assert.doesNotMatch(statsSource, /statsRouteComparisonChart|statsRenderRouteComparison/);
});

test('power-zone bars and totals keep measured and estimated power separate', () => {
    const start = statsSource.indexOf('function statsRenderPerformance(summary, analyses) {');
    const end = statsSource.indexOf('\nfunction statsRenderMtb(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const makeElement = () => ({
        children: [],
        attributes: {},
        className: '',
        textContent: '',
        append(...children) { this.children.push(...children); },
        appendChild(child) { this.children.push(child); },
        replaceChildren(...children) { this.children = children; },
        setAttribute(name, value) { this.attributes[name] = value; }
    });
    const elements = new Map([
        ['stats-hr-zones', makeElement()],
        ['stats-power-zones', makeElement()]
    ]);
    const text = new Map();
    const context = vm.createContext({
        $: id => elements.get(id),
        document: { createElement: makeElement },
        statsSetText(id, value) { text.set(id, value); },
        statsEffectiveFtpWatts: () => 200,
        statsPowerFtp: true,
        statsHeartRateMax: null,
        statsWeightKg: 70,
        STATS_DEFAULT_RIDER_WEIGHT_KG: 75,
        activityTypeForRoute: () => 'mtb',
        STATS_MET_VALUES: { mtb: 6.8 },
        STATS_MEASURED_POWER_CALORIE_MIN_COVERAGE: 0.8,
        STATS_MECHANICAL_KJ_TO_KCAL: 1,
        STATS_HR_ZONES: [],
        STATS_POWER_ZONES: [
            { label: 'Z1', min: 0, max: 0.55 },
            { label: 'Z2', min: 0.55, max: 0.75 }
        ],
        fmtDur: seconds => `${seconds}s`
    });
    vm.runInContext(statsSource.slice(start, end), context);
    context.statsRenderPerformance({
        averagePower: 200,
        powerZoneMeasuredSeconds: 60,
        estimatedPowerZoneMeasuredSeconds: 30,
        powerZoneSeconds: [40, 20],
        estimatedPowerZoneSeconds: [10, 20],
        unreliablePowerEstimateCount: 0
    }, [
        {
            route: { id: 'measured', activityType: 'mtb' },
            powerCount: 5,
            movingTimeSec: 3600,
            measuredPowerMovingSeconds: 2880,
            measuredPowerWorkKj: 120
        },
        {
            route: { id: 'partial', activityType: 'mtb' },
            powerCount: 0,
            movingTimeSec: 3600,
            measuredPowerMovingSeconds: 2879,
            measuredPowerWorkKj: 90
        },
        {
            route: { id: 'no-power', activityType: 'mtb' },
            powerCount: 0,
            estimatedPowerSeconds: 30,
            movingTimeSec: 3600,
            measuredPowerMovingSeconds: 0,
            measuredPowerWorkKj: 0
        }
    ]);

    const rows = elements.get('stats-power-zones').children;
    assert.equal(rows.length, 2);
    for (const [index, row] of rows.entries()) {
        const sourceRows = row.children[1].children;
        assert.deepEqual(sourceRows.map(source => source.children[0].textContent), ['Sensor', 'Estimada']);
        assert.deepEqual(
            sourceRows.map(source => source.children[1].attributes['aria-label']),
            index === 0
                ? ['Z1, Sensor: 40s', 'Z1, Estimada: 10s']
                : ['Z2, Sensor: 20s', 'Z2, Estimada: 20s']
        );
    }
    assert.deepEqual(
        rows.map(row => row.children[1].children.map(source => [
            source.children[1].value,
            source.children[1].max,
            source.children[2].textContent
        ])),
        [
            [[40, 60, '40s'], [10, 30, '10s']],
            [[20, 60, '20s'], [20, 30, '20s']]
        ]
    );
    assert.match(text.get('stats-power-zone-time'), /sensor: 60s; estimado: 30s/);
    assert.doesNotMatch(text.get('stats-power-zone-time'), /90s/);
    assert.equal(text.get('st-calories'), '≈1072 kcal');
    assert.equal(text.get('st-power-average'), '200 W (sensor en 1/3 salidas)');

    context.statsPowerFtp = null;
    context.statsWeightKg = null;
    context.statsEffectiveFtpWatts = () => 188;
    context.statsRenderPerformance({
        powerZoneMeasuredSeconds: 0,
        estimatedPowerZoneMeasuredSeconds: 0,
        powerZoneSeconds: [],
        estimatedPowerZoneSeconds: [],
        unreliablePowerEstimateCount: 0
    }, []);
    assert.equal(elements.get('stats-power-zones').children[0].children[0].children[1].textContent, '≈ ≤103 W');
    assert.match(text.get('stats-power-zone-time'), /FTP provisional ≈188 W.*peso por defecto 75 kg/);
});

test('route analysis cache can be invalidated after activity metadata changes', () => {
    const start = statsSource.indexOf('let statsAnalysisCache = new WeakMap();');
    const end = statsSource.indexOf('\nfunction statsAggregate(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    let analyses = 0;
    let analysisOptions = null;
    const context = vm.createContext({
        statsHeartRateMax: 190,
        statsPowerFtp: 250,
        statsWeightKg: 80,
        activityTypeForRoute: route => route.activityType,
        STATS_DEFAULT_RIDER_WEIGHT_KG: 75,
        STATS_BIKE_AND_EQUIPMENT_MASS_KG: 16,
        STATS_ESTIMATED_FTP_W_PER_KG: 2.5,
        STATS_ESTIMATED_POWER_MODEL: { crr: 0.014, cda: 0.5, efficiency: 0.97 },
        STATS_HR_ZONES: [],
        STATS_POWER_ZONES: [],
        MTBStatisticsEngine: {
            analyzeRoute(route, options) {
                analyses++;
                analysisOptions = options;
                return { activityType: route.activityType };
            }
        }
    });
    vm.runInContext(statsSource.slice(start, end), context);

    const route = { activityType: 'mtb' };
    assert.equal(context.statsAnalyzeRoute(route).activityType, 'mtb');
    assert.equal(analysisOptions.powerEstimate.massKg, 96);
    assert.equal(analysisOptions.ftpWatts, 250);
    route.activityType = 'road';
    assert.equal(context.statsAnalyzeRoute(route).activityType, 'mtb');
    context.statsInvalidateRouteAnalysis(route);
    assert.equal(context.statsAnalyzeRoute(route).activityType, 'road');
    assert.equal(analyses, 2);

    const hikingRoute = { activityType: 'hiking' };
    context.statsAnalyzeRoute(hikingRoute);
    assert.equal(analysisOptions.powerEstimate, null);
});

test('route analysis uses valid MDT05 elevation without changing GPS-derived metrics', () => {
    const start = statsSource.indexOf('let statsAnalysisCache = new WeakMap();');
    const end = statsSource.indexOf('\nfunction statsAggregate(', start);
    let analyses = 0;
    const context = vm.createContext({
        MTBElevationCorrection,
        statsHeartRateMax: 190,
        statsPowerFtp: 250,
        statsWeightKg: 80,
        activityTypeForRoute: route => route.activityType,
        STATS_DEFAULT_RIDER_WEIGHT_KG: 75,
        STATS_BIKE_AND_EQUIPMENT_MASS_KG: 16,
        STATS_ESTIMATED_FTP_W_PER_KG: 2.5,
        STATS_ESTIMATED_POWER_MODEL: { crr: 0.014, cda: 0.5, efficiency: 0.97 },
        STATS_HR_ZONES: [],
        STATS_POWER_ZONES: [],
        MTBStatisticsEngine: {
            analyzeRoute() {
                analyses++;
                return {
                    ascentM: 25,
                    descentM: 10,
                    ascentAvailable: true,
                    descentAvailable: false,
                    distanceKm: 8,
                    movingTimeSec: 3600,
                    profile: [[0, 100], [100, 125]]
                };
            }
        }
    });
    vm.runInContext(statsSource.slice(start, end), context);

    const route = { activityType: 'mtb' };
    const original = context.statsAnalyzeRoute(route);
    assert.equal(original.ascentM, 25);
    route.elevationCorrection = {
        version: 1,
        source: 'IGN MDT05',
        status: 'complete',
        sampleSpacingMeters: 10,
        sampleCount: 20,
        computedAt: '2026-12-06T12:00:00.000Z',
        ascentM: 250,
        descentM: 180
    };

    const corrected = context.statsAnalyzeRoute(route);
    assert.equal(corrected.ascentM, 250);
    assert.equal(corrected.descentM, 180);
    assert.equal(corrected.ascentAvailable, true);
    assert.equal(corrected.descentAvailable, true);
    assert.equal(corrected.distanceKm, 8);
    assert.equal(corrected.movingTimeSec, 3600);
    assert.deepEqual(JSON.parse(JSON.stringify(corrected.profile)), [[0, 100], [100, 125]]);
    assert.equal(context.statsAnalyzeRoute(route).ascentM, 250);
    assert.equal(analyses, 2);
});

test('sensor statistics are part of MTB performance and the sensor tab is removed', () => {
    const tabsStart = indexSource.indexOf('<nav class="stats-tabs"');
    const tabsEnd = indexSource.indexOf('</nav>', tabsStart);
    const performanceStart = indexSource.indexOf('<section class="stats-slide" aria-label="Rendimiento">');
    const nextSlide = indexSource.indexOf('<section class="stats-slide"', performanceStart + 1);
    assert.notEqual(tabsStart, -1);
    assert.notEqual(tabsEnd, -1);
    assert.notEqual(performanceStart, -1);
    assert.notEqual(nextSlide, -1);

    const tabs = indexSource.slice(tabsStart, tabsEnd);
    const performance = indexSource.slice(performanceStart, nextSlide);
    assert.doesNotMatch(tabs, /Sensores/);
    assert.equal((indexSource.match(/class="stats-slide" aria-label=/g) || []).length, 4);
    assert.match(performance, /id="stats-hr-zones"/);
    assert.match(performance, /id="stats-power-zones"/);
    assert.match(performance, /id="stats-profile-route"/);
    assert.match(performance, /no es una lectura de pulso/);
    assert.match(performance, /potencia del sensor tiene prioridad/);
    assert.match(performance, /FC máxima personal/);
    assert.doesNotMatch(performance, /id="stats-hr-max-config"[^>]*readonly/);
});

test('selecting an activity updates the profile, MTB charts and sensor summary to that activity', () => {
    const start = statsSource.indexOf('function statsRenderMtb(analyses) {');
    const end = statsSource.indexOf('\nfunction statsProfilePointText(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const elements = new Map();
    const text = new Map();
    const makeChart = () => ({ data: { labels: [], datasets: [{ data: [] }] }, update() {} });
    const charts = {
        statsProfileChart: makeChart(),
        statsMtbSpeedChart: makeChart(),
        statsGradeChart: makeChart(),
        statsClimbTimeChart: makeChart(),
        statsVamChart: makeChart()
    };
    const selector = {
        value: 'route-b',
        options: [],
        replaceChildren(...options) { this.options = options; },
        add(option) { this.options.push(option); }
    };
    elements.set('stats-profile-route', selector);
    const aggregateInputs = [];
    const performanceInputs = [];
    const context = vm.createContext({
        $: id => elements.get(id) || null,
        Option: class Option {
            constructor(text, value) { this.text = text; this.value = value; }
        },
        fmtDate: () => 'fecha',
        fmtDur: seconds => `${seconds}s`,
        statsAggregate(analyses) {
            aggregateInputs.push(analyses.map(item => item.route.id));
            return analyses[0] ? analyses[0].summary : {
                climbSpeed: null, downhillSpeed: null, vam: null, meanGrade: null, maxGrade: null,
                climbTimeSec: 0, downhillTimeSec: 0, descentSampleCount: 0, descentM: 0,
                ascentSampleCount: 0, ascentM: 0, maxAltitude: null, minAltitude: null,
                gradeDistanceKm: 0, gradeDistributionKm: {
                    steepDownhill: 0, downhill: 0, flat: 0, climb: 0, steepClimb: 0
                }
            };
        },
        statsRenderPerformance(summary, analyses) {
            performanceInputs.push({ summary, routeIds: analyses.map(item => item.route.id) });
        },
        statsSetText(id, value) { text.set(id, value); },
        statsValue(value, decimals, unit) {
            return Number.isFinite(value) ? `${value.toFixed(decimals)}${unit}` : '--';
        },
        statsUpdateChart(chart, labels, values) {
            if (!chart) return;
            chart.data.labels = labels;
            chart.data.datasets[0].data = values;
        },
        ...charts
    });
    vm.runInContext(
        `${statsSource.slice(start, end)}
        globalThis.testStatsRenderMtb = statsRenderMtb;
        globalThis.testStatsRenderSelectedMtbRoute = statsRenderSelectedMtbRoute;`,
        context
    );

    const makeAnalysis = (id, values, profile = [{ x: 0, y: 100 }]) => ({
        route: { id, name: `Ruta ${id}`, startedAt: '2026-11-20' },
        profile,
        ...values.summary,
        summary: values.summary
    });
    const routeA = makeAnalysis('route-a', {
        summary: {
            climbSpeed: 5, downhillSpeed: 9, vam: 300, meanGrade: 4, maxGrade: 14,
            climbTimeSec: 600, downhillTimeSec: 300, descentSampleCount: 1, descentM: 100,
            ascentSampleCount: 1, ascentM: 150, maxAltitude: 500, minAltitude: 200,
            gradeDistanceKm: 2,
            gradeDistributionKm: { steepDownhill: 0, downhill: 0, flat: 1, climb: 1, steepClimb: 0 }
        }
    });
    const routeB = makeAnalysis('route-b', {
        summary: {
            climbSpeed: 8, downhillSpeed: 12, vam: 720, meanGrade: 6, maxGrade: 20,
            climbTimeSec: 1200, downhillTimeSec: 450, descentSampleCount: 1, descentM: 240,
            ascentSampleCount: 1, ascentM: 320, maxAltitude: 900, minAltitude: 300,
            gradeDistanceKm: 4,
            gradeDistributionKm: { steepDownhill: 1, downhill: 1, flat: 0, climb: 1, steepClimb: 1 }
        }
    }, [{ x: 0, y: 300 }, { x: 5, y: 900 }]);

    context.testStatsRenderMtb([routeA, routeB]);

    assert.deepEqual(JSON.parse(JSON.stringify(aggregateInputs)), [['route-b']]);
    assert.deepEqual(JSON.parse(JSON.stringify(performanceInputs.map(item => item.routeIds))), [['route-b']]);
    assert.equal(text.get('st-climb-speed'), '8.0 km/h');
    assert.deepEqual(Array.from(charts.statsProfileChart.data.datasets[0].data), routeB.profile);
    assert.deepEqual(Array.from(charts.statsMtbSpeedChart.data.datasets[0].data), [8, 12]);
    assert.deepEqual(Array.from(charts.statsGradeChart.data.datasets[0].data), [1, 1, 0, 1, 1]);
    assert.deepEqual(Array.from(charts.statsClimbTimeChart.data.datasets[0].data), [20, 7.5]);
    assert.deepEqual(Array.from(charts.statsVamChart.data.labels), ['Ruta route-b']);
    assert.deepEqual(Array.from(charts.statsVamChart.data.datasets[0].data), [720]);

    context.testStatsRenderSelectedMtbRoute(routeA);

    assert.deepEqual(JSON.parse(JSON.stringify(aggregateInputs[1])), ['route-a']);
    assert.deepEqual(JSON.parse(JSON.stringify(performanceInputs[1].routeIds)), ['route-a']);
    assert.equal(text.get('st-climb-speed'), '5.0 km/h');
    assert.deepEqual(Array.from(charts.statsMtbSpeedChart.data.datasets[0].data), [5, 9]);
    assert.deepEqual(Array.from(charts.statsVamChart.data.datasets[0].data), [300]);
});

function periodButton(period) {
    const classes = new Set();
    const attributes = {};
    return {
        dataset: { dashboardPeriod: period },
        attributes,
        classes,
        classList: {
            toggle(name, active) {
                if (active) classes.add(name);
                else classes.delete(name);
            }
        },
        setAttribute(name, value) { attributes[name] = value; }
    };
}

test('home performance period switches between weekly and monthly', () => {
    const buttons = [periodButton('weekly'), periodButton('monthly')];
    const context = vm.createContext({
        dashboardRenderCount: 0,
        document: {
            querySelectorAll(selector) {
                return selector === '[data-dashboard-period]' ? buttons : [];
            }
        }
    });
    vm.runInContext(statsSource, context);
    vm.runInContext('statsRenderDashboard = () => { dashboardRenderCount += 1; }', context);

    vm.runInContext("statsSetDashboardPeriod('monthly')", context);

    assert.equal(vm.runInContext('statsDashboardPeriod', context), 'monthly');
    assert.equal(buttons[0].classes.has('active'), false);
    assert.equal(buttons[0].attributes['aria-pressed'], 'false');
    assert.equal(buttons[1].classes.has('active'), true);
    assert.equal(buttons[1].attributes['aria-pressed'], 'true');
    assert.equal(context.dashboardRenderCount, 1);

    vm.runInContext("statsSetDashboardPeriod('yearly')", context);
    assert.equal(vm.runInContext('statsDashboardPeriod', context), 'monthly');
    assert.equal(context.dashboardRenderCount, 1);
});

test('home performance chart changes bucket labels and count for the selected period', () => {
    const buttons = [periodButton('weekly'), periodButton('monthly')];
    const elements = new Map([
        'home-week-distance', 'home-week-ascent', 'home-week-time', 'home-week-speed',
        'home-week-goal-target', 'home-week-goal-progress', 'home-week-goal-caption',
        'home-week-rides', 'home-week-ride-count', 'home-week-activity-km',
        'home-performance-title', 'home-performance-foot-label', 'home-distance-chart'
    ].map(id => [id, {
        textContent: '',
        value: '',
        setAttribute(name, value) { this[name] = value; }
    }]));
    const now = new Date();
    const routes = [
        { startedAt: new Date(now.getFullYear(), now.getMonth(), 1, 12).toISOString(), distanceKm: 12 },
        { startedAt: now.toISOString(), distanceKm: 8 }
    ];
    const chart = {
        data: { labels: [], datasets: [{ data: [] }] },
        updates: 0,
        update() { this.updates++; }
    };
    const context = vm.createContext({
        document: {
            activeElement: null,
            querySelectorAll(selector) {
                return selector === '[data-dashboard-period]' ? buttons : [];
            }
        },
        localStorage: { getItem: () => '100' },
        savedRoutes: routes,
        fmtDur: seconds => `${seconds}s`,
        MTBStatisticsEngine: {
            analyzeRoute(route) { return { route, distanceKm: route.distanceKm }; },
            aggregate(analyses) {
                return {
                    distanceKm: analyses.reduce((sum, item) => sum + item.distanceKm, 0),
                    ascentSampleCount: 0,
                    ascentM: 0,
                    movingTimeSec: 0,
                    averageSpeed: null,
                    rideCount: analyses.length
                };
            }
        },
        $(id) { return elements.get(id) || null; },
        dashboardRender() {}
    });
    vm.runInContext(statsSource, context);
    context.fakeDashboardChart = chart;
    vm.runInContext('statsDashboardChart = fakeDashboardChart', context);

    vm.runInContext('statsRenderDashboard()', context);
    assert.equal(chart.data.labels.length, 7);
    assert.equal(elements.get('home-performance-title').textContent, 'Rendimiento semanal');
    assert.equal(elements.get('home-performance-foot-label').textContent, 'Salidas en los últimos 7 días');
    assert.equal(elements.get('home-week-goal-target').textContent, '100 km');
    assert.equal(elements.get('home-week-goal-progress').max, 100);
    assert.equal(elements.get('home-week-goal-progress').value, 8);
    assert.match(elements.get('home-week-goal-caption').textContent, /8\.0 de 100 km en los últimos 7 días/);
    assert.equal(chart.data.datasets[0].data.reduce((sum, value) => sum + value, 0),
        context.statsDashboardWeeklyRides().reduce((sum, route) => sum + route.distanceKm, 0));

    vm.runInContext("statsSetDashboardPeriod('monthly')", context);
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    assert.equal(chart.data.labels.length, Math.ceil(daysInMonth / 7));
    assert.equal(chart.data.labels[0], 'S1');
    assert.equal(chart.data.datasets[0].data.reduce((sum, value) => sum + value, 0), 20);
    assert.equal(elements.get('home-performance-title').textContent, 'Rendimiento mensual');
    assert.equal(elements.get('home-performance-foot-label').textContent, 'Salidas este mes');
    assert.equal(elements.get('home-distance-chart')['aria-label'], 'Distancia recorrida por semana este mes');
});

test('home shows the weekly goal and lets the user change it', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const home = html.slice(html.indexOf('<div class="page dashboard-page" id="page-home">'),
        html.indexOf('<div class="page cockpit-page" id="page-cockpit">'));
    const goalPanel = home.match(/<div class="weekly-goal">([\s\S]*?)<\/div>\s*<\/article>/);

    assert.ok(goalPanel);
    assert.match(goalPanel[1], /id="home-week-goal-target"/);
    assert.match(goalPanel[1], /id="home-week-goal-progress"/);
    assert.match(goalPanel[1], /id="home-week-goal-caption"/);
    assert.match(goalPanel[1], /id="home-week-goal-edit"/);
});

test('dashboard weekly range includes recent rides from the prior calendar week', () => {
    const start = statsSource.indexOf('function statsDate(');
    const end = statsSource.indexOf('\nfunction statsAnalyzeRoute(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const now = new Date(2026, 11, 1, 16, 0, 0);
    const cutoff = new Date(now);
    cutoff.setHours(0, 0, 0, 0);
    cutoff.setDate(cutoff.getDate() - 6);
    const sunday = new Date(2026, 10, 29, 12, 0, 0);
    const beforeWindow = new Date(cutoff.getTime() - 1);
    const context = vm.createContext({
        savedRoutes: [
            { id: 'sunday', kind: 'recorded', startedAt: sunday.toISOString() },
            { id: 'cutoff', kind: 'recorded', startedAt: cutoff.toISOString() },
            { id: 'older', kind: 'recorded', startedAt: beforeWindow.toISOString() },
            { id: 'imported', kind: 'imported', startedAt: sunday.toISOString() }
        ]
    });
    vm.runInContext(statsSource.slice(start, end), context);

    assert.deepEqual(
        context.statsDashboardWeeklyRides(now).map(route => route.id),
        ['sunday', 'cutoff']
    );

    const periodBucketsStart = statsSource.indexOf('function statsPeriodBuckets(');
    const periodBucketsEnd = statsSource.indexOf('\nfunction statsPeriodChartData(', periodBucketsStart);
    assert.notEqual(periodBucketsStart, -1);
    assert.notEqual(periodBucketsEnd, -1);
    vm.runInContext(statsSource.slice(periodBucketsStart, periodBucketsEnd), context);
    const analyses = context.statsDashboardWeeklyRides(now).map(route => ({
        route,
        distanceKm: route.id === 'sunday' ? 12 : 5
    }));
    const buckets = context.statsDashboardPeriodBuckets('weekly', analyses, now);
    assert.equal(buckets.labels.length, 7);
    assert.deepEqual(Array.from(buckets.buckets[4], item => item.route.id), ['sunday']);
    assert.deepEqual(Array.from(buckets.buckets[0], item => item.route.id), ['cutoff']);
});
