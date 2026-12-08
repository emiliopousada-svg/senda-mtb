'use strict';

(function (root, factory) {
    const api = factory();
    root.MTBElevationCorrection = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const WCS_URL = 'https://servicios.idee.es/wcs-inspire/mdt';
    const SAMPLE_SPACING_M = 10;
    const MAX_SAMPLES = 20000;
    const MAX_REQUESTS = 100;
    const MAX_CHUNK_SAMPLES = 400;
    const MAX_CHUNK_CELLS = 50000;
    const CELL_SIZE_M = 5;
    const MAX_GAP_M = 1000;
    const MAX_GAP_MS = 15000;
    const MIN_ALTITUDE_M = -500;
    const MAX_ALTITUDE_M = 9000;
    const MIN_ELEVATION_STEP_M = 3;
    const MAINLAND_BOUNDS = {
        coverageId: 'Elevacion25830_5',
        minX: -19452.5,
        maxX: 1140352.5,
        minY: 3901197.5,
        maxY: 4865682.5
    };
    const CANARY_BOUNDS = {
        coverageId: 'Elevacion4083_5',
        minX: 188197.5,
        maxX: 662002.5,
        minY: 3060497.5,
        maxY: 3255102.5
    };

    function finiteCoordinateValue(value) {
        return (typeof value === 'number' && Number.isFinite(value))
            || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
    }

    function finiteCoordinate(point) {
        return Array.isArray(point)
            && finiteCoordinateValue(point[0])
            && finiteCoordinateValue(point[1])
            && Math.abs(Number(point[0])) <= 90
            && Math.abs(Number(point[1])) <= 180;
    }

    function pointTimeMs(value) {
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        if (typeof value !== 'string' || value.trim() === '') return NaN;
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric;
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : NaN;
    }

    function distanceMeters(a, b) {
        const geo = typeof globalThis !== 'undefined' ? globalThis.MTBGeoDistance : null;
        if (!geo || typeof geo.distanceMeters !== 'function') {
            throw new Error('No está disponible el cálculo de distancia para el track MDT05.');
        }
        const coordinates = point => Array.isArray(point)
            ? [point[0], point[1]]
            : [point.lat, point.lon];
        return geo.distanceMeters(coordinates(a), coordinates(b));
    }

    function flushSegment(segments, segment) {
        if (segment && segment.length) segments.push(segment);
    }

    function resampleRoute(points, spacingMeters = SAMPLE_SPACING_M) {
        if (!Array.isArray(points) || !Number.isFinite(spacingMeters) || spacingMeters < 5) return null;
        const segments = [];
        let segment = null;
        let previous = null;
        let nextSampleDistance = spacingMeters;
        let sampleCount = 0;
        let overflow = false;

        const finishSegment = () => {
            if (segment && previous) {
                const endpoint = { lat: Number(previous[0]), lon: Number(previous[1]) };
                if (distanceMeters(segment[segment.length - 1], endpoint) > 0.1) {
                    segment.push(endpoint);
                    sampleCount++;
                }
            }
            flushSegment(segments, segment);
            segment = null;
            previous = null;
            if (sampleCount > MAX_SAMPLES) overflow = true;
        };

        const begin = point => {
            finishSegment();
            if (overflow) return;
            segment = [{ lat: Number(point[0]), lon: Number(point[1]) }];
            previous = point;
            nextSampleDistance = spacingMeters;
            sampleCount++;
        };

        for (const point of points) {
            if (!finiteCoordinate(point)) {
                finishSegment();
                if (overflow) return null;
                continue;
            }
            if (point[5] === 1 || !previous) {
                begin(point);
                if (overflow) return null;
                continue;
            }

            const distance = distanceMeters(previous, point);
            const previousTime = pointTimeMs(previous[3]);
            const currentTime = pointTimeMs(point[3]);
            const timeGap = Number.isFinite(previousTime) && Number.isFinite(currentTime)
                ? currentTime - previousTime : 0;
            if (!Number.isFinite(distance) || distance > MAX_GAP_M || timeGap > MAX_GAP_MS) {
                begin(point);
                if (overflow) return null;
                continue;
            }
            if (distance === 0) {
                previous = point;
                continue;
            }

            for (let offset = nextSampleDistance; offset <= distance; offset += spacingMeters) {
                const fraction = offset / distance;
                segment.push({
                    lat: Number(previous[0]) + (Number(point[0]) - Number(previous[0])) * fraction,
                    lon: Number(previous[1]) + (Number(point[1]) - Number(previous[1])) * fraction
                });
                sampleCount++;
                if (sampleCount > MAX_SAMPLES) return null;
            }
            nextSampleDistance = (nextSampleDistance - distance) % spacingMeters;
            if (nextSampleDistance <= 0) nextSampleDistance += spacingMeters;

            previous = point;
            if (sampleCount > MAX_SAMPLES) return null;
        }

        finishSegment();
        if (overflow) return null;
        const samples = [];
        segments.forEach((items, segmentId) => {
            if (items.length < 2) return;
            items.forEach((item, index) => samples.push({
                ...item,
                segmentId,
                breakBefore: index === 0
            }));
        });
        return samples.length >= 2 && samples.length <= MAX_SAMPLES ? samples : null;
    }

    function projectUtm(lat, lon, zone) {
        const a = 6378137;
        const flattening = 1 / 298.257223563;
        const e2 = flattening * (2 - flattening);
        const ep2 = e2 / (1 - e2);
        const k0 = 0.9996;
        const latitude = lat * Math.PI / 180;
        const longitude = lon * Math.PI / 180;
        const centralMeridian = (zone * 6 - 183) * Math.PI / 180;
        const sinLat = Math.sin(latitude);
        const cosLat = Math.cos(latitude);
        const tanLat = Math.tan(latitude);
        const n = a / Math.sqrt(1 - e2 * sinLat * sinLat);
        const t = tanLat * tanLat;
        const c = ep2 * cosLat * cosLat;
        const A = cosLat * (longitude - centralMeridian);
        const e4 = e2 * e2;
        const e6 = e4 * e2;
        const m = a * (
            (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * latitude
            - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * latitude)
            + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * latitude)
            - (35 * e6 / 3072) * Math.sin(6 * latitude)
        );
        const x = 500000 + k0 * n * (
            A + (1 - t + c) * A ** 3 / 6
            + (5 - 18 * t + t * t + 72 * c - 58 * ep2) * A ** 5 / 120
        );
        const y = k0 * (
            m + n * tanLat * (
                A * A / 2
                + (5 - t + 9 * c + 4 * c * c) * A ** 4 / 24
                + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * A ** 6 / 720
            )
        );
        return { x, y };
    }

    function projectSample(sample) {
        const { lat, lon } = sample;
        const isCanaryArea = lat >= 27 && lat <= 30 && lon >= -19 && lon <= -12;
        const bounds = isCanaryArea ? CANARY_BOUNDS : MAINLAND_BOUNDS;
        const projected = projectUtm(lat, lon, isCanaryArea ? 28 : 30);
        if (projected.x < bounds.minX || projected.x > bounds.maxX
            || projected.y < bounds.minY || projected.y > bounds.maxY) return null;
        return { ...sample, ...projected, coverageId: bounds.coverageId, bounds };
    }

    function queryBounds(samples, bounds) {
        const minX = Math.max(bounds.minX, Math.floor(Math.min(...samples.map(item => item.x)) / CELL_SIZE_M) * CELL_SIZE_M - CELL_SIZE_M);
        const maxX = Math.min(bounds.maxX, Math.ceil(Math.max(...samples.map(item => item.x)) / CELL_SIZE_M) * CELL_SIZE_M + CELL_SIZE_M);
        const minY = Math.max(bounds.minY, Math.floor(Math.min(...samples.map(item => item.y)) / CELL_SIZE_M) * CELL_SIZE_M - CELL_SIZE_M);
        const maxY = Math.min(bounds.maxY, Math.ceil(Math.max(...samples.map(item => item.y)) / CELL_SIZE_M) * CELL_SIZE_M + CELL_SIZE_M);
        return { minX, maxX, minY, maxY };
    }

    function cellCount(bounds) {
        return Math.ceil((bounds.maxX - bounds.minX) / CELL_SIZE_M)
            * Math.ceil((bounds.maxY - bounds.minY) / CELL_SIZE_M);
    }

    function createQueryChunks(projectedSamples) {
        const chunks = [];
        let current = [];
        let currentCoverage = null;

        const commit = () => {
            if (!current.length) return;
            const bounds = queryBounds(current, current[0].bounds);
            chunks.push({ coverageId: current[0].coverageId, bounds, samples: current });
            current = [];
            currentCoverage = null;
        };

        for (const sample of projectedSamples) {
            if (current.length && (sample.breakBefore || sample.coverageId !== currentCoverage)) commit();
            if (!current.length) currentCoverage = sample.coverageId;
            const candidate = [...current, sample];
            const bounds = queryBounds(candidate, sample.bounds);
            if (current.length && (candidate.length > MAX_CHUNK_SAMPLES || cellCount(bounds) > MAX_CHUNK_CELLS)) {
                commit();
                currentCoverage = sample.coverageId;
            }
            current.push(sample);
        }
        commit();
        return chunks;
    }

    function parseAsciiCoverage(text) {
        if (typeof text !== 'string') throw new Error('El servicio MDT05 respondió con un formato no válido.');
        const firstPart = text.split(/--wcs/i)[1] || text;
        const lines = firstPart.split(/\r?\n/);
        const headers = {};
        let yllCornerLine = -1;
        for (let index = 0; index < lines.length; index++) {
            const match = lines[index].trim().match(/^(ncols|nrows|xllcorner|yllcorner|cellsize|dx|dy|nodata_value)\s+([-+.\deE]+)$/i);
            if (!match) continue;
            headers[match[1].toLowerCase()] = Number(match[2]);
            if (match[1].toLowerCase() === 'yllcorner') yllCornerLine = index;
        }

        const ncols = headers.ncols;
        const nrows = headers.nrows;
        const dx = headers.dx || headers.cellsize;
        const dy = headers.dy || headers.cellsize;
        let dataStart = -1;
        if (yllCornerLine >= 0) {
            for (let index = yllCornerLine + 1; index < lines.length; index++) {
                const row = lines[index].trim().split(/\s+/);
                if (row.length === ncols && row.every(value => Number.isFinite(Number(value)))) {
                    dataStart = index;
                    break;
                }
            }
        }
        if (![ncols, nrows, headers.xllcorner, headers.yllcorner, dx, dy].every(Number.isFinite)
            || ncols < 1 || nrows < 1 || dx <= 0 || dy <= 0 || dataStart < 0
            || ncols * nrows > MAX_CHUNK_CELLS) {
            throw new Error('El servicio MDT05 devolvió una cuadrícula ASCII incompleta.');
        }

        const values = [];
        for (let index = dataStart; index < lines.length && values.length < ncols * nrows; index++) {
            const line = lines[index].trim();
            if (!line || /^--wcs/i.test(line)) continue;
            const row = line.split(/\s+/).map(Number);
            if (row.length !== ncols || row.some(value => !Number.isFinite(value))) break;
            values.push(...row);
        }
        if (values.length !== ncols * nrows) {
            throw new Error('El servicio MDT05 devolvió una cuadrícula ASCII truncada.');
        }
        return {
            ncols, nrows, xllcorner: headers.xllcorner, yllcorner: headers.yllcorner,
            dx, dy, noData: headers.nodata_value, values
        };
    }

    function elevationAt(coverage, x, y) {
        const col = Math.round((x - coverage.xllcorner) / coverage.dx - 0.5);
        const row = Math.round((coverage.yllcorner + coverage.nrows * coverage.dy - y) / coverage.dy - 0.5);
        if (col < 0 || col >= coverage.ncols || row < 0 || row >= coverage.nrows) return null;
        const value = coverage.values[row * coverage.ncols + col];
        if (!Number.isFinite(value) || (Number.isFinite(coverage.noData) && value === coverage.noData)
            || value < MIN_ALTITUDE_M || value > MAX_ALTITUDE_M) return null;
        return value;
    }

    function calculateGain(samples) {
        let ascentM = 0;
        let descentM = 0;
        let segment = [];

        const flush = () => {
            if (segment.length === 2) {
                const delta = segment[1] - segment[0];
                if (delta >= MIN_ELEVATION_STEP_M) ascentM += delta;
                else if (delta <= -MIN_ELEVATION_STEP_M) descentM -= delta;
                segment = [];
                return;
            }

            let window = [];
            let reference = null;
            for (const altitude of segment) {
                window.push(altitude);
                if (window.length > 5) window.shift();
                const sorted = window.slice().sort((a, b) => a - b);
                const middle = Math.floor(sorted.length / 2);
                const smoothed = sorted.length % 2
                    ? sorted[middle]
                    : (sorted[middle - 1] + sorted[middle]) / 2;

                if (reference === null) reference = smoothed;
                else if (smoothed - reference >= MIN_ELEVATION_STEP_M) {
                    ascentM += smoothed - reference;
                    reference = smoothed;
                } else if (reference - smoothed >= MIN_ELEVATION_STEP_M) {
                    descentM += reference - smoothed;
                    reference = smoothed;
                }
            }
            segment = [];
        };

        for (const sample of samples || []) {
            if (sample && sample.breakBefore) flush();
            const rawAltitude = sample && typeof sample === 'object' ? sample.elevationM : null;
            const altitude = rawAltitude === null || rawAltitude === undefined || rawAltitude === ''
                ? NaN : Number(rawAltitude);
            if (!Number.isFinite(altitude) || altitude < MIN_ALTITUDE_M || altitude > MAX_ALTITUDE_M) {
                flush();
                continue;
            }
            segment.push(altitude);
        }
        flush();
        return { ascentM: Math.round(ascentM), descentM: Math.round(descentM) };
    }

    async function fetchChunk(chunk, fetchImpl) {
        const url = new URL(WCS_URL);
        url.searchParams.set('service', 'WCS');
        url.searchParams.set('version', '2.0.1');
        url.searchParams.set('request', 'GetCoverage');
        url.searchParams.set('coverageId', chunk.coverageId);
        url.searchParams.append('subset', `x(${chunk.bounds.minX},${chunk.bounds.maxX})`);
        url.searchParams.append('subset', `y(${chunk.bounds.minY},${chunk.bounds.maxY})`);
        url.searchParams.set('format', 'application/asc');

        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 20000) : null;
        try {
            const response = await fetchImpl(url.href, {
                headers: { Accept: 'application/asc' },
                ...(controller ? { signal: controller.signal } : {})
            });
            if (!response.ok) throw new Error(`El servicio MDT05 respondió HTTP ${response.status}.`);
            const text = await response.text();
            if (text.length > 2_000_000) throw new Error('El servicio MDT05 superó el límite de tamaño de respuesta.');
            return parseAsciiCoverage(text);
        } finally {
            if (timer !== null) clearTimeout(timer);
        }
    }

    async function calculateIgnMdt05Correction(points, options = {}) {
        const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
        if (typeof fetchImpl !== 'function') throw new Error('No está disponible la conexión al servicio MDT05.');
        const samples = resampleRoute(points, SAMPLE_SPACING_M);
        if (!samples) return null;
        const projected = samples.map((sample, index) => {
            const result = projectSample(sample);
            return result ? { ...result, index } : null;
        });
        if (projected.some(sample => !sample)) return null;
        const chunks = createQueryChunks(projected);
        if (!chunks.length || chunks.length > MAX_REQUESTS) return null;

        const elevations = new Array(projected.length);
        for (const chunk of chunks) {
            const coverage = await fetchChunk(chunk, fetchImpl);
            for (const sample of chunk.samples) {
                elevations[sample.index] = elevationAt(coverage, sample.x, sample.y);
            }
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (elevations.length !== projected.length || elevations.some(value => !Number.isFinite(value))) return null;

        const corrected = calculateGain(projected.map((sample, index) => ({
            ...sample,
            elevationM: elevations[index]
        })));
        return {
            version: 1,
            source: 'IGN MDT05',
            status: 'complete',
            sampleSpacingMeters: SAMPLE_SPACING_M,
            sampleCount: projected.length,
            computedAt: new Date().toISOString(),
            ascentM: corrected.ascentM,
            descentM: corrected.descentM
        };
    }


    const VALHALLA_SAMPLE_CHUNK_SIZE = 1500;

    async function calculateValhallaCorrection(points, options = {}) {
        const apiImpl = options.apiImpl || (typeof cloudApi === 'function' ? cloudApi : null);
        if (typeof apiImpl !== 'function') throw new Error('No está disponible la conexión con el servidor de elevación.');
        const samples = resampleRoute(points, SAMPLE_SPACING_M);
        if (!samples) return null;

        const segments = [];
        let current = [];
        for (const sample of samples) {
            if (sample.breakBefore && current.length) {
                segments.push(current);
                current = [];
            }
            current.push(sample);
        }
        if (current.length) segments.push(current);

        const elevated = [];
        let requestCount = 0;
        for (const segment of segments) {
            for (let offset = 0; offset < segment.length;) {
                let chunkSize = Math.min(VALHALLA_SAMPLE_CHUNK_SIZE, segment.length - offset);
                if (segment.length - offset - chunkSize === 1) chunkSize--;
                const chunk = segment.slice(offset, offset + chunkSize);
                if (chunk.length < 2) return null;
                requestCount++;
                if (requestCount > MAX_REQUESTS) return null;
                const result = await apiImpl('/api/mtb/elevation/height', 'POST', {
                    shape: chunk.map(sample => ({ lat: sample.lat, lon: sample.lon }))
                }, { timeoutMs: 12000 });
                if (!result || !Array.isArray(result.height) || result.height.length !== chunk.length
                    || result.height.some(value => typeof value !== 'number' || !Number.isFinite(value)
                        || value < MIN_ALTITUDE_M || value > MAX_ALTITUDE_M)) return null;
                chunk.forEach((sample, index) => elevated.push({
                    ...sample,
                    elevationM: result.height[index]
                }));
                offset += chunk.length;
            }
        }
        if (elevated.length < 2) return null;
        const corrected = calculateGain(elevated);
        return {
            version: 1,
            source: 'Valhalla DEM',
            status: 'complete',
            sampleSpacingMeters: SAMPLE_SPACING_M,
            sampleCount: elevated.length,
            computedAt: new Date().toISOString(),
            ascentM: corrected.ascentM,
            descentM: corrected.descentM
        };
    }

    async function calculatePreferredCorrection(points, options = {}) {
        try {
            const correction = await calculateValhallaCorrection(points, options);
            if (correction) return correction;
        } catch (error) {
            if (options.allowIgnFallback === false) throw error;
            console.warn('Valhalla no disponible; se utilizará el MDT05 del IGN:', error);
        }
        return calculateIgnMdt05Correction(points, options);
    }


    function normalizeCorrection(value) {
        if (!value || typeof value !== 'object' || value.version !== 1
            || !['IGN MDT05', 'Valhalla MDT05', 'Valhalla DEM'].includes(value.source) || value.status !== 'complete'
            || !Number.isFinite(value.sampleSpacingMeters)
            || value.sampleSpacingMeters < 5 || value.sampleSpacingMeters > 1000
            || !Number.isInteger(value.sampleCount) || value.sampleCount < 2
            || value.sampleCount > MAX_SAMPLES
            || !Number.isFinite(value.ascentM) || value.ascentM < 0
            || !Number.isFinite(value.descentM) || value.descentM < 0
            || !Number.isFinite(Date.parse(value.computedAt || ''))) return null;
        return {
            version: 1,
            source: value.source === 'IGN MDT05' ? 'IGN MDT05' : 'Valhalla DEM',
            status: 'complete',
            sampleSpacingMeters: value.sampleSpacingMeters,
            sampleCount: value.sampleCount,
            computedAt: new Date(Date.parse(value.computedAt)).toISOString(),
            ascentM: Math.round(value.ascentM),
            descentM: Math.round(value.descentM)
        };
    }

    return {
        calculateIgnMdt05Correction,
        calculateValhallaCorrection,
        calculatePreferredCorrection,
        normalizeCorrection,
        parseAsciiCoverage,
        projectUtm,
        resampleRoute,
        calculateGain
    };
});
