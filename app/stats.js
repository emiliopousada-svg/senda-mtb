'use strict';

//  ESTADÍSTICAS Y GRÁFICAS
// ============================================================
let statsProfileChart = null;
let statsEvolutionChart = null;
let statsAscentChart = null;
let statsSpeedChart = null;
let statsActivityChart = null;
let statsDashboardChart = null;
let statsChartLibraryPromise = null;
let statsAdvancedChartsInitialized = false;
let statsDashboardPeriod = 'weekly';
let statsMtbSpeedChart = null;
let statsGradeChart = null;
let statsClimbTimeChart = null;
let statsVamChart = null;
let activeStatsSlide = 0;
let statsWeightKg = null;
let statsAge = null;
let statsHeightCm = null;
let statsHeartRateMax = null;
let statsHeartRateMaxCustom = false;
let statsHeartRatePreferenceGeneration = 0;
let statsHeartRateStorageReady = Promise.resolve();
let statsPowerFtp = null;
let statsAnalysisCache = new WeakMap();
const STATS_DEFAULT_RIDER_WEIGHT_KG = 75;
const STATS_BIKE_AND_EQUIPMENT_MASS_KG = 16;
const STATS_ESTIMATED_FTP_W_PER_KG = 2.5;
const STATS_ESTIMATED_POWER_MODEL = Object.freeze({
    crr: 0.014,
    cda: 0.5,
    efficiency: 0.97
});

const STATS_PERIOD_LABELS = {
    today: 'hoy',
    weekly: 'esta semana',
    monthly: 'este mes',
    yearly: 'este año',
    all: 'todo el historial'
};
const STATS_MET_VALUES = { mtb: 6.8, hiking: 5.3, road: 8, horse: 4, running: 8.3 };
const STATS_MEASURED_POWER_CALORIE_MIN_COVERAGE = 0.8;
// At typical cycling efficiency, mechanical kJ are approximately metabolic kcal.
const STATS_MECHANICAL_KJ_TO_KCAL = 1;
const STATS_HR_ZONES = [
    { label: 'Z1', min: 0.50, max: 0.60, color: '#4fc3f7' },
    { label: 'Z2', min: 0.60, max: 0.70, color: '#66bb6a' },
    { label: 'Z3', min: 0.70, max: 0.80, color: '#ffca28' },
    { label: 'Z4', min: 0.80, max: 0.90, color: '#ff7043' },
    { label: 'Z5', min: 0.90, max: Infinity, color: '#ef5350' }
];
const STATS_POWER_ZONES = [
    { label: 'Z1', min: 0, max: 0.55 },
    { label: 'Z2', min: 0.55, max: 0.75 },
    { label: 'Z3', min: 0.75, max: 0.90 },
    { label: 'Z4', min: 0.90, max: 1.05 },
    { label: 'Z5', min: 1.05, max: 1.20 },
    { label: 'Z6', min: 1.20, max: 1.50 },
    { label: 'Z7', min: 1.50, max: Infinity }
];

function statsDate(value) {
    if (value == null) return NaN;
    const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isFinite(time) ? time : NaN;
}

function statsPeriodStart(period, value = new Date()) {
    const date = new Date(value);
    date.setHours(0, 0, 0, 0);
    if (period === 'today') return date;
    if (period === 'weekly') {
        date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
        return date;
    }
    if (period === 'monthly') return new Date(date.getFullYear(), date.getMonth(), 1);
    if (period === 'yearly') return new Date(date.getFullYear(), 0, 1);
    return null;
}

function statsRangeRides(period, source = savedRoutes) {
    const rides = source.filter(route => route && route.kind !== 'imported');
    const from = statsPeriodStart(period);
    if (!from) return rides;
    const now = Date.now();
    return rides.filter(route => {
        const time = statsDate(route.startedAt);
        return Number.isFinite(time) && time >= from.getTime() && time <= now;
    });
}

function statsDashboardWeeklyStart(now = new Date()) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 6);
    return start;
}

function statsDashboardWeeklyRides(now = new Date(), source = savedRoutes) {
    const from = statsDashboardWeeklyStart(now).getTime();
    const until = now.getTime();
    return source.filter(route => {
        if (!route || route.kind === 'imported') return false;
        const time = statsDate(route.startedAt);
        return Number.isFinite(time) && time >= from && time <= until;
    });
}

function statsAnalyzeRoute(route) {
    const riderWeightKg = statsRiderWeightKg();
    const activityType = typeof activityTypeForRoute === 'function' ? activityTypeForRoute(route) : null;
    const isCycling = activityType === null || activityType === 'mtb' || activityType === 'road';
    const ftpWatts = statsEffectiveFtpWatts();
    const elevationCorrection = typeof MTBElevationCorrection !== 'undefined'
        ? MTBElevationCorrection.normalizeCorrection(route && route.elevationCorrection)
        : null;
    const correctionKey = elevationCorrection
        ? `${elevationCorrection.version}|${elevationCorrection.computedAt}|${elevationCorrection.ascentM}|${elevationCorrection.descentM}`
        : '';
    const cacheKey = `${statsHeartRateMax}|${statsPowerFtp}|${riderWeightKg}|${correctionKey}`;
    const cached = statsAnalysisCache.get(route);
    if (cached && cached.key === cacheKey) return cached.analysis;
    const rawAnalysis = MTBStatisticsEngine.analyzeRoute(route, {
        heartRateMax: statsHeartRateMax,
        hrZones: STATS_HR_ZONES,
        ftpWatts,
        powerZones: STATS_POWER_ZONES,
        powerEstimate: isCycling ? {
            ...STATS_ESTIMATED_POWER_MODEL,
            massKg: riderWeightKg + STATS_BIKE_AND_EQUIPMENT_MASS_KG
        } : null
    });
    const analysis = elevationCorrection
        ? {
            ...rawAnalysis,
            ascentM: elevationCorrection.ascentM,
            descentM: elevationCorrection.descentM,
            ascentAvailable: true,
            descentAvailable: true
        }
        : rawAnalysis;
    statsAnalysisCache.set(route, { key: cacheKey, analysis });
    return analysis;
}

function statsRiderWeightKg() {
    return Number.isFinite(statsWeightKg) && statsWeightKg > 0
        ? statsWeightKg
        : STATS_DEFAULT_RIDER_WEIGHT_KG;
}

function statsEffectiveFtpWatts() {
    return Number.isFinite(statsPowerFtp) && statsPowerFtp > 0
        ? statsPowerFtp
        : statsRiderWeightKg() * STATS_ESTIMATED_FTP_W_PER_KG;
}

function statsInvalidateRouteAnalysis(route) {
    statsAnalysisCache.delete(route);
}

function statsAggregate(analyses) {
    return MTBStatisticsEngine.aggregate(analyses);
}

function statsSetText(id, value) {
    const element = $(id);
    if (element) element.textContent = value;
}

function statsValue(value, digits = 1, unit = '') {
    return Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '--';
}

function statsDescentValue(value) {
    return Number.isFinite(value) ? `${value > 0 ? '-' : ''}${Math.round(value)} m` : '--';
}

function statsRenderSummary(summary) {
    statsSetText('st-distance', `${summary.distanceKm.toFixed(1)} km`);
    statsSetText('st-moving-time', fmtDur(summary.movingTimeSec));
    statsSetText('st-total-time', summary.rideCount ? fmtDur(summary.elapsedTimeSec) : '--');
    statsSetText('st-ascent', summary.ascentSampleCount ? `+${Math.round(summary.ascentM)} m` : '--');
    statsSetText('st-descent', summary.descentSampleCount ? statsDescentValue(summary.descentM) : '--');
    statsSetText('st-average-speed', statsValue(summary.averageSpeed, 1, ' km/h'));
    statsSetText('st-max-speed', statsValue(summary.maxSpeed, 1, ' km/h'));
    statsSetText('st-stopped-time', summary.stoppedTimeSec > 0 ? fmtDur(summary.stoppedTimeSec) : (summary.rideCount ? '0h 0m' : '--'));
    statsSetText('st-unknown-time', summary.rideCount ? fmtDur(summary.unknownTimeSec || 0) : '--');
    statsSetText('st-ride-count', `${summary.rideCount} ${summary.rideCount === 1 ? 'salida' : 'salidas'}`);
    statsSetText('st-average-distance', statsValue(summary.averageDistance, 1, ' km'));
    statsSetText('st-average-duration', Number.isFinite(summary.averageDuration) ? fmtDur(summary.averageDuration) : '--');
    statsSetText('st-average-ascent', statsValue(summary.averageAscent, 0, ' m'));
}

