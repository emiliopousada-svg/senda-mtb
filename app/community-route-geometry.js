'use strict';

const CommunityRouteGeometry = (() => {
    const TRIM_METERS = 150;
    const ELEVATION_SIMPLIFY_TOLERANCE_M = 5;
    const MAX_PUBLISHED_TRACK_POINTS = 3000;

    function distance(a, b) {
        return MTBGeoDistance.distanceMeters(a, b);
    }

    function recordLines(record) {
        try {
            const lines = typeof record.trackJson === 'string' ? JSON.parse(record.trackJson) : record.trackJson;
            if (!Array.isArray(lines) || !lines.length || !lines.every(line => Array.isArray(line) && line.length > 1 &&
                line.every(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])))) return null;
            return lines;
        } catch (error) {
            return null;
        }
    }

    function distanceToRoute(position, lines) {
        let nearest = Infinity;
        lines.forEach(line => line.forEach(point => {
            nearest = Math.min(nearest, distance(position, point));
        }));
        return nearest;
    }

    function distanceToBounds(position, record) {
        const minLat = Number(record.minLat), maxLat = Number(record.maxLat);
        const minLng = Number(record.minLng), maxLng = Number(record.maxLng);
        if (![minLat, maxLat, minLng, maxLng].every(Number.isFinite)) return Infinity;
        const nearest = [
            Math.max(minLat, Math.min(maxLat, position[0])),
            Math.max(minLng, Math.min(maxLng, position[1]))
        ];
        return distance(position, nearest) / 1000;
    }

    function rawSegments(points, includeElevation = false) {
        const lines = [];
        let current = [];
        for (const point of points || []) {
            if (point === null) {
                if (current.length) lines.push(current);
                current = [];
                continue;
            }
            if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
            if (point[5] === 1 && current.length) {
                lines.push(current);
                current = [];
            }
            if (includeElevation) {
                current.push([point[0], point[1], elevationValue(point)]);
            } else {
                current.push([point[0], point[1]]);
            }
        }
        if (current.length) lines.push(current);
        return lines.filter(line => line.length > 1);
    }

    function elevationValue(point) {
        if (!Array.isArray(point) || point.length < 3 || point[2] == null || point[2] === '') return null;
        const altitude = Number(point[2]);
        return Number.isFinite(altitude) && altitude >= -500 && altitude <= 9000 ? altitude : null;
    }

    function elevationProfile(lines, options = {}) {
        const bridgeMissingElevation = options.bridgeMissingElevation === true;
        const segments = [];
        let distanceM = 0;
        let ascentM = 0;

        for (const line of lines || []) {
            const tracker = MTBStatisticsEngine.createElevationTracker();
            let previousPoint = null;
            let segment = [];
            const finishSegment = () => {
                if (segment.length > 1) segments.push(segment);
                segment = [];
            };

            for (const point of line || []) {
                if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
                    tracker.add(null);
                    finishSegment();
                    previousPoint = null;
                    continue;
                }
                if (previousPoint) distanceM += distance(previousPoint, point);
                previousPoint = point;

                const altitude = elevationValue(point);
                const smoothedAltitude = altitude !== null
                    ? tracker.add(altitude)
                    : tracker.add(null);
                if (smoothedAltitude === null) {
                    if (!bridgeMissingElevation) finishSegment();
                    continue;
                }
                segment.push({ distanceM, altitude: smoothedAltitude });
            }
            finishSegment();
            ascentM += tracker.gain;
        }

        const samples = segments.flat();
        if (!samples.length) return null;
        return {
            segments,
            distanceM,
            ascentM,
            minAltitude: Math.min(...samples.map(point => point.altitude)),
            maxAltitude: Math.max(...samples.map(point => point.altitude)),
            sampleCount: samples.length
        };
    }

    function trimStart(lines, meters) {
        const result = lines.map(line => line.map(point => point.slice()));
        let remaining = meters;
        while (result.length && remaining > 0) {
            const line = result[0];
            if (line.length < 2) { result.shift(); continue; }
            let passed = 0, index = 1;
            while (index < line.length) {
                const length = distance(line[index - 1], line[index]);
                if (passed + length >= remaining) break;
                passed += length;
                index++;
            }
            if (index >= line.length) {
                remaining -= passed;
                result.shift();
                continue;
            }
            const a = line[index - 1], b = line[index];
            const length = distance(a, b) || 1;
            const fraction = Math.max(0, Math.min(1, (remaining - passed) / length));
            const cut = [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
            if (a.length > 2 || b.length > 2) {
                const startAltitude = a[2] == null ? null : Number(a[2]);
                const endAltitude = b[2] == null ? null : Number(b[2]);
                cut.push(Number.isFinite(startAltitude) && Number.isFinite(endAltitude)
                    ? startAltitude + (endAltitude - startAltitude) * fraction
                    : null);
            }
            result[0] = [cut].concat(line.slice(index));
            remaining = 0;
        }
        return result.filter(line => line.length > 1);
    }

    function trimEnds(lines, meters) {
        const trimmed = trimStart(lines, meters);
        return trimStart(
            trimmed.slice().reverse().map(line => line.slice().reverse()),
            meters
        ).reverse().map(line => line.slice().reverse());
    }

    function excludeZones(lines, zones, radiusMeters) {
        const validZones = (zones || []).map(zone => Array.isArray(zone) ? zone : [zone.lat, zone.lng])
            .filter(zone => Number.isFinite(zone[0]) && zone[0] >= -90 && zone[0] <= 90
                && Number.isFinite(zone[1]) && zone[1] >= -180 && zone[1] <= 180);
        if (!validZones.length || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
            return (lines || []).map(line => line.map(point => point.slice())).filter(line => line.length > 1);
        }

        const interpolate = (a, b, fraction) => {
            const point = [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
            if (a.length > 2 || b.length > 2) {
                const startAltitude = a[2] == null ? null : Number(a[2]);
                const endAltitude = b[2] == null ? null : Number(b[2]);
                point.push(Number.isFinite(startAltitude) && Number.isFinite(endAltitude)
                    ? startAltitude + (endAltitude - startAltitude) * fraction
                    : null);
            }
            return point;
        };
        const excludedIntervals = (a, b) => {
            const intervals = [];
            validZones.forEach(zone => {
                const latScale = 110540;
                const lonScale = 111320 * Math.cos(zone[0] * Math.PI / 180);
                const longitudeDelta = value => ((value - zone[1] + 540) % 360) - 180;
                const ax = longitudeDelta(a[1]) * lonScale;
                const ay = (a[0] - zone[0]) * latScale;
                const dx = longitudeDelta(b[1]) * lonScale - ax;
                const dy = (b[0] - a[0]) * latScale;
                const quadraticA = dx * dx + dy * dy;
                if (quadraticA === 0) return;
                const quadraticB = 2 * (ax * dx + ay * dy);
                const quadraticC = ax * ax + ay * ay - radiusMeters * radiusMeters;
                const discriminant = quadraticB * quadraticB - 4 * quadraticA * quadraticC;
                if (discriminant < 0) {
                    if (quadraticC <= 0) intervals.push([0, 1]);
                    return;
                }
                const root = Math.sqrt(discriminant);
                const start = Math.max(0, (-quadraticB - root) / (2 * quadraticA));
                const end = Math.min(1, (-quadraticB + root) / (2 * quadraticA));
                if (start <= end) intervals.push([start, end]);
            });
            intervals.sort((a, b) => a[0] - b[0]);
            return intervals.reduce((merged, interval) => {
                const previous = merged[merged.length - 1];
                if (previous && interval[0] <= previous[1]) previous[1] = Math.max(previous[1], interval[1]);
                else merged.push(interval.slice());
                return merged;
            }, []);
        };
        const result = [];
        (lines || []).forEach(line => {
            let current = [];
            const finish = () => {
                if (current.length > 1) result.push(current);
                current = [];
            };
            const append = point => {
                const previous = current[current.length - 1];
                if (!previous || distance(previous, point) > 0.01) current.push(point);
            };
            for (let index = 1; index < line.length; index++) {
                const a = line[index - 1], b = line[index];
                const intervals = excludedIntervals(a, b);
                let cursor = 0;
                intervals.forEach(([start, end]) => {
                    if (start > cursor) {
                        append(interpolate(a, b, cursor));
                        append(interpolate(a, b, start));
                    }
                    finish();
                    cursor = Math.max(cursor, end);
                });
                if (cursor < 1) {
                    append(interpolate(a, b, cursor));
                    append(b);
                } else {
                    finish();
                }
            }
            finish();
        });
        return result;
    }

    function simplify(
        line,
        toleranceMeters,
        elevationToleranceMeters = ELEVATION_SIMPLIFY_TOLERANCE_M
    ) {
        if (line.length <= 2) return line;
        const lat0 = line.reduce((sum, point) => sum + point[0], 0) / line.length;
        const xScale = Math.cos(lat0 * Math.PI / 180) * 111320;
        const project = point => [point[1] * xScale, point[0] * 110540];
        const sqTolerance = toleranceMeters * toleranceMeters;
        const keep = new Uint8Array(line.length);
        const keepElevation = new Uint8Array(line.length);
        const distanceFromStart = new Float64Array(line.length);
        for (let index = 1; index < line.length; index++) {
            distanceFromStart[index] = distanceFromStart[index - 1] + distance(line[index - 1], line[index]);
        }
        keep[0] = keep[line.length - 1] = 1;
        for (let index = 0; index < line.length;) {
            if (elevationValue(line[index]) === null) {
                keepElevation[index] = 1;
                while (index < line.length && elevationValue(line[index]) === null) index++;
                continue;
            }
            const start = index;
            while (index < line.length && elevationValue(line[index]) !== null) index++;
            const end = index - 1;
            keepElevation[start] = keepElevation[end] = 1;
            const elevationStack = [[start, end]];
            while (elevationStack.length) {
                const [first, last] = elevationStack.pop();
                if (last - first < 2) continue;
                const firstAltitude = elevationValue(line[first]);
                const lastAltitude = elevationValue(line[last]);
                const distanceSpan = distanceFromStart[last] - distanceFromStart[first];
                let maxDeviation = elevationToleranceMeters;
                let maxIndex = -1;
                const midpoint = (first + last) / 2;
                for (let sample = first + 1; sample < last; sample++) {
                    const fraction = distanceSpan > 0
                        ? (distanceFromStart[sample] - distanceFromStart[first]) / distanceSpan
                        : (sample - first) / (last - first);
                    const expectedAltitude = firstAltitude + (lastAltitude - firstAltitude) * fraction;
                    const deviation = Math.abs(elevationValue(line[sample]) - expectedAltitude);
                    if (deviation > maxDeviation || (maxIndex >= 0 && deviation === maxDeviation
                        && Math.abs(sample - midpoint) < Math.abs(maxIndex - midpoint))) {
                        maxDeviation = deviation;
                        maxIndex = sample;
                    }
                }
                if (maxIndex >= 0) {
                    keepElevation[maxIndex] = 1;
                    elevationStack.push([first, maxIndex], [maxIndex, last]);
                }
            }
        }
        const anchors = [0];
        for (let index = 1; index < line.length - 1; index++) {
            if (keepElevation[index]) {
                keep[index] = 1;
                anchors.push(index);
            }
        }
        anchors.push(line.length - 1);
        const stack = [];
        for (let index = anchors.length - 1; index > 0; index--) {
            stack.push([anchors[index - 1], anchors[index]]);
        }
        while (stack.length) {
            const pair = stack.pop(), first = pair[0], last = pair[1];
            const a = project(line[first]), b = project(line[last]);
            const dx = b[0] - a[0], dy = b[1] - a[1];
            let maxDeviation = 1, maxIndex = -1;
            for (let i = first + 1; i < last; i++) {
                const p = project(line[i]);
                let t = dx || dy ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy) : 0;
                t = Math.max(0, Math.min(1, t));
                const ex = p[0] - (a[0] + t * dx), ey = p[1] - (a[1] + t * dy);
                const d2 = ex * ex + ey * ey;
                const deviation = d2 / sqTolerance;
                if (deviation > maxDeviation) {
                    maxDeviation = deviation;
                    maxIndex = i;
                }
            }
            if (maxIndex >= 0) {
                keep[maxIndex] = 1;
                stack.push([first, maxIndex], [maxIndex, last]);
            }
        }
        return line.filter((point, index) => keep[index]);
    }

    function prepareUpload(route) {
        const sourceLines = rawSegments(route.points, true);
        let elevationTolerance = ELEVATION_SIMPLIFY_TOLERANCE_M;
        let lines = [];
        let count = 0;
        for (let attempt = 0; attempt < 13; attempt++) {
            lines = sourceLines.map(line => simplify(line, 8, elevationTolerance))
                .filter(line => line.length > 1);
            count = lines.reduce((sum, line) => sum + line.length, 0);
            if (count <= MAX_PUBLISHED_TRACK_POINTS) break;
            elevationTolerance *= 2;
        }
        if (count < 2) throw new Error('La ruta no tiene suficientes puntos para compartirla.');
        if (count > MAX_PUBLISHED_TRACK_POINTS) {
            throw new Error('No se pudo reducir el track a un tamaño seguro para publicarlo.');
        }
        return lines;
    }

    function bounds(lines) {
        const points = lines.flat();
        let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
        for (let i = 0; i < points.length; i++) {
            const lat = points[i][0], lng = points[i][1];
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
        }
        return { minLat, maxLat, minLng, maxLng };
    }

    return Object.freeze({
        TRIM_METERS,
        bounds,
        distance,
        distanceToBounds,
        distanceToRoute,
        elevationProfile,
        elevationValue,
        excludeZones,
        prepareUpload,
        rawSegments,
        recordLines,
        simplify,
        trimEnds
    });
})();