function statsConfiguredNumber(id, min, max) {
    const value = Number($(id).value);
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function statsNativeSecureStorage() {
    const nativeApp = typeof window !== 'undefined' ? window.MTBNativeApp : null;
    if (!nativeApp || typeof nativeApp.isNativePlatform !== 'function' || !nativeApp.isNativePlatform()) {
        return null;
    }
    if (typeof nativeApp.getSecureItem !== 'function'
        || typeof nativeApp.setSecureItem !== 'function'
        || typeof nativeApp.removeSecureItem !== 'function') {
        throw new Error('El almacenamiento seguro nativo no está disponible.');
    }
    return nativeApp;
}

function statsValidHeartRateMax(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 100 && number <= 240 ? number : null;
}

async function statsLoadSecureHeartRateMax(generation, legacyValue, legacyCustom) {
    try {
        const nativeApp = statsNativeSecureStorage();
        if (!nativeApp) {
            const legacyHeartRateMax = statsValidHeartRateMax(legacyValue);
            if ((legacyCustom || statsAge === null) && legacyHeartRateMax !== null) {
                statsHeartRateMax = legacyHeartRateMax;
                statsHeartRateMaxCustom = true;
                $('stats-hr-max-config').value = legacyHeartRateMax;
                statsAnalysisCache = new WeakMap();
                refreshStats();
                if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
            }
            localStorage.removeItem('mtb_pro_stats_hr_max');
            localStorage.removeItem('mtb_pro_stats_hr_max_custom');
            return;
        }
        let storedValue = await nativeApp.getSecureItem('statsHeartRateMax');
        let heartRateMax = statsValidHeartRateMax(storedValue);
        const legacyHeartRateMax = statsValidHeartRateMax(legacyValue);
        if (heartRateMax === null && (legacyCustom || statsAge === null) && legacyHeartRateMax !== null) {
            await nativeApp.setSecureItem('statsHeartRateMax', String(legacyHeartRateMax));
            heartRateMax = legacyHeartRateMax;
            if (generation !== statsHeartRatePreferenceGeneration) {
                statsPersistHeartRateMax();
                return;
            }
        }
        if (generation !== statsHeartRatePreferenceGeneration) return;
        localStorage.removeItem('mtb_pro_stats_hr_max');
        localStorage.removeItem('mtb_pro_stats_hr_max_custom');
        statsHeartRateMaxCustom = heartRateMax !== null;
        statsHeartRateMax = heartRateMax ?? (statsAge !== null ? 220 - statsAge : null);
        $('stats-hr-max-config').value = statsHeartRateMax ?? '';
        statsAnalysisCache = new WeakMap();
        refreshStats();
        if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
    } catch (error) {
        console.warn('No se pudo leer de forma segura la FC máxima personal:', error);
        const legacyHeartRateMax = statsValidHeartRateMax(legacyValue);
        if ((legacyCustom || statsAge === null) && legacyHeartRateMax !== null
            && generation === statsHeartRatePreferenceGeneration) {
            statsHeartRateMax = legacyHeartRateMax;
            statsHeartRateMaxCustom = true;
            $('stats-hr-max-config').value = legacyHeartRateMax;
            statsAnalysisCache = new WeakMap();
            refreshStats();
            if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
        }
        toast('No se pudo recuperar la FC máxima personal del almacenamiento seguro.');
    }
}

function statsPersistHeartRateMax() {
    try {
        const nativeApp = statsNativeSecureStorage();
        if (!nativeApp) return;
        const operation = statsHeartRateMaxCustom
            ? nativeApp.setSecureItem('statsHeartRateMax', String(statsHeartRateMax))
            : nativeApp.removeSecureItem('statsHeartRateMax');
        Promise.resolve(operation).catch(error => {
            console.warn('No se pudo guardar de forma segura la FC máxima personal:', error);
            toast('No se pudo guardar la FC máxima personal en el almacenamiento seguro.');
        });
    } catch (error) {
        console.warn('No se pudo guardar de forma segura la FC máxima personal:', error);
        toast('No se pudo guardar la FC máxima personal en el almacenamiento seguro.');
    }
}

async function statsClearDeletedAccountProfile() {
    statsHeartRatePreferenceGeneration++;
    const nativeApp = statsNativeSecureStorage();
    if (nativeApp) await nativeApp.removeSecureItem('statsHeartRateMax');
    statsWeightKg = null;
    statsAge = null;
    statsHeightCm = null;
    statsHeartRateMax = null;
    statsHeartRateMaxCustom = false;
    statsPowerFtp = null;
    statsAnalysisCache = new WeakMap();
    $('stats-weight').textContent = 'Sin configurar';
    $('stats-age').textContent = 'Sin configurar';
    $('stats-hr-max-config').value = '';
    $('stats-power-ftp').value = '';
    $('stats-power-ftp').placeholder = 'W';
    refreshStats();
    if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
}

function statsLoadPreferences() {
    const generation = ++statsHeartRatePreferenceGeneration;
    let legacyHeartRateMax = null;
    let legacyHeartRateMaxCustom = false;
    try {
        statsWeightKg = Number(localStorage.getItem('mtb_pro_stats_weight'));
        if (!Number.isFinite(statsWeightKg) || statsWeightKg < 25 || statsWeightKg > 250) statsWeightKg = null;
        statsAge = Number(localStorage.getItem('mtb_pro_stats_age'));
        if (!Number.isFinite(statsAge) || statsAge < 10 || statsAge > 100) statsAge = null;
        statsHeightCm = Number(localStorage.getItem('mtb_pro_stats_height_cm'));
        if (!Number.isInteger(statsHeightCm) || statsHeightCm < 120 || statsHeightCm > 230) statsHeightCm = null;
        legacyHeartRateMax = localStorage.getItem('mtb_pro_stats_hr_max');
        legacyHeartRateMaxCustom = localStorage.getItem('mtb_pro_stats_hr_max_custom') === '1';
        statsHeartRateMaxCustom = false;
        statsHeartRateMax = statsAge !== null ? 220 - statsAge : null;
        statsPowerFtp = Number(localStorage.getItem('mtb_pro_stats_ftp'));
        if (!Number.isFinite(statsPowerFtp) || statsPowerFtp < 50 || statsPowerFtp > 800) statsPowerFtp = null;
    } catch (error) {
        console.warn('No se pudieron leer las preferencias de estadísticas:', error);
        statsWeightKg = null;
        statsHeightCm = null;
        statsHeartRateMax = null;
        statsPowerFtp = null;
    }
    statsHeartRateStorageReady = statsLoadSecureHeartRateMax(
        generation,
        legacyHeartRateMax,
        legacyHeartRateMaxCustom
    );
    $('stats-weight').textContent = statsWeightKg === null ? 'Sin configurar' : `${statsWeightKg} kg`;
    $('stats-age').textContent = statsAge === null ? 'Sin configurar' : `${statsAge} años`;
    $('stats-hr-max-config').value = statsHeartRateMax ?? '';
    $('stats-power-ftp').value = statsPowerFtp ?? '';
    $('stats-power-ftp').placeholder = statsPowerFtp === null
        ? `Provisional ≈${Math.round(statsEffectiveFtpWatts())} W`
        : 'W';
    if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
}

function statsSavePreferences(ageChanged = false, syncCloud = true) {
    if (!statsHeartRateMaxCustom && statsAge !== null) statsHeartRateMax = 220 - statsAge;
    else if (!statsHeartRateMaxCustom && ageChanged) statsHeartRateMax = null;
    statsPowerFtp = statsConfiguredNumber('stats-power-ftp', 50, 800);
    $('stats-hr-max-config').value = statsHeartRateMax ?? '';
    try {
        if (statsWeightKg === null) localStorage.removeItem('mtb_pro_stats_weight');
        else localStorage.setItem('mtb_pro_stats_weight', String(statsWeightKg));
        if (statsAge === null) localStorage.removeItem('mtb_pro_stats_age');
        else localStorage.setItem('mtb_pro_stats_age', String(statsAge));
        if (statsPowerFtp === null) localStorage.removeItem('mtb_pro_stats_ftp');
        else localStorage.setItem('mtb_pro_stats_ftp', String(statsPowerFtp));
    } catch (error) {
        console.warn('No se pudieron guardar las preferencias de estadísticas:', error);
        toast('No se pudieron guardar los valores de peso, edad y FTP.');
    }
    if (syncCloud && typeof queueCloudPreferencesSync === 'function') queueCloudPreferencesSync();
    statsAnalysisCache = new WeakMap();
    refreshStats();
    if (typeof recordingPanelUpdateHeartRateZone === 'function') recordingPanelUpdateHeartRateZone();
}

function statsSaveHeartRateMax() {
    const configuredValue = statsConfiguredNumber('stats-hr-max-config', 100, 240);
    statsHeartRatePreferenceGeneration++;
    statsHeartRateMaxCustom = configuredValue !== null;
    statsHeartRateMax = configuredValue;
    statsSavePreferences(false, false);
    statsPersistHeartRateMax();
}

function statsApplyAccountProfile(weightKg, age, heightCm) {
    const weight = Number(weightKg);
    const years = Number(age);
    const height = Number(heightCm);
    const validWeight = Number.isFinite(weight) && weight >= 25 && weight <= 250;
    const validAge = Number.isFinite(years) && years >= 10 && years <= 100;
    const validHeight = Number.isInteger(height) && height >= 120 && height <= 230;
    const clearWeight = weightKg === 0;
    const clearAge = age === 0;
    const clearHeight = heightCm === 0;
    const applyWeight = validWeight || clearWeight;
    const applyAge = validAge || clearAge;
    const applyHeight = validHeight || clearHeight;
    const ageChanged = applyAge && statsAge !== (clearAge ? null : years);
    if ((!applyWeight || statsWeightKg === (clearWeight ? null : weight))
        && (!applyAge || statsAge === (clearAge ? null : years))
        && (!applyHeight || statsHeightCm === (clearHeight ? null : height))) return;
    if (applyWeight) statsWeightKg = clearWeight ? null : weight;
    if (applyAge) statsAge = clearAge ? null : years;
    if (applyHeight) statsHeightCm = clearHeight ? null : height;
    $('stats-weight').textContent = statsWeightKg === null ? 'Sin configurar' : `${statsWeightKg} kg`;
    $('stats-age').textContent = statsAge === null ? 'Sin configurar' : `${statsAge} años`;
    try {
        if (statsWeightKg === null) localStorage.removeItem('mtb_pro_stats_weight');
        else localStorage.setItem('mtb_pro_stats_weight', String(statsWeightKg));
        if (statsAge === null) localStorage.removeItem('mtb_pro_stats_age');
        else localStorage.setItem('mtb_pro_stats_age', String(statsAge));
        if (statsHeightCm === null) localStorage.removeItem('mtb_pro_stats_height_cm');
        else localStorage.setItem('mtb_pro_stats_height_cm', String(statsHeightCm));
    } catch (error) { console.warn('No se pudieron guardar los datos físicos del perfil:', error); }
    statsSavePreferences(ageChanged, false);
}

function statsRenderPerformance(summary, analyses) {
    statsSetText('st-hr-average', Number.isFinite(summary.averageHr) ? `${Math.round(summary.averageHr)} lpm` : 'Sin datos');
    statsSetText('st-hr-max', Number.isFinite(summary.maxHr) ? `${Math.round(summary.maxHr)} lpm` : 'Sin datos');
    statsSetText('st-cadence-average', Number.isFinite(summary.averageCadence) ? `${Math.round(summary.averageCadence)} rpm` : 'Sin datos');
    statsSetText('st-cadence-max', Number.isFinite(summary.maxCadence) ? `${Math.round(summary.maxCadence)} rpm` : 'Sin datos');
    const measuredPowerRouteCount = analyses.filter(item => Number(item.powerCount) > 0).length;
    const estimatedPowerRouteCount = analyses.filter(item => Number(item.estimatedPowerSeconds) > 0).length;
    const measuredPowerCoverage = analyses.length > 1 && measuredPowerRouteCount < analyses.length
        ? ` (sensor en ${measuredPowerRouteCount}/${analyses.length} salidas)` : ' (sensor)';
    const estimatedPowerCoverage = analyses.length > 1 && estimatedPowerRouteCount < analyses.length
        ? ` (${estimatedPowerRouteCount}/${analyses.length} salidas)` : '';
    statsSetText('st-power-average', Number.isFinite(summary.averagePower)
        ? `${Math.round(summary.averagePower)} W${measuredPowerCoverage}`
        : (Number.isFinite(summary.estimatedAveragePower)
            ? `≈${Math.round(summary.estimatedAveragePower)} W est.${estimatedPowerCoverage}`
            : 'Sin datos'));
    statsSetText('st-power-max', Number.isFinite(summary.maxPower)
        ? `${Math.round(summary.maxPower)} W`
        : (Number.isFinite(summary.estimatedMaxPower) ? `≈${Math.round(summary.estimatedMaxPower)} W est.` : 'Sin datos'));

    if (statsWeightKg === null) {
        statsSetText('st-calories', 'Configura peso');
    } else {
        const calories = analyses.reduce((total, item) => {
            const met = STATS_MET_VALUES[activityTypeForRoute(item.route)];
            const powerCoverage = Number.isFinite(item.measuredPowerMovingSeconds)
                && Number.isFinite(item.movingTimeSec) && item.movingTimeSec > 0
                ? item.measuredPowerMovingSeconds / item.movingTimeSec
                : 0;
            const hasReliableMeasuredPower = powerCoverage >= STATS_MEASURED_POWER_CALORIE_MIN_COVERAGE
                && Number.isFinite(item.measuredPowerWorkKj) && item.measuredPowerWorkKj >= 0;
            if (hasReliableMeasuredPower) {
                return total + item.measuredPowerWorkKj * STATS_MECHANICAL_KJ_TO_KCAL;
            }
            return total + (Number.isFinite(met) && Number.isFinite(item.movingTimeSec)
                ? met * statsWeightKg * item.movingTimeSec / 3600
                : 0);
        }, 0);
        statsSetText('st-calories', analyses.length ? `≈${Math.round(calories)} kcal` : '--');
    }

    const zonesContainer = $('stats-hr-zones');
    zonesContainer.replaceChildren();
    const measuredSeconds = Number.isFinite(summary.zoneMeasuredSeconds)
        ? Math.max(0, summary.zoneMeasuredSeconds)
        : 0;
    const estimatedHrSeconds = Number.isFinite(summary.estimatedHrZoneMeasuredSeconds)
        ? Math.max(0, summary.estimatedHrZoneMeasuredSeconds)
        : 0;
    const usesEstimatedHrZones = measuredSeconds === 0 && estimatedHrSeconds > 0;
    const hrZonesToDisplay = usesEstimatedHrZones ? summary.estimatedHrZoneSeconds : summary.zoneSeconds;
    const hrZoneTotal = Array.isArray(hrZonesToDisplay)
        ? hrZonesToDisplay.reduce((total, seconds) => total + (Number.isFinite(seconds) ? Math.max(0, seconds) : 0), 0)
        : 0;
    STATS_HR_ZONES.forEach((zone, index) => {
        const zoneSeconds = Array.isArray(hrZonesToDisplay) && Number.isFinite(hrZonesToDisplay[index])
            ? Math.max(0, hrZonesToDisplay[index])
            : 0;
        const row = document.createElement('div');
        row.className = 'stats-zone';
        const title = document.createElement('span');
        title.textContent = zone.label;
        const range = document.createElement('span');
        range.textContent = statsHeartRateMax && !usesEstimatedHrZones
            ? `${Math.round(statsHeartRateMax * zone.min)}–${Math.min(240, Math.round(statsHeartRateMax * zone.max))} lpm`
            : `${Math.round(zone.min * 100)}–${Math.round(Math.min(zone.max, 1) * 100)}%`;
        const value = usesEstimatedHrZones
            ? fmtDur(zoneSeconds)
            : (statsHeartRateMax
            ? fmtDur(zoneSeconds)
            : (measuredSeconds ? 'Configura FC máxima' : 'Sin datos'));
        const progress = document.createElement('progress');
        progress.max = (usesEstimatedHrZones ? estimatedHrSeconds : measuredSeconds) || 1;
        progress.value = statsHeartRateMax || usesEstimatedHrZones ? zoneSeconds : 0;
        progress.setAttribute('aria-label', `${zone.label}: ${value}`);
        row.append(title, range, progress);
        const time = document.createElement('span');
        time.textContent = value;
        row.appendChild(time);
        zonesContainer.appendChild(row);
    });
    statsSetText('stats-effort-time', measuredSeconds > 0
        ? (statsHeartRateMax
            ? `Tiempo en zonas de FC medida: ${hrZoneTotal ? fmtDur(hrZoneTotal) : 'Sin datos'}`
            : 'Hay FC medida; configura tu FC máxima para calcular las zonas.')
        : (usesEstimatedHrZones
            ? `Esfuerzo equivalente estimado desde potencia (no es FC medida): ${fmtDur(estimatedHrSeconds)}`
            : 'Conecta un sensor de FC o registra potencia para estimar el esfuerzo.'));

    const powerZonesContainer = $('stats-power-zones');
    powerZonesContainer.replaceChildren();
    const powerMeasuredSeconds = Number.isFinite(summary.powerZoneMeasuredSeconds)
        ? Math.max(0, summary.powerZoneMeasuredSeconds)
        : 0;
    const powerEstimatedSeconds = Number.isFinite(summary.estimatedPowerZoneMeasuredSeconds)
        ? Math.max(0, summary.estimatedPowerZoneMeasuredSeconds)
        : 0;
    const ftpWatts = statsEffectiveFtpWatts();
    const measuredPowerZones = Array.isArray(summary.powerZoneSeconds) ? summary.powerZoneSeconds : [];
    const estimatedPowerZones = Array.isArray(summary.estimatedPowerZoneSeconds) ? summary.estimatedPowerZoneSeconds : [];
    const powerZoneSecondsForSource = zones => STATS_POWER_ZONES.map((_, index) =>
        Number.isFinite(zones[index]) ? Math.max(0, zones[index]) : 0);
    const measuredPowerZoneValues = powerZoneSecondsForSource(measuredPowerZones);
    const estimatedPowerZoneValues = powerZoneSecondsForSource(estimatedPowerZones);
    const measuredPowerZoneTotal = measuredPowerZoneValues.reduce((total, seconds) => total + seconds, 0);
    const estimatedPowerZoneTotal = estimatedPowerZoneValues.reduce((total, seconds) => total + seconds, 0);
    STATS_POWER_ZONES.forEach((zone, index) => {
        const row = document.createElement('div');
        row.className = 'stats-power-zone';
        const heading = document.createElement('div');
        heading.className = 'stats-power-zone-heading';
        const title = document.createElement('span');
        title.textContent = zone.label;
        const range = document.createElement('span');
        const provisionalPrefix = statsPowerFtp === null ? '≈' : '';
        if (ftpWatts) {
            range.textContent = zone.min === 0
                ? `${provisionalPrefix ? '≈ ' : ''}≤${Math.round(ftpWatts * zone.max)} W`
                : (Number.isFinite(zone.max)
                    ? `${provisionalPrefix}${Math.round(ftpWatts * zone.min)}–${Math.round(ftpWatts * zone.max)} W`
                    : `${provisionalPrefix}>${Math.round(ftpWatts * zone.min)} W`);
        } else {
            range.textContent = zone.min === 0
                ? `≤${Math.round(zone.max * 100)}%`
                : (Number.isFinite(zone.max)
                    ? `${Math.round(zone.min * 100)}–${Math.round(zone.max * 100)}%`
                    : `>${Math.round(zone.min * 100)}%`);
        }
        heading.append(title, range);
        row.appendChild(heading);
        const sources = document.createElement('div');
        sources.className = 'stats-power-zone-sources';
        [
            { label: 'Sensor', seconds: measuredPowerZoneValues[index], total: measuredPowerZoneTotal, className: 'is-measured' },
            { label: 'Estimada', seconds: estimatedPowerZoneValues[index], total: estimatedPowerZoneTotal, className: 'is-estimated' }
        ].forEach(source => {
            const sourceRow = document.createElement('div');
            sourceRow.className = `stats-power-zone-source ${source.className}`;
            const sourceLabel = document.createElement('span');
            sourceLabel.textContent = source.label;
            const progress = document.createElement('progress');
            const value = ftpWatts
                ? (source.total ? fmtDur(source.seconds) : 'Sin datos')
                : (source.total ? 'Configura FTP' : 'Sin datos');
            progress.max = source.total || 1;
            progress.value = ftpWatts ? source.seconds : 0;
            progress.setAttribute('aria-label', `${zone.label}, ${source.label}: ${value}`);
            const time = document.createElement('span');
            time.textContent = value;
            sourceRow.append(sourceLabel, progress, time);
            sources.appendChild(sourceRow);
        });
        row.appendChild(sources);
        powerZonesContainer.appendChild(row);
    });
    const ftpDescription = statsPowerFtp
        ? `FTP configurado: ${Math.round(ftpWatts)} W`
        : `FTP provisional ≈${Math.round(ftpWatts)} W (2,5 W/kg${statsWeightKg === null ? `; peso por defecto ${STATS_DEFAULT_RIDER_WEIGHT_KG} kg` : ''})`;
    const unreliablePowerEstimateCount = Number.isFinite(summary.unreliablePowerEstimateCount)
        ? Math.max(0, summary.unreliablePowerEstimateCount)
        : 0;
    const unreliablePowerEstimateNote = unreliablePowerEstimateCount
        ? ` ${unreliablePowerEstimateCount} estimación(es) excluida(s) por datos GPS/altitud insuficientes o incoherentes.`
        : '';
    const powerZoneSources = `sensor: ${measuredPowerZoneTotal ? fmtDur(measuredPowerZoneTotal) : 'Sin datos'}; estimado: ${estimatedPowerZoneTotal ? fmtDur(estimatedPowerZoneTotal) : 'Sin datos'}`;
    statsSetText('stats-power-zone-time', measuredPowerZoneTotal || estimatedPowerZoneTotal
        ? `Tiempo en zonas por fuente — ${powerZoneSources}. ${ftpDescription}.${unreliablePowerEstimateNote}`
        : unreliablePowerEstimateCount
            ? `Sin intervalos de potencia fiables.${unreliablePowerEstimateNote} ${ftpDescription}.`
            : `Sin intervalos de potencia. ${ftpDescription}.`);
}

function statsRenderMtb(analyses) {
    const select = $('stats-profile-route');
    const selected = select.value;
    select.replaceChildren(new Option(analyses.length ? 'Elige una actividad' : 'Sin actividades', ''));
    analyses.forEach(item => {
        select.add(new Option(`${item.route.name} · ${fmtDate(item.route.startedAt)}`, String(item.route.id)));
    });
    if (analyses.some(item => String(item.route.id) === selected)) select.value = selected;
    else if (analyses.length) select.value = String(analyses[0].route.id);
    statsRenderSelectedMtbRoute(analyses.find(item => String(item.route.id) === select.value) || null);
}

function statsRenderSelectedMtbRoute(analysis) {
    const analyses = analysis ? [analysis] : [];
    const summary = statsAggregate(analyses);
    statsRenderPerformance(summary, analyses);
    statsRenderMtbSummary(summary);
    statsRenderProfile(analysis);
    statsRenderMtbCharts(summary, analyses);
}

function statsRenderMtbSummary(summary) {
    statsSetText('st-climb-speed', statsValue(summary.climbSpeed, 1, ' km/h'));
    statsSetText('st-downhill-speed', statsValue(summary.downhillSpeed, 1, ' km/h'));
    statsSetText('st-vam', statsValue(summary.vam, 0, ' m/h'));
    statsSetText('st-average-grade', statsValue(summary.meanGrade, 1, '%'));
    statsSetText('st-max-grade', statsValue(summary.maxGrade, 1, '%'));
    statsSetText('st-climb-time', summary.climbTimeSec ? fmtDur(summary.climbTimeSec) : '--');
    statsSetText('st-downhill-time', summary.downhillTimeSec ? fmtDur(summary.downhillTimeSec) : '--');
    statsSetText('st-downhill-total', summary.descentSampleCount ? `${Math.round(summary.descentM)} m` : '--');
    statsSetText('st-ascent-total', summary.ascentSampleCount ? `${Math.round(summary.ascentM)} m` : '--');
    statsSetText('st-max-altitude', Number.isFinite(summary.maxAltitude) ? `${Math.round(summary.maxAltitude)} m` : '--');
    statsSetText('st-min-altitude', Number.isFinite(summary.minAltitude) ? `${Math.round(summary.minAltitude)} m` : '--');
}

function statsRenderMtbCharts(summary, analyses) {
    statsUpdateChart(statsMtbSpeedChart, ['Subiendo', 'Bajando'], [
        summary.climbSpeed,
        summary.downhillSpeed
    ]);

    const gradeLabels = ['< −10%', '−10 a −3%', '−3 a 3%', '3 a 10%', '> 10%'];
    const gradeValues = summary.gradeDistanceKm > 0
        ? [
            summary.gradeDistributionKm.steepDownhill,
            summary.gradeDistributionKm.downhill,
            summary.gradeDistributionKm.flat,
            summary.gradeDistributionKm.climb,
            summary.gradeDistributionKm.steepClimb
        ]
        : gradeLabels.map(() => null);
    statsUpdateChart(statsGradeChart, gradeLabels, gradeValues);

    const hasClimbTime = summary.climbTimeSec > 0;
    const hasDownhillTime = summary.downhillTimeSec > 0;
    statsUpdateChart(statsClimbTimeChart, ['Ascenso', 'Descenso'], [
        hasClimbTime ? summary.climbTimeSec / 60 : null,
        hasDownhillTime ? summary.downhillTimeSec / 60 : null
    ]);

    const selected = analyses[0] || null;
    statsUpdateChart(
        statsVamChart,
        selected ? [selected.route.name || 'Ruta seleccionada'] : [],
        selected ? [selected.vam] : []
    );
}

function statsRenderProfile(analysis) {
    if (!statsProfileChart) return;
    const points = analysis ? analysis.profile : [];
    const hasAltitude = points.some(point => Number.isFinite(point.y));
    statsProfileChart.data.datasets[0].data = hasAltitude ? points : [];
    statsProfileChart.update('none');
    statsSetText('stats-profile-point', hasAltitude
        ? 'Toca o selecciona un punto del perfil para consultar altitud, pendiente, velocidad, distancia y tiempo.'
        : 'Esta ruta no contiene datos de altitud.');
}

function statsProfilePointText(point) {
    const values = [
        `Distancia: ${Number.isFinite(point.x) ? point.x.toFixed(2) + ' km' : '--'}`,
        `Altitud: ${Number.isFinite(point.altitude) ? Math.round(point.altitude) + ' m' : '--'}`,
        `Pendiente: ${Number.isFinite(point.slope) ? point.slope.toFixed(1) + '%' : '--'}`,
        `Velocidad: ${Number.isFinite(point.speed) ? point.speed.toFixed(1) + ' km/h' : '--'}`,
        `Tiempo: ${Number.isFinite(point.timeSec) ? fmtDur(point.timeSec) : '--'}`
    ];
    statsSetText('stats-profile-point', values.join(' · '));
}

function statsPeriodBuckets(period, analyses) {
    const now = new Date();
    const dated = analyses.map(item => ({
        item,
        date: new Date(item.route.startedAt)
    })).filter(entry => Number.isFinite(entry.date.getTime()));
    let labels = [];
    let buckets = [];
    const addBuckets = (count, labelForIndex) => {
        labels = Array.from({ length: count }, (_, index) => labelForIndex(index));
        buckets = Array.from({ length: count }, () => []);
    };

    if (period === 'today') {
        addBuckets(4, index => `${String(index * 6).padStart(2, '0')}–${String(index * 6 + 6).padStart(2, '0')}`);
        dated.forEach(({ item, date }) => {
            if (date.toDateString() === now.toDateString()) buckets[Math.min(3, Math.floor(date.getHours() / 6))].push(item);
        });
    } else if (period === 'weekly') {
        const start = statsPeriodStart('weekly', now);
        addBuckets(7, index => ['L', 'M', 'X', 'J', 'V', 'S', 'D'][index]);
        dated.forEach(({ item, date }) => {
            const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
            const weekStart = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
            const index = Math.round((day - weekStart) / 86400000);
            if (index >= 0 && index < buckets.length) buckets[index].push(item);
        });
    } else if (period === 'monthly') {
        const weekCount = Math.ceil(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() / 7);
        addBuckets(weekCount, index => `S${index + 1}`);
        dated.forEach(({ item, date }) => {
            if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()) {
                buckets[Math.floor((date.getDate() - 1) / 7)].push(item);
            }
        });
    } else if (period === 'yearly') {
        addBuckets(12, index => new Date(now.getFullYear(), index, 1)
            .toLocaleDateString('es-ES', { month: 'short' }));
        dated.forEach(({ item, date }) => {
            if (date.getFullYear() === now.getFullYear()) buckets[date.getMonth()].push(item);
        });
    } else if (dated.length) {
        const earliest = dated.reduce((min, entry) => Math.min(min, entry.date.getTime()), Infinity);
        const start = new Date(earliest);
        start.setDate(1);
        start.setHours(0, 0, 0, 0);
        const count = (now.getFullYear() - start.getFullYear()) * 12 + now.getMonth() - start.getMonth() + 1;
        addBuckets(Math.max(0, count), index => new Date(start.getFullYear(), start.getMonth() + index, 1)
            .toLocaleDateString('es-ES', { month: 'short', year: '2-digit' }));
        dated.forEach(({ item, date }) => {
            const index = (date.getFullYear() - start.getFullYear()) * 12 + date.getMonth() - start.getMonth();
            if (index >= 0 && index < buckets.length) buckets[index].push(item);
        });
    }
    return { labels, buckets };
}

function statsDashboardPeriodBuckets(period, analyses, now = new Date()) {
    if (period !== 'weekly') return statsPeriodBuckets(period, analyses);
    const start = statsDashboardWeeklyStart(now);
    const labels = [];
    const buckets = Array.from({ length: 7 }, () => []);
    for (let index = 0; index < buckets.length; index++) {
        const date = new Date(start);
        date.setDate(start.getDate() + index);
        const label = date.toLocaleDateString('es-ES', { weekday: 'short' }).replace(/\.$/, '');
        labels.push(label.charAt(0).toUpperCase() + label.slice(1));
    }
    analyses.forEach(item => {
        const time = statsDate(item.route.startedAt);
        if (!Number.isFinite(time)) return;
        const date = new Date(time);
        date.setHours(0, 0, 0, 0);
        const index = Math.round((date.getTime() - start.getTime()) / 86400000);
        if (index >= 0 && index < buckets.length) buckets[index].push(item);
    });
    return { labels, buckets };
}

function statsPeriodChartData(buckets, metric) {
    const values = buckets.map(items => {
        if (metric === 'activityCount') return items.length;
        if (metric === 'distanceKm') return items.reduce((sum, item) => sum + item.distanceKm, 0);
        if (metric === 'ascentM') {
            if (!items.length) return 0;
            const available = items.filter(item => item.ascentAvailable);
            return available.length ? available.reduce((sum, item) => sum + item.ascentM, 0) : null;
        }
        if (metric === 'averageSpeed') {
            const distance = items.reduce((sum, item) => sum + item.distanceKm, 0);
            const movingTime = items.reduce((sum, item) => sum + item.movingTimeSec, 0);
            return movingTime > 0 ? distance / (movingTime / 3600) : null;
        }
        const speeds = items.map(item => item.maxSpeed).filter(Number.isFinite);
        return speeds.length ? speeds.reduce((max, value) => Math.max(max, value), -Infinity) : null;
    });
    return values;
}

function statsUpdateChart(chart, labels, values) {
    if (!chart) return;
    chart.data.labels = labels;
    chart.data.datasets[0].data = values;
    chart.update('none');
}

function statsRenderOverviewCharts(analyses) {
    if (!statsChart) return;
    const { labels, buckets } = statsPeriodBuckets(statsPeriod, analyses);
    statsUpdateChart(statsChart, labels, statsPeriodChartData(buckets, 'distanceKm'));
    statsUpdateChart(statsAscentChart, labels, statsPeriodChartData(buckets, 'ascentM'));
    statsUpdateChart(statsActivityChart, labels, statsPeriodChartData(buckets, 'activityCount'));
    statsSetText('stats-activity-title', statsPeriod === 'today'
        ? 'Actividad por hora'
        : statsPeriod === 'weekly' ? 'Actividad semanal' : 'Actividad mensual');
    if (statsSpeedChart) {
        statsSpeedChart.data.labels = labels;
        statsSpeedChart.data.datasets[0].data = statsPeriodChartData(buckets, 'averageSpeed');
        statsSpeedChart.data.datasets[1].data = statsPeriodChartData(buckets, 'maxSpeed');
        statsSpeedChart.update('none');
    }
}

async function statsEditWeeklyGoal() {
    let currentGoal = Number(localStorage.getItem('mtb_pro_weekly_goal_km'));
    if (!Number.isInteger(currentGoal) || currentGoal < 5 || currentGoal > 1000) currentGoal = 100;
    const response = await modal({
        title: 'Objetivo semanal',
        message: 'Elige un objetivo de distancia entre 5 y 1000 km. Se aplica a tus últimos 7 días.',
        input: String(currentGoal),
        ok: 'Guardar',
        cancel: 'Cancelar'
    });
    if (response === null || response === false) return false;
    const goal = Number(String(response).trim());
    if (!Number.isInteger(goal) || goal < 5 || goal > 1000) {
        toast('El objetivo debe ser un número entero entre 5 y 1000 km.');
        return false;
    }
    try {
        localStorage.setItem('mtb_pro_weekly_goal_km', String(goal));
    } catch (error) {
        console.error('No se pudo guardar el objetivo semanal:', error);
        toast('No se pudo guardar el objetivo semanal en este dispositivo.');
        return false;
    }
    if (typeof queueCloudPreferencesSync === 'function') queueCloudPreferencesSync();
    statsRenderDashboard();
    toast(`Objetivo semanal actualizado: ${goal} km.`);
    return true;
}

function statsRenderDashboard() {
    const now = new Date();
    const weeklyRides = statsDashboardWeeklyRides(now);
    const weeklyAnalyses = weeklyRides.map(statsAnalyzeRoute);
    const summary = statsAggregate(weeklyAnalyses);
    const performanceRides = statsDashboardPeriod === 'weekly'
        ? weeklyRides
        : statsRangeRides('monthly');
    const performanceAnalyses = statsDashboardPeriod === 'weekly'
        ? weeklyAnalyses
        : performanceRides.map(statsAnalyzeRoute);
    const distance = $('home-week-distance');
    const ascent = $('home-week-ascent');
    const moving = $('home-week-time');
    const speed = $('home-week-speed');
    if (distance) distance.textContent = `${summary.distanceKm.toFixed(1)} km`;
    let goal = Number(localStorage.getItem('mtb_pro_weekly_goal_km'));
    if (!Number.isFinite(goal) || goal < 5 || goal > 1000) goal = 100;
    const goalTarget = $('home-week-goal-target');
    if (goalTarget) goalTarget.textContent = `${goal} km`;
    const goalProgress = $('home-week-goal-progress');
    const goalCaption = $('home-week-goal-caption');
    if (goalProgress) {
        goalProgress.max = goal;
        goalProgress.value = Math.min(goal, summary.distanceKm);
        goalProgress.setAttribute('aria-label', `${Math.round(summary.distanceKm / goal * 100)} por ciento del objetivo de 7 días`);
    }
    if (goalCaption) goalCaption.textContent = `${summary.distanceKm.toFixed(1)} de ${goal} km en los últimos 7 días${summary.distanceKm >= goal ? ' · objetivo logrado' : ''}`;
    if (ascent) ascent.textContent = summary.ascentSampleCount ? `${Math.round(summary.ascentM)} m` : '0 m';
    if (moving) moving.textContent = summary.movingTimeSec ? fmtDur(summary.movingTimeSec) : '0 h';
    if (speed) speed.textContent = Number.isFinite(summary.averageSpeed) ? `${summary.averageSpeed.toFixed(1)} km/h` : '— km/h';
    const count = $('home-week-rides');
    const ring = $('home-week-ride-count');
    const activityKm = $('home-week-activity-km');
    if (count) count.textContent = String(summary.rideCount);
    if (ring) ring.textContent = String(summary.rideCount);
    if (activityKm) activityKm.textContent = `${summary.distanceKm.toFixed(1)} km`;
    const isMonthly = statsDashboardPeriod === 'monthly';
    statsSetText('home-performance-title', `Rendimiento ${isMonthly ? 'mensual' : 'semanal'}`);
    statsSetText('home-performance-foot-label', `Salidas ${isMonthly ? 'este mes' : 'en los últimos 7 días'}`);
    const dashboardCanvas = $('home-distance-chart');
    if (dashboardCanvas) {
        dashboardCanvas.setAttribute('aria-label', isMonthly
            ? 'Distancia recorrida por semana este mes'
            : 'Distancia recorrida por día en los últimos 7 días');
    }
    document.querySelectorAll('[data-dashboard-period]').forEach(button => {
        const active = button.dataset.dashboardPeriod === statsDashboardPeriod;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    if (statsDashboardChart) {
        const { labels, buckets } = statsDashboardPeriodBuckets(statsDashboardPeriod, performanceAnalyses, now);
        statsDashboardChart.data.labels = labels;
        statsDashboardChart.data.datasets[0].data = statsPeriodChartData(buckets, 'distanceKm');
        statsDashboardChart.update('none');
    }
    if (typeof dashboardRender === 'function') dashboardRender();
}

function statsSetDashboardPeriod(period) {
    if (period !== 'weekly' && period !== 'monthly') return;
    statsDashboardPeriod = period;
    document.querySelectorAll('[data-dashboard-period]').forEach(button => {
        const active = button.dataset.dashboardPeriod === period;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    statsRenderDashboard();
}

function statsMetricSummary(analyses) {
    return statsAggregate(analyses);
}

function statsPreviousRanges(now = new Date()) {
    const ranges = [];
    for (const [period, label] of [['weekly', 'Semana'], ['monthly', 'Mes'], ['yearly', 'Año']]) {
        const start = statsPeriodStart(period, now);
        const elapsed = now.getTime() - start.getTime();
        const previousStart = new Date(start);
        if (period === 'weekly') previousStart.setDate(previousStart.getDate() - 7);
        else if (period === 'monthly') previousStart.setMonth(previousStart.getMonth() - 1);
        else previousStart.setFullYear(previousStart.getFullYear() - 1);
        const previousEnd = new Date(previousStart.getTime() + elapsed);
        ranges.push({
            label,
            current: statsRangeRidesBetween(start, now),
            previous: statsRangeRidesBetween(previousStart, previousEnd)
        });
    }
    return ranges;
}

function statsRangeRidesBetween(start, end) {
    return savedRoutes.filter(route => {
        if (!route || route.kind === 'imported') return false;
        const time = statsDate(route.startedAt);
        return Number.isFinite(time) && time >= start.getTime() && time < end.getTime();
    }).map(statsAnalyzeRoute);
}

function statsRenderComparisons() {
    const container = $('stats-comparisons');
    container.replaceChildren();
    statsPreviousRanges().forEach(range => {
        const current = statsMetricSummary(range.current);
        const previous = statsMetricSummary(range.previous);
        const card = document.createElement('div');
        card.className = 'stats-comparison';
        const title = document.createElement('strong');
        title.textContent = `${range.label} actual frente a anterior`;
        card.appendChild(title);
        [
            ['Distancia', current.distanceKm, previous.distanceKm, ' km'],
            ['Tiempo en movimiento', current.movingTimeSec, previous.movingTimeSec, ' s'],
            ['Desnivel positivo', current.ascentM, previous.ascentM, ' m',
                current.ascentSampleCount > 0, previous.ascentSampleCount > 0],
            ['Desnivel negativo', current.descentM, previous.descentM, ' m',
                current.descentSampleCount > 0, previous.descentSampleCount > 0],
            ['Velocidad media', current.averageSpeed, previous.averageSpeed, ' km/h'],
            ['Salidas', current.rideCount, previous.rideCount, ' salidas'],
            ['Duración media', current.averageDuration, previous.averageDuration, ' s'],
            ['VAM', current.vam, previous.vam, ' m/h']
        ].forEach(([label, currentValue, previousValue, unit, currentAvailable = true, previousAvailable = true]) => {
            const row = document.createElement('span');
            const hasCurrentData = currentAvailable && Number.isFinite(currentValue);
            const hasPreviousData = previousAvailable && Number.isFinite(previousValue);
            let change = '';
            if (hasCurrentData) {
                if (!hasPreviousData) change = 'sin datos comparables en el periodo anterior';
                else if (previousValue > 0) {
                    const percent = (currentValue - previousValue) / previousValue * 100;
                    change = `${percent >= 0 ? '+' : ''}${percent.toFixed(0)}%`;
                } else if (currentValue > 0) change = 'nuevo';
                else change = '0%';
            }
            const renderedCurrent = !hasCurrentData
                ? 'Sin datos'
                : unit === ' s' ? fmtDur(currentValue) : `${currentValue.toFixed(unit === ' km' || unit === ' km/h' ? 1 : 0)}${unit}`;
            row.textContent = change
                ? `${label}: ${renderedCurrent} (${change})`
                : `${label}: ${renderedCurrent}`;
            card.appendChild(row);
        });
        container.appendChild(card);
    });
}

function statsRenderEvolutionSummary() {
    const container = $('stats-evolution-summary');
    container.replaceChildren();
    const now = new Date();
    const ranges = [
        ['Esta semana', statsPeriodStart('weekly', now)],
        ['Este mes', statsPeriodStart('monthly', now)]
    ];
    ranges.forEach(([label, start]) => {
        const summary = statsAggregate(statsRangeRidesBetween(start, new Date(now.getTime() + 1)));
        const period = document.createElement('div');
        period.className = 'stats-evolution-period-summary';
        const heading = document.createElement('h4');
        heading.textContent = label;
        const grid = document.createElement('div');
        grid.className = 'stats-grid stats-evolution-kpis';
        const values = [
            ['Distancia', `${summary.distanceKm.toFixed(1)} km`],
            ['Desnivel positivo', summary.ascentSampleCount ? `+${Math.round(summary.ascentM)} m` : '--'],
            ['Desnivel negativo', summary.descentSampleCount ? statsDescentValue(summary.descentM) : '--'],
            ['Salidas', String(summary.rideCount)],
            ['Duración media', summary.rideCount ? fmtDur(summary.averageDuration) : '--'],
            ['Velocidad media', statsValue(summary.averageSpeed, 1, ' km/h')],
            ['VAM', statsValue(summary.vam, 0, ' m/h')]
        ];
        values.forEach(([metricName, value]) => {
            const box = document.createElement('div');
            box.className = 'stat-box';
            const metric = document.createElement('div');
            metric.className = 'v';
            metric.textContent = value;
            const caption = document.createElement('div');
            caption.className = 'l';
            caption.textContent = metricName;
            box.append(metric, caption);
            grid.appendChild(box);
        });
        period.append(heading, grid);
        container.appendChild(period);
    });
}

function statsEvolutionPeriods(period, now = new Date()) {
    if (period === 'weekly') {
        const start = statsPeriodStart('weekly', now);
        start.setDate(start.getDate() - 77);
        return Array.from({ length: 12 }, (_, index) => {
            const date = new Date(start);
            date.setDate(start.getDate() + index * 7);
            return date;
        });
    }
    const start = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    return Array.from({ length: 12 }, (_, index) =>
        new Date(start.getFullYear(), start.getMonth() + index, 1));
}

function statsEvolutionValue(analyses, metric) {
    if (metric === 'activityCount') return analyses.length;
    if (metric === 'distance') return analyses.reduce((sum, item) => sum + item.distanceKm, 0);
    if (metric === 'ascent') {
        if (!analyses.length) return 0;
        const available = analyses.filter(item => item.ascentAvailable);
        return available.length ? available.reduce((sum, item) => sum + item.ascentM, 0) : null;
    }
    if (metric === 'descent') {
        if (!analyses.length) return 0;
        const available = analyses.filter(item => item.descentAvailable);
        return available.length ? available.reduce((sum, item) => sum + item.descentM, 0) : null;
    }
    if (metric === 'speed') {
        const distance = analyses.reduce((sum, item) => sum + item.distanceKm, 0);
        const moving = analyses.reduce((sum, item) => sum + item.movingTimeSec, 0);
        return moving > 0 ? distance / (moving / 3600) : null;
    }
    if (metric === 'duration') {
        const moving = analyses.reduce((sum, item) => sum + item.movingTimeSec, 0);
        return moving > 0 ? moving / analyses.length / 60 : null;
    }
    const climbing = analyses.filter(item => Number.isFinite(item.vamAscentM) && item.climbTimeSec > 0);
    const climbingTime = climbing.reduce((sum, item) => sum + item.climbTimeSec, 0);
    const climbingAscent = climbing.reduce((sum, item) => sum + item.vamAscentM, 0);
    return climbingTime > 0 ? climbingAscent / (climbingTime / 3600) : null;
}

function statsRenderEvolutionChart() {
    if (!statsEvolutionChart) return;
    const now = new Date();
    const period = $('stats-evolution-period').value;
    const metric = $('stats-evolution-metric').value;
    const periods = statsEvolutionPeriods(period, now);
    const firstPeriod = periods[0];
    const records = savedRoutes.filter(route => route && route.kind !== 'imported').map(route => {
        const time = statsDate(route.startedAt);
        return { route, time, analysis: statsAnalyzeRoute(route) };
    }).filter(item => Number.isFinite(item.time) && item.time >= firstPeriod.getTime());
    const buckets = periods.map(() => []);
    records.forEach(item => {
        const date = new Date(item.time);
        const bucketIndex = period === 'weekly'
            ? Math.round((statsPeriodStart('weekly', date).getTime() - firstPeriod.getTime()) / (7 * 86400000))
            : (date.getFullYear() - firstPeriod.getFullYear()) * 12 + date.getMonth() - firstPeriod.getMonth();
        if (bucketIndex >= 0 && bucketIndex < buckets.length) buckets[bucketIndex].push(item.analysis);
    });
    const metricLabels = {
        distance: 'Distancia (km)',
        speed: 'Velocidad media (km/h)',
        ascent: 'Desnivel positivo (m)',
        descent: 'Desnivel negativo (m)',
        activityCount: 'Salidas',
        duration: 'Duración media en movimiento (min)',
        vam: 'VAM (m/h)'
    };
    const labels = periods.map(date => period === 'weekly'
        ? date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })
        : date.toLocaleDateString('es-ES', { month: 'short', year: '2-digit' }));
    statsEvolutionChart.data.labels = labels;
    statsEvolutionChart.data.datasets[0].label = metricLabels[metric];
    statsEvolutionChart.data.datasets[0].data = buckets.map(items => statsEvolutionValue(items, metric));
    statsEvolutionChart.update('none');
}

function statsRideDateKey(route) {
    const time = statsDate(route.startedAt);
    if (!Number.isFinite(time)) return '';
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function statsRenderRecords() {
    const fullHistory = savedRoutes.filter(route => route && route.kind !== 'imported').map(statsAnalyzeRoute);
    const records = $('stats-records');
    records.replaceChildren();
    const routeNamesSummary = items => {
        const names = [...new Set(items.map(item => item.route.name || 'Salida'))];
        if (!names.length) return '';
        const visibleNames = names.slice(0, 3).join(', ');
        return `Rutas: ${visibleNames}${names.length > 3 ? ` y ${names.length - 3} más` : ''}`;
    };
    const renderRecord = (label, item = null, value = '', context = '') => {
        const row = document.createElement('div');
        row.className = 'stats-record';
        const heading = document.createElement('div');
        heading.className = 'stats-record-heading';
        if (item || context) {
            const medal = document.createElement('span');
            medal.className = 'stats-record-medal';
            medal.setAttribute('aria-hidden', 'true');
            medal.textContent = '🏅';
            heading.appendChild(medal);
        }
        const title = document.createElement('strong');
        title.textContent = label;
        heading.appendChild(title);
        const detail = document.createElement('span');
        detail.textContent = item
            ? `${value} · Ruta: ${item.route.name || 'Salida'} · ${fmtDate(item.route.startedAt)}`
            : (context ? `${value} · ${context}` : (value || 'Sin datos suficientes'));
        row.append(heading, detail);
        records.appendChild(row);
    };
    const bestOf = (items, valueFor) => items.reduce((best, item) => {
        const value = valueFor(item);
        return Number.isFinite(value) && (!best || value > valueFor(best)) ? item : best;
    }, null);
    const longest = bestOf(fullHistory.filter(item => item.distanceKm > 0), item => item.distanceKm);
    const biggestClimb = bestOf(
        fullHistory.filter(item => item.ascentAvailable && item.ascentM > 0),
        item => item.ascentM
    );
    const longestRide = bestOf(
        fullHistory.filter(item => !item.movingTimeEstimated && item.elapsedTimeSec > 0),
        item => item.elapsedTimeSec
    );
    const fastest = bestOf(fullHistory.filter(item => item.maxSpeed > 0), item => item.maxSpeed);
    const longestClimb = bestOf(
        fullHistory.filter(item => Number.isFinite(item.longestClimbDistanceKm)),
        item => item.longestClimbDistanceKm
    );
    const bestVam = bestOf(fullHistory.filter(item => item.vam > 0), item => item.vam);

    renderRecord('Mayor distancia', longest, longest && `${longest.distanceKm.toFixed(1)} km`);
    renderRecord('Mayor desnivel positivo', biggestClimb, biggestClimb && `${Math.round(biggestClimb.ascentM)} m`);
    renderRecord('Mayor duración total', longestRide, longestRide && fmtDur(longestRide.elapsedTimeSec));
    renderRecord('Velocidad máxima GPS válida', fastest, fastest && `${fastest.maxSpeed.toFixed(1)} km/h`);
    renderRecord('Subida continua más larga', longestClimb, longestClimb
        && `${longestClimb.longestClimbDistanceKm.toFixed(2)} km · +${Math.round(longestClimb.longestClimbAscentM)} m`);
    renderRecord('Mayor VAM', bestVam, bestVam && `${Math.round(bestVam.vam)} m/h`);

    const weeklyDistances = new Map();
    fullHistory.forEach(item => {
        const time = statsDate(item.route.startedAt);
        if (!Number.isFinite(time)) return;
        const start = statsPeriodStart('weekly', new Date(time));
        const key = statsRideDateKey({ startedAt: start });
        const weekly = weeklyDistances.get(key) || { start, distanceKm: 0 };
        weekly.distanceKm += item.distanceKm;
        weeklyDistances.set(key, weekly);
    });
    const biggestWeek = [...weeklyDistances.values()].reduce((best, item) =>
        !best || item.distanceKm > best.distanceKm ? item : best, null);
    const biggestWeekItems = biggestWeek && fullHistory.filter(item => {
        const time = statsDate(item.route.startedAt);
        return Number.isFinite(time)
            && statsPeriodStart('weekly', new Date(time)).getTime() === biggestWeek.start.getTime();
    });
    renderRecord('Mayor distancia semanal', null,
        biggestWeek && biggestWeek.distanceKm > 0 ? `${biggestWeek.distanceKm.toFixed(1)} km` : '',
        biggestWeek && biggestWeek.distanceKm > 0
            ? [
                `semana del ${biggestWeek.start.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}`,
                routeNamesSummary(biggestWeekItems || [])
            ].filter(Boolean).join(' · ')
            : '');

    const dates = new Set(fullHistory.map(item => statsRideDateKey(item.route)).filter(Boolean));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dateKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    let streak = 0;
    const streakDateKeys = new Set();
    let cursor = new Date(dates.has(dateKey(today)) ? today : yesterday);
    while (dates.has(dateKey(cursor))) {
        streak++;
        streakDateKeys.add(dateKey(cursor));
        cursor.setDate(cursor.getDate() - 1);
    }
    const streakItems = fullHistory.filter(item => streakDateKeys.has(statsRideDateKey(item.route)));
    renderRecord('Racha actual', null, `${streak} ${streak === 1 ? 'día' : 'días'} consecutivos`,
        routeNamesSummary(streakItems));

}

let statsNeedsRefresh = true;

function refreshStats() {
    if (currentPage !== 1 && currentPage !== 5) {
        statsNeedsRefresh = true;
        return;
    }
    statsNeedsRefresh = false;
    if (currentPage === 5) {
        statsRenderDashboard();
        return;
    }
    const rides = statsRangeRides(statsPeriod);
    const emptyState = $('stats-empty-state');
    if (emptyState) emptyState.hidden = rides.length > 0;
    const analyses = rides.map(statsAnalyzeRoute);
    const summary = statsAggregate(analyses);
    statsRenderSummary(summary);
    statsRenderMtb(analyses);
    statsRenderOverviewCharts(analyses);
    statsRenderComparisons();
    statsRenderEvolutionSummary();
    statsRenderEvolutionChart();
    statsRenderRecords();
    statsRenderDashboard();
}

function setStatsPeriod(period) {
    if (!Object.prototype.hasOwnProperty.call(STATS_PERIOD_LABELS, period)) return;
    statsPeriod = period;
    document.querySelectorAll('[data-stats-period]').forEach(button => {
        const active = button.dataset.statsPeriod === period;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    refreshStats();
}

function setStatsSlide(index) {
    const track = $('stats-track');
    if (!track) return;
    const slideCount = track.children.length;
    if (!slideCount) return;
    activeStatsSlide = Math.max(0, Math.min(slideCount - 1, Number(index) || 0));
    track.style.transform = `translateX(-${activeStatsSlide * (100 / slideCount)}%)`;
    document.querySelectorAll('[data-stats-slide]').forEach(button => {
        const active = Number(button.dataset.statsSlide) === activeStatsSlide;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    if (typeof dashboardUpdateNav === 'function') dashboardUpdateNav(currentPage);
    if (activeStatsSlide === 0) {
        [statsChart, statsAscentChart, statsSpeedChart, statsActivityChart].forEach(chart => chart?.resize());
    }
    if (activeStatsSlide === 1) {
        [statsProfileChart, statsMtbSpeedChart, statsGradeChart, statsClimbTimeChart, statsVamChart]
            .forEach(chart => chart?.resize());
    }
    if (activeStatsSlide === 2) {
        statsEvolutionChart?.resize();
    }
}

function statsInitCharts(includeAdvancedCharts = false) {
    if (typeof Chart === 'undefined') return;
    const axis = { ticks: { color: '#aab8ca', font: { size: 10 } }, grid: { color: 'rgba(143,166,199,0.14)' } };
    if (includeAdvancedCharts && !statsChart) {
        statsChart = new Chart($('statsChart').getContext('2d'), {
            type: 'bar',
            data: { labels: [], datasets: [{
                label: 'km', data: [],
                backgroundColor: 'rgba(255,106,0,0.72)', borderColor: '#ff6a00', borderWidth: 1, borderRadius: 5
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis, y: { ...axis, beginAtZero: true } }
            }
        });
        statsAscentChart = new Chart($('stats-ascent-chart').getContext('2d'), {
            type: 'bar',
            data: { labels: [], datasets: [{
                label: 'm', data: [],
                backgroundColor: 'rgba(255,173,105,0.7)', borderColor: '#ffad69', borderWidth: 1, borderRadius: 5
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis, y: { ...axis, beginAtZero: true } }
            }
        });
        statsSpeedChart = new Chart($('stats-speed-chart').getContext('2d'), {
            type: 'line',
            data: { labels: [], datasets: [
                {
                    label: 'Media (km/h)', data: [], borderColor: '#ff8a00',
                    backgroundColor: 'rgba(85,220,231,0.14)', fill: true, tension: 0.25, pointRadius: 2
                },
                {
                    label: 'Máxima (km/h)', data: [], borderColor: '#ff8791',
                    backgroundColor: 'rgba(255,135,145,0.1)', fill: false, tension: 0.2, pointRadius: 2
                }
            ] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: true, labels: { color: '#aab8ca', boxWidth: 10, font: { size: 10 } } } },
                scales: { x: axis, y: { ...axis, beginAtZero: true } }
            }
        });
        statsActivityChart = new Chart($('stats-activity-chart').getContext('2d'), {
            type: 'bar',
            data: { labels: [], datasets: [{
                label: 'Salidas', data: [],
                backgroundColor: 'rgba(255,106,0,0.68)', borderColor: '#ff8a00', borderWidth: 1, borderRadius: 5
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis, y: { ...axis, beginAtZero: true, ticks: { ...axis.ticks, precision: 0 } } }
            }
        });
    }
    const dashboardCanvas = $('home-distance-chart');
    if (dashboardCanvas && !statsDashboardChart) {
        const context = dashboardCanvas.getContext('2d');
        const areaGradient = context.createLinearGradient(0, 0, 0, 250);
        areaGradient.addColorStop(0, 'rgba(255,145,67,.34)');
        areaGradient.addColorStop(.58, 'rgba(255,118,31,.12)');
        areaGradient.addColorStop(1, 'rgba(255,118,31,0)');
        const lineGradient = context.createLinearGradient(0, 0, 0, 250);
        lineGradient.addColorStop(0, '#ffb66d');
        lineGradient.addColorStop(1, '#ff6a1f');
        statsDashboardChart = new Chart(context, {
            type: 'line',
            data: { labels: ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'], datasets: [{
                label: 'Kilómetros', data: [], borderColor: lineGradient, backgroundColor: areaGradient,
                fill: true, tension: .4, borderWidth: 3, borderCapStyle: 'round', borderJoinStyle: 'round',
                pointRadius: item => Number(item.raw) > 0 ? 3 : 0,
                pointHoverRadius: item => Number(item.raw) > 0 ? 6 : 3,
                pointHitRadius: 12, pointBackgroundColor: '#fff0df', pointBorderColor: '#ff812f',
                pointBorderWidth: 2, pointHoverBackgroundColor: '#ffffff', pointHoverBorderColor: '#ff9b50',
                pointHoverBorderWidth: 3
            }] },
            options: {
                responsive: true, maintainAspectRatio: false, animation: { duration: 520, easing: 'easeOutQuart' },
                interaction: { mode: 'index', intersect: false },
                layout: { padding: { top: 8, right: 5, bottom: 0, left: 3 } },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        displayColors: false, backgroundColor: 'rgba(15,20,28,.96)',
                        titleColor: '#f2f5f8', bodyColor: '#ffbd7d',
                        borderColor: 'rgba(255,138,61,.38)', borderWidth: 1,
                        cornerRadius: 10, padding: 10,
                        callbacks: {
                            title: items => items.length
                                ? `${items[0].label} · ${statsDashboardPeriod === 'monthly' ? 'mes actual' : 'semana actual'}`
                                : '',
                            label: item => `${Number(item.raw || 0).toFixed(1)} km recorridos`
                        }
                    }
                },
                scales: {
                    x: {
                        border: { display: false }, grid: { display: false },
                        ticks: { color: '#9aa7b7', font: { size: 10, weight: '600' }, padding: 8, maxRotation: 0 }
                    },
                    y: {
                        beginAtZero: true, border: { display: false },
                        grid: { color: 'rgba(145,163,184,.1)', borderDash: [3, 5], drawTicks: false },
                        ticks: {
                            color: '#7f8b9b', font: { size: 9 }, maxTicksLimit: 4, padding: 8,
                            callback: value => `${value} km`
                        }
                    }
                }
            }
        });
    }
    if (includeAdvancedCharts && !statsMtbSpeedChart) {
        statsMtbSpeedChart = new Chart($('stats-mtb-speed-chart').getContext('2d'), {
            type: 'bar',
            data: { labels: [], datasets: [{
                label: 'km/h', data: [],
                backgroundColor: ['rgba(255,106,0,0.72)', 'rgba(255,173,105,0.72)'],
                borderColor: ['#ff6a00', '#ffad69'], borderWidth: 1, borderRadius: 5
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis, y: { ...axis, beginAtZero: true } }
            }
        });
        statsGradeChart = new Chart($('stats-grade-chart').getContext('2d'), {
            type: 'bar',
            data: { labels: [], datasets: [{
                label: 'Distancia (km)', data: [],
                backgroundColor: 'rgba(255,106,0,0.7)', borderColor: '#ff8a00', borderWidth: 1, borderRadius: 5
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: { ...axis, ticks: { ...axis.ticks, maxRotation: 0, minRotation: 0 } }, y: { ...axis, beginAtZero: true } }
            }
        });
        statsClimbTimeChart = new Chart($('stats-climb-time-chart').getContext('2d'), {
            type: 'bar',
            data: { labels: [], datasets: [{
                label: 'Minutos', data: [],
                backgroundColor: ['rgba(255,106,0,0.72)', 'rgba(255,173,105,0.72)'],
                borderColor: ['#ff6a00', '#ffad69'], borderWidth: 1, borderRadius: 5
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis, y: { ...axis, beginAtZero: true } }
            }
        });
        statsVamChart = new Chart($('stats-vam-chart').getContext('2d'), {
            type: 'line',
            data: { labels: [], datasets: [{
                label: 'VAM (m/h)', data: [], borderColor: '#ffad69',
                backgroundColor: 'rgba(255,173,105,0.16)', fill: true, tension: 0.25, pointRadius: 2
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis, y: { ...axis, beginAtZero: true } }
            }
        });
        statsProfileChart = new Chart($('stats-profile-chart').getContext('2d'), {
            type: 'scatter',
            data: { datasets: [{
                label: 'Altitud',
                data: [],
                showLine: true,
                spanGaps: false,
                borderColor: '#ff8a00',
                backgroundColor: 'rgba(85,220,231,0.15)',
                pointRadius: 0,
                pointHitRadius: 10,
                borderWidth: 2,
                fill: true
            }] },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                parsing: false,
                interaction: { mode: 'nearest', intersect: true },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: context => {
                                const point = context.raw;
                                return ` ${point.x.toFixed(2)} km · ${Math.round(point.y)} m`;
                            }
                        }
                    }
                },
                scales: {
                    x: { ...axis, type: 'linear', title: { display: true, text: 'Distancia (km)', color: '#aab8ca' } },
                    y: { ...axis, title: { display: true, text: 'Altitud (m)', color: '#aab8ca' } }
                },
                onClick: (event, elements) => {
                    if (elements.length) statsProfilePointText(statsProfileChart.data.datasets[0].data[elements[0].index]);
                }
            }
        });
        statsEvolutionChart = new Chart($('stats-evolution-chart').getContext('2d'), {
            type: 'line',
            data: { labels: [], datasets: [{
                label: 'km', data: [], borderColor: '#ff8a00', backgroundColor: 'rgba(255,106,0,0.15)',
                fill: true, tension: 0.25, pointRadius: 3
            }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis, y: { ...axis, beginAtZero: true } }
            }
        });
    }
}

function statsEnsureChartLibrary() {
    if (typeof Chart !== 'undefined') return Promise.resolve();
    if (statsChartLibraryPromise) return statsChartLibraryPromise;

    const script = document.createElement('script');
    script.src = 'lib/chart.umd.js';
    const loading = new Promise((resolve, reject) => {
        script.addEventListener('load', () => {
            if (typeof Chart === 'undefined') {
                statsChartLibraryPromise = null;
                reject(new Error('La biblioteca de gráficos se cargó sin inicializar Chart.'));
                return;
            }
            resolve();
        }, { once: true });
        script.addEventListener('error', () => {
            statsChartLibraryPromise = null;
            reject(new Error('No se pudo cargar la biblioteca de gráficos.'));
        }, { once: true });
    });
    statsChartLibraryPromise = loading;
    document.head.appendChild(script);
    return loading;
}

function statsLoadAdvanced() {
    if (statsAdvancedChartsInitialized) return Promise.resolve();
    return statsEnsureChartLibrary().then(() => {
        statsInitCharts(true);
        statsAdvancedChartsInitialized = true;
    });
}

function initCharts() {
    statsLoadPreferences();
    $('home-week-goal-edit')?.addEventListener('click', () => { void statsEditWeeklyGoal(); });
    document.querySelectorAll('[data-dashboard-period]').forEach(button =>
        button.addEventListener('click', () => statsSetDashboardPeriod(button.dataset.dashboardPeriod)));
    document.querySelectorAll('[data-stats-period]').forEach(button =>
        button.addEventListener('click', () => setStatsPeriod(button.dataset.statsPeriod)));
    document.querySelectorAll('[data-stats-slide]').forEach(button =>
        button.addEventListener('click', () => setStatsSlide(button.dataset.statsSlide)));
    $('stats-power-ftp').addEventListener('change', statsSavePreferences);
    $('stats-hr-max-config').addEventListener('change', statsSaveHeartRateMax);
    $('stats-profile-route').addEventListener('change', () => {
        const route = savedRoutes.find(item => String(item.id) === $('stats-profile-route').value);
        statsRenderSelectedMtbRoute(route ? statsAnalyzeRoute(route) : null);
    });
    $('stats-evolution-period').addEventListener('change', statsRenderEvolutionChart);
    $('stats-evolution-metric').addEventListener('change', statsRenderEvolutionChart);
    const loadDashboardCharts = () => {
        statsEnsureChartLibrary().then(() => {
            statsInitCharts(false);
            refreshStats();
        }).catch(error => {
            console.error(error);
            toast('No se pudieron cargar las gráficas.');
        });
    };
    if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(loadDashboardCharts, { timeout: 1500 });
    } else {
        setTimeout(loadDashboardCharts, 0);
    }
    refreshStats();
}

// ============================================================
