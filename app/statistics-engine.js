'use strict';

(function (root, factory) {
    const geoDistance = root.MTBGeoDistance
        || (typeof module !== 'undefined' && module.exports ? require('./geo-distance.js') : null);
    if (!geoDistance || typeof geoDistance.distanceMeters !== 'function') {
        throw new Error('MTBGeoDistance must load before MTBStatisticsEngine.');
    }
    const engine = factory(geoDistance);
    root.MTBStatisticsEngine = engine;
    if (typeof module !== 'undefined' && module.exports) module.exports = engine;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (geoDistance) {
    const DEFAULTS = {
        elevationThresholdM: 3,
        smoothingWindow: 5,
        gradeWindowM: 25,
        climbGradePercent: 3,
        maxPointSpeedMps: 25,
        maxRecordedSpeedKmh: 90,
        maxTimeDeltaSec: 30
    };
    const POWER_ESTIMATE_QUALITY = {
        minimumEstimatedSeconds: 300,
        minimumAltitudeCoverage: 0.75,
        minimumMovingTimeCoverage: 0.60,
        maximumEstimatedPeakPower: 1500
    };
    const DEFAULT_HR_ZONES = [
        { min: 0.50, max: 0.60 },
        { min: 0.60, max: 0.70 },
        { min: 0.70, max: 0.80 },
        { min: 0.80, max: 0.90 },
        { min: 0.90, max: Infinity }
    ];
    const DEFAULT_POWER_ZONES = [
        { min: 0, max: 0.55 },
        { min: 0.55, max: 0.75 },
        { min: 0.75, max: 0.90 },
        { min: 0.90, max: 1.05 },
        { min: 1.05, max: 1.20 },
        { min: 1.20, max: 1.50 },
        { min: 1.50, max: Infinity }
    ];

    function finiteNumber(value) {
        if (value == null || value === '') return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function pointTime(point) {
        const value = point[3];
        if (value == null) return NaN;
        const number = Number(value);
        if (Number.isFinite(number)) return number;
        const parsed = new Date(value).getTime();
        return Number.isFinite(parsed) ? parsed : NaN;
    }

    function calculateDistanceMeters(from, to) {
        return geoDistance.distanceMeters(from, to);
    }

    function median(values) {
        const sorted = values.slice().sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    }

    function createElevationTracker(options = {}) {
        const threshold = Number.isFinite(options.threshold) ? Math.max(0, options.threshold) : DEFAULTS.elevationThresholdM;
        const smoothingWindow = Number.isInteger(options.smoothingWindow) ? Math.max(1, options.smoothingWindow) : DEFAULTS.smoothingWindow;
        const minAltitude = Number.isFinite(options.minAltitude) ? options.minAltitude : -500;
        const maxAltitude = Number.isFinite(options.maxAltitude) ? options.maxAltitude : 9000;
        let samples = [], reference = null, ascent = 0, descent = 0;

        return {
            add(value) {
                const altitude = finiteNumber(value);
                if (altitude === null || altitude < minAltitude || altitude > maxAltitude) {
                    return null;
                }
                samples.push(altitude);
                if (samples.length > smoothingWindow) samples.shift();
                const smoothed = median(samples);
                if (reference === null) reference = smoothed;
                else if (smoothed - reference >= threshold) {
                    ascent += smoothed - reference;
                    reference = smoothed;
                } else if (reference - smoothed >= threshold) {
                    descent += reference - smoothed;
                    reference = smoothed;
                }
                return smoothed;
            },
            reset() {
                samples = [];
                reference = null;
            },
            get gain() { return ascent; },
            get loss() { return descent; }
        };
    }

    function maximum(values) {
        return values.reduce((max, value) => Math.max(max, value), -Infinity);
    }

    function estimatePowerW({
        speedMs,
        prevSpeedMs,
        dt,
        slope,
        altitudeM = 0,
        massKg,
        crr = 0.014,
        cda = 0.5,
        efficiency = 0.97
    } = {}) {
        const values = [speedMs, prevSpeedMs, dt, slope, altitudeM, massKg, crr, cda, efficiency];
        if (!values.every(Number.isFinite)
            || dt <= 0
            || massKg <= 0
            || crr < 0 || crr > 0.1
            || cda <= 0 || cda > 2
            || efficiency <= 0 || efficiency > 1
            || Math.abs(slope) > 45
            || speedMs < 0 || speedMs > 25
            || prevSpeedMs < 0 || prevSpeedMs > 25) return null;
        if (speedMs <= 0.5) return 0;

        const gravity = 9.81;
        const theta = Math.atan(slope / 100);
        const airDensity = 1.225 * Math.exp(-altitudeM / 8434);
        const acceleration = Math.max(-3, Math.min(3, (speedMs - prevSpeedMs) / dt));
        const rolling = crr * massKg * gravity * Math.cos(theta) * speedMs;
        const climbing = massKg * gravity * Math.sin(theta) * speedMs;
        const aerodynamic = 0.5 * airDensity * cda * speedMs ** 3;
        const accelerating = massKg * 1.02 * speedMs * acceleration;
        const power = (rolling + climbing + aerodynamic + accelerating) / efficiency;
        return Number.isFinite(power) && power <= 2500 ? Math.max(0, power) : null;
    }

    function estimateHeartRateFraction(powerW, ftpWatts) {
        if (!Number.isFinite(powerW) || !Number.isFinite(ftpWatts) || powerW < 0 || ftpWatts <= 0) return null;
        // This is a coarse effort proxy, not a reconstruction of the rider's actual pulse.
        return Math.min(1, 0.5 + 0.4 * Math.min(powerW / ftpWatts, 1.25));
    }

    function analyzeRoute(route, options = {}) {
        if (!route || typeof route !== 'object') throw new TypeError('Se requiere una actividad válida.');
        const config = { ...DEFAULTS, ...options };
        const hrZones = Array.isArray(options.hrZones) ? options.hrZones : DEFAULT_HR_ZONES;
        const powerZones = Array.isArray(options.powerZones) ? options.powerZones : DEFAULT_POWER_ZONES;
        const heartRateMax = finiteNumber(options.heartRateMax);
        const ftpWatts = finiteNumber(options.ftpWatts);
        const sourcePoints = Array.isArray(route.points) ? route.points : [];
        const sensorSamples = Array.isArray(route.sensorSamples)
            ? route.sensorSamples
            : [];
        const sensorTimeStats = route.timeStats && ['movingMs', 'stoppedMs', 'unknownMs'].every(key =>
            Number.isFinite(route.timeStats[key]) && route.timeStats[key] >= 0) ? route.timeStats : null;
        const recordedSensorDurationSec = finiteNumber(route.movingTimeSec);
        const routeStartTime = route.startedAt == null ? NaN : new Date(route.startedAt).getTime();
        const routeEndTime = route.endedAt == null ? NaN : new Date(route.endedAt).getTime();
        const endedSensorDurationSec = Number.isFinite(routeStartTime) && Number.isFinite(routeEndTime)
            && routeEndTime >= routeStartTime
            ? (routeEndTime - routeStartTime) / 1000 : null;
        const sensorDurationSec = sensorTimeStats
            ? (sensorTimeStats.movingMs + sensorTimeStats.stoppedMs + sensorTimeStats.unknownMs) / 1000
            : endedSensorDurationSec !== null
                ? endedSensorDurationSec
                : recordedSensorDurationSec !== null && recordedSensorDurationSec >= 0
                    ? recordedSensorDurationSec
                    : null;
        const hasValidSensorTime = sample => sample && typeof sample === 'object'
            && Number.isFinite(sample.elapsedSec) && sample.elapsedSec >= 0
            && (sample.timestampMs === undefined
                || (Number.isSafeInteger(sample.timestampMs) && sample.timestampMs >= 0))
            && (sensorDurationSec === null || sample.elapsedSec <= sensorDurationSec);
        const mergeIntervals = intervals => {
            const sorted = intervals.slice().sort((left, right) =>
                left.start - right.start || left.end - right.end);
            const merged = [];
            sorted.forEach(interval => {
                const previous = merged[merged.length - 1];
                if (previous && interval.start <= previous.end) {
                    previous.end = Math.max(previous.end, interval.end);
                } else {
                    merged.push({ start: interval.start, end: interval.end });
                }
            });
            return merged;
        };
        const isTimestampCovered = (intervals, timestamp) => {
            let low = 0;
            let high = intervals.length;
            while (low < high) {
                const middle = Math.floor((low + high) / 2);
                if (intervals[middle].end < timestamp) low = middle + 1;
                else high = middle;
            }
            const interval = intervals[low];
            return !!interval && interval.start <= timestamp && interval.end >= timestamp;
        };
        const uncoveredSensorSlices = (intervals, previousSample, sample, deltaSeconds) => {
            const startMs = previousSample && previousSample.timestampMs;
            const endMs = sample.timestampMs;
            if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs <= startMs) {
                return intervals.length ? [] : [{
                    startFraction: 0,
                    endFraction: 1,
                    durationSeconds: deltaSeconds
                }];
            }

            const gaps = [];
            let cursor = startMs;
            let low = 0;
            let high = intervals.length;
            while (low < high) {
                const middle = Math.floor((low + high) / 2);
                if (intervals[middle].end <= startMs) low = middle + 1;
                else high = middle;
            }
            for (let index = low; index < intervals.length && intervals[index].start < endMs; index++) {
                const interval = intervals[index];
                if (interval.start > cursor) gaps.push({ start: cursor, end: interval.start });
                cursor = Math.max(cursor, interval.end);
            }
            if (cursor < endMs) gaps.push({ start: cursor, end: endMs });

            const rangeMs = endMs - startMs;
            const durationMs = Math.min(deltaSeconds * 1000, rangeMs);
            return gaps.map(gap => ({
                startFraction: (gap.start - startMs) / rangeMs,
                endFraction: (gap.end - startMs) / rangeMs,
                durationSeconds: durationMs * (gap.end - gap.start) / rangeMs / 1000
            }));
        };
        const validSensorValue = (sample, key, min, max) => {
            const value = sample && typeof sample === 'object' ? finiteNumber(sample[key]) : null;
            return value !== null && value >= min && value <= max ? value : null;
        };
        const powerEstimate = options.powerEstimate && typeof options.powerEstimate === 'object'
            ? options.powerEstimate
            : null;
        const hasMeasuredPowerSamples = sourcePoints.some(point => {
            const value = Array.isArray(point) ? finiteNumber(point[8]) : null;
            return value !== null && value >= 0 && value <= 3000;
        }) || sensorSamples.some(sample => hasValidSensorTime(sample)
            && validSensorValue(sample, 'powerWatts', 0, 3000) !== null);
        const hasMeasuredHeartRateSamples = sourcePoints.some(point => {
            const value = Array.isArray(point) ? finiteNumber(point[4]) : null;
            return value !== null && value > 0 && value <= 250;
        }) || sensorSamples.some(sample => hasValidSensorTime(sample)
            && validSensorValue(sample, 'heartRateBpm', 1, 250) !== null);
        const profile = [];
        const mapSegments = [];
        const hrValues = [], cadenceValues = [], powerValues = [], powerMaxValues = [], speedValues = [];
        const zoneSeconds = Array(hrZones.length).fill(0);
        const estimatedHrZoneSeconds = Array(hrZones.length).fill(0);
        const powerZoneSeconds = Array(powerZones.length).fill(0);
        const estimatedPowerZoneSeconds = Array(powerZones.length).fill(0);
        const pointHeartRateIntervals = [];
        const pointPowerIntervals = [];
        const gradeDistributionKm = { steepDownhill: 0, downhill: 0, flat: 0, climb: 0, steepClimb: 0 };
        let distanceM = 0;
        let climbAscentM = 0, vamAscentM = 0, estimatedMovingTimeSec = 0;
        let estimatedPowerWeightedSum = 0, estimatedPowerSeconds = 0, estimatedMaxPower = null;
        let longestClimbDistanceKm = 0, longestClimbAscentM = 0;
        let currentClimbDistanceKm = 0, currentClimbAscentM = 0;
        let minAltitude = Infinity, maxAltitude = -Infinity;
        let gradeDistanceKm = 0, gradeWeightedSum = 0, maxGrade = null;
        let climbDistanceKm = 0, downhillDistanceKm = 0;
        let climbTimeSec = 0, downhillTimeSec = 0, zoneMeasuredSeconds = 0;
        let powerZoneMeasuredSeconds = 0, measuredPowerMovingSeconds = 0, measuredPowerWorkKj = 0;
        let previous = null, currentMapSegment = null;
        let elevationTracker = createElevationTracker({
            threshold: config.elevationThresholdM,
            smoothingWindow: config.smoothingWindow
        });
        let gradeAnchor = null, currentSlope = null;
        let previousSmoothedAltitude = null, breakPending = false;
        let validGpsPointCount = 0, validAltitudeCount = 0, rejectedGpsPoints = 0;

        const startTime = route.startedAt == null ? NaN : new Date(route.startedAt).getTime();
        const finishClimb = () => {
            if (currentClimbDistanceKm > longestClimbDistanceKm
                || (currentClimbDistanceKm === longestClimbDistanceKm && currentClimbAscentM > longestClimbAscentM)) {
                longestClimbDistanceKm = currentClimbDistanceKm;
                longestClimbAscentM = currentClimbAscentM;
            }
            currentClimbDistanceKm = 0;
            currentClimbAscentM = 0;
        };
        const appendProfileGap = () => {
            if (profile.length && profile[profile.length - 1].y === null) return;
            profile.push({ x: distanceM / 1000, y: null });
        };
        const resetSegment = () => {
            finishClimb();
            previous = null;
            elevationTracker.reset();
            gradeAnchor = null;
            currentSlope = null;
            previousSmoothedAltitude = null;
        };

        sourcePoints.forEach((point, index) => {
            if (!Array.isArray(point)) {
                resetSegment();
                breakPending = true;
                return;
            }
            const lat = finiteNumber(point[0]), lon = finiteNumber(point[1]);
            if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
                rejectedGpsPoints++;
                resetSegment();
                breakPending = true;
                return;
            }
            validGpsPointCount++;

            const startsSegment = index === 0 || point[5] === 1 || breakPending;
            breakPending = false;
            let legMeters = 0;
            let deltaSeconds = 0;
            if (startsSegment) {
                resetSegment();
            } else if (previous) {
                const candidateMeters = calculateDistanceMeters([previous.lat, previous.lon], [lat, lon]);
                const currentTime = pointTime(point);
                const elapsed = (currentTime - previous.time) / 1000;
                const hasValidDelta = Number.isFinite(elapsed) && elapsed > 0;
                if (!Number.isFinite(candidateMeters)
                    || (hasValidDelta && candidateMeters / elapsed > config.maxPointSpeedMps)
                    || (!hasValidDelta && candidateMeters > 1000)) {
                    rejectedGpsPoints++;
                    resetSegment();
                    breakPending = true;
                    return;
                } else {
                    legMeters = candidateMeters;
                    distanceM += legMeters;
                    if (hasValidDelta) {
                        if (candidateMeters / elapsed >= 0.5) estimatedMovingTimeSec += elapsed;
                        if (elapsed <= config.maxTimeDeltaSec) deltaSeconds = elapsed;
                    }
                }
            }

            const time = pointTime(point);
            const altitude = finiteNumber(point[2]);
            let smoothedAltitude = null;
            if (altitude !== null && altitude >= -500 && altitude <= 9000) {
                smoothedAltitude = elevationTracker.add(altitude);
                validAltitudeCount++;
                minAltitude = Math.min(minAltitude, smoothedAltitude);
                maxAltitude = Math.max(maxAltitude, smoothedAltitude);
            } else {
                finishClimb();
                elevationTracker.reset();
                gradeAnchor = null;
                currentSlope = null;
                previousSmoothedAltitude = null;
                appendProfileGap();
            }

            const speed = finiteNumber(point[6]);
            const heartRate = finiteNumber(point[4]);
            const cadence = finiteNumber(point[7]);
            const power = finiteNumber(point[8]);
            let rawSpeedMps = speed !== null && speed >= 0 && speed <= config.maxRecordedSpeedKmh
                ? speed / 3.6
                : null;
            if ((rawSpeedMps === null || rawSpeedMps <= 0.5) && deltaSeconds > 0 && legMeters > 0) {
                rawSpeedMps = legMeters / deltaSeconds;
            }
            let smoothedSpeedMps = rawSpeedMps;
            if (rawSpeedMps !== null && previous && deltaSeconds > 0
                && Number.isFinite(previous.smoothedSpeedMps)) {
                const smoothing = 1 - Math.exp(-deltaSeconds / 5);
                smoothedSpeedMps = previous.smoothedSpeedMps
                    + (rawSpeedMps - previous.smoothedSpeedMps) * smoothing;
            }
            if (speed !== null && speed >= 0 && speed <= config.maxRecordedSpeedKmh) speedValues.push(speed);
            if (heartRate !== null && heartRate > 0 && heartRate <= 250) hrValues.push(heartRate);
            if (cadence !== null && cadence > 0 && cadence <= 250) cadenceValues.push(cadence);
            if (power !== null && power >= 0 && power <= 3000) {
                powerValues.push(power);
                powerMaxValues.push(power);
            }

            if (startsSegment || !currentMapSegment) {
                currentMapSegment = [];
                mapSegments.push(currentMapSegment);
            }
            currentMapSegment.push({ lat, lon, pointIndex: index });

            let slope = null;
            let slopeElevationDelta = null;
            if (smoothedAltitude !== null) {
                const currentDistanceM = distanceM;
                if (gradeAnchor && currentDistanceM - gradeAnchor.distanceM >= config.gradeWindowM) {
                    const runM = currentDistanceM - gradeAnchor.distanceM;
                    slopeElevationDelta = smoothedAltitude - gradeAnchor.altitude;
                    currentSlope = slopeElevationDelta / runM * 100;
                    gradeAnchor = { distanceM: currentDistanceM, altitude: smoothedAltitude };
                } else if (!gradeAnchor) {
                    gradeAnchor = { distanceM: currentDistanceM, altitude: smoothedAltitude };
                }
                slope = currentSlope;

                if (slope !== null && legMeters > 0) {
                    const legKm = legMeters / 1000;
                    gradeDistanceKm += legKm;
                    gradeWeightedSum += Math.abs(slope) * legKm;
                    maxGrade = maxGrade === null ? Math.abs(slope) : Math.max(maxGrade, Math.abs(slope));
                    if (slope > config.climbGradePercent) {
                        climbDistanceKm += legKm;
                        climbTimeSec += deltaSeconds;
                        gradeDistributionKm[slope > 10 ? 'steepClimb' : 'climb'] += legKm;
                        let climbVerticalM = 0;
                        if (slopeElevationDelta !== null) {
                            climbVerticalM = Math.max(0, slopeElevationDelta);
                        } else if (previousSmoothedAltitude !== null) {
                            climbVerticalM = Math.max(0, smoothedAltitude - previousSmoothedAltitude);
                        }
                        climbAscentM += climbVerticalM;
                        if (deltaSeconds > 0) vamAscentM += climbVerticalM;
                        currentClimbDistanceKm += legKm;
                        currentClimbAscentM += climbVerticalM;
                    } else if (slope < -config.climbGradePercent) {
                        finishClimb();
                        downhillDistanceKm += legKm;
                        downhillTimeSec += deltaSeconds;
                        gradeDistributionKm[slope < -10 ? 'steepDownhill' : 'downhill'] += legKm;
                    } else {
                        finishClimb();
                        gradeDistributionKm.flat += legKm;
                    }
                }
            }

            if (previous && deltaSeconds > 0) {
                const previousHr = finiteNumber(previous.point[4]);
                if (previousHr !== null && heartRate !== null
                    && previousHr > 0 && previousHr <= 250
                    && heartRate > 0 && heartRate <= 250) {
                    pointHeartRateIntervals.push({ start: previous.time, end: time });
                    const midpoint = (previousHr + heartRate) / 2;
                    zoneMeasuredSeconds += deltaSeconds;
                    if (heartRateMax !== null && heartRateMax > 0) {
                        const zoneIndex = hrZones.findIndex(zone => {
                            const min = Number(zone.min), max = Number(zone.max);
                            return midpoint / heartRateMax >= min && midpoint / heartRateMax < max;
                        });
                        if (zoneIndex >= 0) zoneSeconds[zoneIndex] += deltaSeconds;
                    }
                }
                const previousPower = finiteNumber(previous.point[8]);
                if (previousPower !== null && previousPower >= 0 && previousPower <= 3000
                    && power !== null && power >= 0 && power <= 3000) {
                    pointPowerIntervals.push({ start: previous.time, end: time });
                    powerZoneMeasuredSeconds += deltaSeconds;
                    if (rawSpeedMps !== null && rawSpeedMps >= 0.5) {
                        measuredPowerMovingSeconds += deltaSeconds;
                        measuredPowerWorkKj += ((previousPower + power) / 2) * deltaSeconds / 1000;
                    }
                    if (!hasMeasuredHeartRateSamples && ftpWatts !== null && ftpWatts > 0) {
                        const fraction = estimateHeartRateFraction((previousPower + power) / 2, ftpWatts);
                        const zoneIndex = fraction === null ? -1 : hrZones.findIndex(zone => {
                            const min = Number(zone.min), max = Number(zone.max);
                            return fraction >= min && fraction < max;
                        });
                        if (zoneIndex >= 0) estimatedHrZoneSeconds[zoneIndex] += deltaSeconds;
                    }
                    if (ftpWatts !== null && ftpWatts > 0) {
                        const midpoint = (previousPower + power) / 2;
                        const zoneIndex = powerZones.findIndex(zone => {
                            const min = Number(zone.min), max = Number(zone.max);
                            return midpoint / ftpWatts >= min && midpoint / ftpWatts < max;
                        });
                        if (zoneIndex >= 0) powerZoneSeconds[zoneIndex] += deltaSeconds;
                    }
                }
                if (!hasMeasuredPowerSamples && powerEstimate && slope !== null && smoothedAltitude !== null
                    && previous.rawSpeedMps > 0.5 && rawSpeedMps > 0.5
                    && Number.isFinite(previous.smoothedSpeedMps)
                    && Number.isFinite(smoothedSpeedMps)) {
                    const estimatedPower = estimatePowerW({
                        ...powerEstimate,
                        speedMs: smoothedSpeedMps,
                        prevSpeedMs: previous.smoothedSpeedMps,
                        dt: deltaSeconds,
                        slope,
                        altitudeM: smoothedAltitude
                    });
                    if (estimatedPower !== null && estimatedPower >= 0) {
                        estimatedPowerWeightedSum += estimatedPower * deltaSeconds;
                        estimatedPowerSeconds += deltaSeconds;
                        estimatedMaxPower = estimatedMaxPower === null
                            ? estimatedPower
                            : Math.max(estimatedMaxPower, estimatedPower);
                        if (!hasMeasuredHeartRateSamples && ftpWatts !== null && ftpWatts > 0) {
                            const fraction = estimateHeartRateFraction(estimatedPower, ftpWatts);
                            const zoneIndex = fraction === null ? -1 : hrZones.findIndex(zone => {
                                const min = Number(zone.min), max = Number(zone.max);
                                return fraction >= min && fraction < max;
                            });
                            if (zoneIndex >= 0) estimatedHrZoneSeconds[zoneIndex] += deltaSeconds;
                        }
                        if (ftpWatts !== null && ftpWatts > 0) {
                            const zoneIndex = powerZones.findIndex(zone => {
                                const min = Number(zone.min), max = Number(zone.max);
                                return estimatedPower / ftpWatts >= min && estimatedPower / ftpWatts < max;
                            });
                            if (zoneIndex >= 0) estimatedPowerZoneSeconds[zoneIndex] += deltaSeconds;
                        }
                    }
                }
            }

            if ((startsSegment || breakPending) && profile.length > 0) appendProfileGap();
            if (smoothedAltitude !== null) {
                profile.push({
                    x: distanceM / 1000,
                    y: smoothedAltitude,
                    altitude: smoothedAltitude,
                    slope,
                    speed: speed !== null && speed <= config.maxRecordedSpeedKmh ? speed : null,
                    timeSec: Number.isFinite(time) && Number.isFinite(startTime) ? Math.max(0, (time - startTime) / 1000) : null,
                    pointIndex: index,
                    lat,
                    lon
                });
            }
            previousSmoothedAltitude = smoothedAltitude;
            previous = { lat, lon, time, point, rawSpeedMps, smoothedSpeedMps };
        });
        finishClimb();

        const mergedHeartRateIntervals = mergeIntervals(pointHeartRateIntervals);
        const mergedPowerIntervals = mergeIntervals(pointPowerIntervals);
        if (sensorSamples.length) {
            let previousSample = null;
            sensorSamples.forEach(sample => {
                if (!hasValidSensorTime(sample)) {
                    previousSample = null;
                    return;
                }

                const heartRate = validSensorValue(sample, 'heartRateBpm', 1, 250);
                const cadence = validSensorValue(sample, 'cadenceRpm', 1, 250);
                const speed = validSensorValue(sample, 'speedKmh', 0, config.maxRecordedSpeedKmh);
                const power = validSensorValue(sample, 'powerWatts', 0, 3000);
                const heartRateCoveredAtSample = Number.isSafeInteger(sample.timestampMs)
                    ? isTimestampCovered(mergedHeartRateIntervals, sample.timestampMs)
                    : mergedHeartRateIntervals.length > 0;
                const powerCoveredAtSample = Number.isSafeInteger(sample.timestampMs)
                    ? isTimestampCovered(mergedPowerIntervals, sample.timestampMs)
                    : mergedPowerIntervals.length > 0;
                if (heartRate !== null && !heartRateCoveredAtSample) hrValues.push(heartRate);
                if (cadence !== null) cadenceValues.push(cadence);
                if (speed !== null) speedValues.push(speed);
                if (power !== null) powerMaxValues.push(power);
                if (power !== null && !powerCoveredAtSample) powerValues.push(power);

                if (previousSample) {
                    const deltaSeconds = sample.elapsedSec - previousSample.elapsedSec;
                    if (deltaSeconds > 0 && deltaSeconds <= config.maxTimeDeltaSec) {
                        const previousHr = validSensorValue(previousSample, 'heartRateBpm', 1, 250);
                        const heartRateSlices = uncoveredSensorSlices(
                            mergedHeartRateIntervals, previousSample, sample, deltaSeconds
                        );
                        if (previousHr !== null && heartRate !== null) {
                            heartRateSlices.forEach(slice => {
                                const startHr = previousHr + (heartRate - previousHr) * slice.startFraction;
                                const endHr = previousHr + (heartRate - previousHr) * slice.endFraction;
                                const midpoint = (startHr + endHr) / 2;
                                zoneMeasuredSeconds += slice.durationSeconds;
                                if (heartRateMax !== null && heartRateMax > 0) {
                                    const zoneIndex = hrZones.findIndex(zone => {
                                        const min = Number(zone.min), max = Number(zone.max);
                                        return midpoint / heartRateMax >= min && midpoint / heartRateMax < max;
                                    });
                                    if (zoneIndex >= 0) zoneSeconds[zoneIndex] += slice.durationSeconds;
                                }
                            });
                        }

                        const previousPower = validSensorValue(previousSample, 'powerWatts', 0, 3000);
                        const powerSlices = uncoveredSensorSlices(
                            mergedPowerIntervals, previousSample, sample, deltaSeconds
                        );
                        if (previousPower !== null && power !== null) {
                            const previousSpeed = validSensorValue(previousSample, 'speedKmh', 0, config.maxRecordedSpeedKmh);
                            const previousCadence = validSensorValue(previousSample, 'cadenceRpm', 1, 250);
                            const currentCadence = validSensorValue(sample, 'cadenceRpm', 1, 250);
                            const isMoving = (previousSpeed !== null && speed !== null
                                && (previousSpeed + speed) / 2 >= 1.8)
                                || (previousCadence !== null && currentCadence !== null)
                                || (previousPower + power) / 2 > 0;
                            powerSlices.forEach(slice => {
                                const startPower = previousPower + (power - previousPower) * slice.startFraction;
                                const endPower = previousPower + (power - previousPower) * slice.endFraction;
                                const midpoint = (startPower + endPower) / 2;
                                powerZoneMeasuredSeconds += slice.durationSeconds;
                                if (isMoving) {
                                    measuredPowerMovingSeconds += slice.durationSeconds;
                                    measuredPowerWorkKj += midpoint * slice.durationSeconds / 1000;
                                }
                                if (!hasMeasuredHeartRateSamples && ftpWatts !== null && ftpWatts > 0) {
                                    const fraction = estimateHeartRateFraction(midpoint, ftpWatts);
                                    const zoneIndex = fraction === null ? -1 : hrZones.findIndex(zone => {
                                        const min = Number(zone.min), max = Number(zone.max);
                                        return fraction >= min && fraction < max;
                                    });
                                    if (zoneIndex >= 0) estimatedHrZoneSeconds[zoneIndex] += slice.durationSeconds;
                                }
                                if (ftpWatts !== null && ftpWatts > 0) {
                                    const zoneIndex = powerZones.findIndex(zone => {
                                        const min = Number(zone.min), max = Number(zone.max);
                                        return midpoint / ftpWatts >= min && midpoint / ftpWatts < max;
                                    });
                                    if (zoneIndex >= 0) powerZoneSeconds[zoneIndex] += slice.durationSeconds;
                                }
                            });
                        }
                    }
                }
                previousSample = sample;
            });
        }

        if (!hrValues.length) {
            const recordedHr = finiteNumber(route.hrAvg);
            if (recordedHr !== null && recordedHr > 0 && recordedHr <= 250) hrValues.push(recordedHr);
        }

        const movingTimeValue = finiteNumber(route.movingTimeSec);
        const storedDistanceKm = finiteNumber(route.distanceKm);
        const timeStats = sensorTimeStats;
        const hasRecordedMovingTime = timeStats !== null || movingTimeValue !== null
            && (movingTimeValue > 0 || !(storedDistanceKm > 0));
        let movingTimeEstimated = !hasRecordedMovingTime;
        let movingTimeSec = timeStats ? timeStats.movingMs / 1000
            : hasRecordedMovingTime ? Math.max(0, movingTimeValue) : estimatedMovingTimeSec;
        const startedAt = Number.isFinite(startTime) ? startTime : NaN;
        const endedAt = route.endedAt == null ? NaN : new Date(route.endedAt).getTime();
        const lastPointTime = sourcePoints.reduce((latest, point) => {
            const value = Array.isArray(point) ? pointTime(point) : NaN;
            return Number.isFinite(value) ? Math.max(latest, value) : latest;
        }, -Infinity);
        const elapsedEnd = Math.max(
            Number.isFinite(endedAt) ? endedAt : -Infinity,
            Number.isFinite(lastPointTime) ? lastPointTime : -Infinity
        );
        const trackElapsedTimeSec = Number.isFinite(startedAt) && elapsedEnd > startedAt
            ? (elapsedEnd - startedAt) / 1000
            : movingTimeSec;
        const elapsedTimeSec = timeStats
            ? (timeStats.movingMs + timeStats.stoppedMs + timeStats.unknownMs) / 1000
            : Math.max(trackElapsedTimeSec, movingTimeSec);
        let stoppedTimeSec = timeStats ? timeStats.stoppedMs / 1000 : 0;
        let unknownTimeSec = timeStats ? timeStats.unknownMs / 1000 : Math.max(0, elapsedTimeSec - movingTimeSec);
        const calculatedDistanceKm = distanceM / 1000;
        const distanceKm = route.kind === 'imported' && storedDistanceKm > 0
            ? storedDistanceKm
            : calculatedDistanceKm > 0
                ? calculatedDistanceKm
                : Math.max(0, storedDistanceKm || 0);
        let averageSpeed = movingTimeSec > 0 ? distanceKm / (movingTimeSec / 3600) : null;
        if (averageSpeed > config.maxRecordedSpeedKmh) {
            const estimatedTime = Math.min(estimatedMovingTimeSec,
                elapsedTimeSec > 0 ? elapsedTimeSec : estimatedMovingTimeSec);
            const estimatedAverageSpeed = estimatedTime > 0 ? distanceKm / (estimatedTime / 3600) : null;
            if (estimatedAverageSpeed !== null && estimatedAverageSpeed <= config.maxRecordedSpeedKmh) {
                movingTimeSec = estimatedTime;
                movingTimeEstimated = true;
                averageSpeed = estimatedAverageSpeed;
                if (timeStats) {
                    stoppedTimeSec = Math.min(stoppedTimeSec, Math.max(0, elapsedTimeSec - movingTimeSec));
                }
                unknownTimeSec = Math.max(0, elapsedTimeSec - movingTimeSec - stoppedTimeSec);
            } else {
                averageSpeed = null;
            }
        }
        const climbSpeed = climbTimeSec > 0 ? climbDistanceKm / (climbTimeSec / 3600) : null;
        const downhillSpeed = downhillTimeSec > 0 ? downhillDistanceKm / (downhillTimeSec / 3600) : null;
        const vam = climbTimeSec > 0 ? vamAscentM / (climbTimeSec / 3600) : null;
        const recordedAscent = finiteNumber(route.elevationGain);
        const ascentM = route.kind === 'imported' && recordedAscent !== null
            ? Math.max(0, recordedAscent)
            : validAltitudeCount >= 2
                ? elevationTracker.gain
                : Math.max(0, recordedAscent || 0);
        const pointHrMax = sourcePoints.reduce((max, point) => {
            const value = Array.isArray(point) ? finiteNumber(point[4]) : null;
            return value !== null && value > 0 && value <= 250 ? Math.max(max, value) : max;
        }, -Infinity);
        const hrMax = sensorSamples.reduce((max, sample) => {
            if (!hasValidSensorTime(sample)) return max;
            const value = validSensorValue(sample, 'heartRateBpm', 1, 250);
            return value !== null ? Math.max(max, value) : max;
        }, pointHrMax);
        const estimatedPowerCandidateSeconds = estimatedPowerSeconds;
        const altitudeCoverage = validGpsPointCount
            ? validAltitudeCount / validGpsPointCount
            : 0;
        const estimatedPowerCoverage = movingTimeSec > 0
            ? Math.min(1, estimatedPowerCandidateSeconds / movingTimeSec)
            : 0;
        const estimatedPowerConfidenceReasons = [];
        if (!hasMeasuredPowerSamples && powerEstimate && estimatedPowerCandidateSeconds > 0) {
            if (estimatedPowerCandidateSeconds < POWER_ESTIMATE_QUALITY.minimumEstimatedSeconds) {
                estimatedPowerConfidenceReasons.push('insufficient-duration');
            }
            if (altitudeCoverage < POWER_ESTIMATE_QUALITY.minimumAltitudeCoverage) {
                estimatedPowerConfidenceReasons.push('insufficient-altitude-coverage');
            }
            if (estimatedPowerCoverage < POWER_ESTIMATE_QUALITY.minimumMovingTimeCoverage) {
                estimatedPowerConfidenceReasons.push('insufficient-estimate-coverage');
            }
            if (estimatedMaxPower > POWER_ESTIMATE_QUALITY.maximumEstimatedPeakPower) {
                estimatedPowerConfidenceReasons.push('implausible-estimated-peak');
            }
        }
        const estimatedPowerConfidence = estimatedPowerConfidenceReasons.length
            ? 'low'
            : estimatedPowerCandidateSeconds > 0 && !hasMeasuredPowerSamples && powerEstimate
                ? 'high'
                : 'unavailable';
        if (estimatedPowerConfidence !== 'high') {
            estimatedPowerWeightedSum = 0;
            estimatedPowerSeconds = 0;
            estimatedMaxPower = null;
            estimatedPowerZoneSeconds.fill(0);
            if (!hasMeasuredPowerSamples) estimatedHrZoneSeconds.fill(0);
        }

        return {
            route,
            points: sourcePoints,
            mapSegments,
            profile,
            distanceKm,
            calculatedDistanceKm,
            movingTimeSec,
            movingTimeEstimated,
            elapsedTimeSec,
            stoppedTimeSec,
            unknownTimeSec,
            ascentM,
            descentM: elevationTracker.loss,
            ascentAvailable: validAltitudeCount >= 2 || recordedAscent !== null,
            descentAvailable: validAltitudeCount >= 2,
            averageSpeed,
            maxSpeed: speedValues.length ? maximum(speedValues) : null,
            averageHr: hrValues.length ? hrValues.reduce((sum, value) => sum + value, 0) / hrValues.length : null,
            maxHr: hrMax === -Infinity ? null : hrMax,
            hrCount: hrValues.length,
            averageCadence: cadenceValues.length ? cadenceValues.reduce((sum, value) => sum + value, 0) / cadenceValues.length : null,
            maxCadence: cadenceValues.length ? maximum(cadenceValues) : null,
            cadenceCount: cadenceValues.length,
            averagePower: powerValues.length ? powerValues.reduce((sum, value) => sum + value, 0) / powerValues.length : null,
            maxPower: powerMaxValues.length ? maximum(powerMaxValues) : null,
            powerCount: powerValues.length,
            estimatedAveragePower: estimatedPowerSeconds
                ? estimatedPowerWeightedSum / estimatedPowerSeconds
                : null,
            estimatedMaxPower,
            estimatedPowerSeconds,
            estimatedPowerCandidateSeconds,
            estimatedPowerConfidence,
            estimatedPowerConfidenceReasons,
            estimatedPowerCoverage,
            altitudeCoverage,
            meanGrade: gradeDistanceKm ? gradeWeightedSum / gradeDistanceKm : null,
            gradeDistanceKm,
            maxGrade,
            climbDistanceKm,
            downhillDistanceKm,
            longestClimbDistanceKm: longestClimbDistanceKm > 0 ? longestClimbDistanceKm : null,
            longestClimbAscentM: longestClimbDistanceKm > 0 ? longestClimbAscentM : null,
            climbTimeSec,
            downhillTimeSec,
            climbSpeed,
            downhillSpeed,
            climbAscentM,
            vamAscentM,
            vam,
            minAltitude: minAltitude === Infinity ? null : minAltitude,
            maxAltitude: maxAltitude === -Infinity ? null : maxAltitude,
            gradeDistributionKm,
            zoneSeconds,
            zoneMeasuredSeconds,
            estimatedHrZoneSeconds,
            estimatedHrZoneMeasuredSeconds: estimatedHrZoneSeconds.reduce((total, seconds) => total + seconds, 0),
            powerZoneSeconds,
            powerZoneMeasuredSeconds,
            measuredPowerMovingSeconds,
            measuredPowerWorkKj,
            estimatedPowerZoneSeconds,
            rejectedGpsPoints
        };
    }

    function aggregate(analyses) {
        const sum = key => analyses.reduce((total, item) => total + (Number(item[key]) || 0), 0);
        const distanceKm = sum('distanceKm');
        const movingTimeSec = sum('movingTimeSec');
        const sampleMean = (key, countKey) => {
            const values = analyses.filter(item => Number.isFinite(item[key]) && item[countKey] > 0);
            const count = values.reduce((total, item) => total + item[countKey], 0);
            return count ? values.reduce((total, item) => total + item[key] * item[countKey], 0) / count : null;
        };
        const maxOf = key => {
            const values = analyses.map(item => item[key]).filter(Number.isFinite);
            return values.length ? maximum(values) : null;
        };
        const minOf = key => {
            const values = analyses.map(item => item[key]).filter(Number.isFinite);
            return values.length ? -maximum(values.map(value => -value)) : null;
        };
        const weightedMean = (key, weightKey) => {
            const values = analyses.filter(item => Number.isFinite(item[key]) && item[weightKey] > 0);
            const weight = values.reduce((total, item) => total + item[weightKey], 0);
            return weight ? values.reduce((total, item) => total + item[key] * item[weightKey], 0) / weight : null;
        };
        const zoneCount = analyses.reduce((max, item) => Math.max(max, item.zoneSeconds.length), 0);
        const zoneSeconds = Array(zoneCount).fill(0);
        analyses.forEach(item => item.zoneSeconds.forEach((seconds, index) => { zoneSeconds[index] += seconds; }));
        const estimatedHrZoneCount = analyses.reduce((max, item) =>
            Math.max(max, Array.isArray(item.estimatedHrZoneSeconds) ? item.estimatedHrZoneSeconds.length : 0), 0);
        const estimatedHrZoneSeconds = Array(estimatedHrZoneCount).fill(0);
        analyses.forEach(item => {
            if (Array.isArray(item.estimatedHrZoneSeconds)) {
                item.estimatedHrZoneSeconds.forEach((seconds, index) => { estimatedHrZoneSeconds[index] += seconds; });
            }
        });
        const powerZoneCount = analyses.reduce((max, item) => Math.max(max, item.powerZoneSeconds.length), 0);
        const powerZoneSeconds = Array(powerZoneCount).fill(0);
        analyses.forEach(item => item.powerZoneSeconds.forEach((seconds, index) => {
            powerZoneSeconds[index] += seconds;
        }));
        const estimatedPowerZoneCount = analyses.reduce((max, item) =>
            Math.max(max, Array.isArray(item.estimatedPowerZoneSeconds) ? item.estimatedPowerZoneSeconds.length : 0), 0);
        const estimatedPowerZoneSeconds = Array(estimatedPowerZoneCount).fill(0);
        analyses.forEach(item => {
            if (Array.isArray(item.estimatedPowerZoneSeconds)) {
                item.estimatedPowerZoneSeconds.forEach((seconds, index) => {
                    estimatedPowerZoneSeconds[index] += seconds;
                });
            }
        });
        const ascentSamples = analyses.filter(item => item.ascentAvailable);
        const descentSamples = analyses.filter(item => item.descentAvailable);
        const gradeDistributionKm = {
            steepDownhill: 0, downhill: 0, flat: 0, climb: 0, steepClimb: 0
        };
        analyses.forEach(item => {
            Object.keys(gradeDistributionKm).forEach(key => {
                gradeDistributionKm[key] += item.gradeDistributionKm[key] || 0;
            });
        });
        const climbTimeSec = sum('climbTimeSec');
        const downhillTimeSec = sum('downhillTimeSec');
        const vamAscentM = sum('vamAscentM');
        return {
            distanceKm,
            movingTimeSec,
            elapsedTimeSec: sum('elapsedTimeSec'),
            stoppedTimeSec: sum('stoppedTimeSec'),
            unknownTimeSec: sum('unknownTimeSec'),
            ascentM: sum('ascentM'),
            descentM: sum('descentM'),
            ascentSampleCount: ascentSamples.length,
            descentSampleCount: descentSamples.length,
            averageSpeed: movingTimeSec ? distanceKm / (movingTimeSec / 3600) : null,
            maxSpeed: maxOf('maxSpeed'),
            rideCount: analyses.length,
            averageDistance: analyses.length ? distanceKm / analyses.length : null,
            averageDuration: analyses.length ? movingTimeSec / analyses.length : null,
            averageAscent: ascentSamples.length
                ? ascentSamples.reduce((total, item) => total + item.ascentM, 0) / ascentSamples.length
                : null,
            averageHr: sampleMean('averageHr', 'hrCount'),
            maxHr: maxOf('maxHr'),
            averageCadence: sampleMean('averageCadence', 'cadenceCount'),
            maxCadence: maxOf('maxCadence'),
            averagePower: sampleMean('averagePower', 'powerCount'),
            maxPower: maxOf('maxPower'),
            estimatedAveragePower: sampleMean('estimatedAveragePower', 'estimatedPowerSeconds'),
            estimatedMaxPower: maxOf('estimatedMaxPower'),
            estimatedPowerSeconds: sum('estimatedPowerSeconds'),
            meanGrade: weightedMean('meanGrade', 'gradeDistanceKm'),
            maxGrade: maxOf('maxGrade'),
            gradeDistanceKm: sum('gradeDistanceKm'),
            climbDistanceKm: sum('climbDistanceKm'),
            downhillDistanceKm: sum('downhillDistanceKm'),
            climbTimeSec,
            downhillTimeSec,
            climbSpeed: climbTimeSec ? sum('climbDistanceKm') / (climbTimeSec / 3600) : null,
            downhillSpeed: downhillTimeSec ? sum('downhillDistanceKm') / (downhillTimeSec / 3600) : null,
            climbAscentM: sum('climbAscentM'),
            vamAscentM,
            vam: climbTimeSec ? vamAscentM / (climbTimeSec / 3600) : null,
            minAltitude: minOf('minAltitude'),
            maxAltitude: maxOf('maxAltitude'),
            gradeDistributionKm,
            zoneSeconds,
            zoneMeasuredSeconds: sum('zoneMeasuredSeconds'),
            estimatedHrZoneSeconds,
            estimatedHrZoneMeasuredSeconds: sum('estimatedHrZoneMeasuredSeconds'),
            powerZoneSeconds,
            powerZoneMeasuredSeconds: sum('powerZoneMeasuredSeconds'),
            measuredPowerMovingSeconds: sum('measuredPowerMovingSeconds'),
            measuredPowerWorkKj: sum('measuredPowerWorkKj'),
            estimatedPowerZoneSeconds,
            estimatedPowerZoneMeasuredSeconds: sum('estimatedPowerSeconds'),
            unreliablePowerEstimateCount: analyses.filter(item => item.estimatedPowerConfidence === 'low').length
        };
    }

    return {
        calculateDistanceMeters,
        createElevationTracker,
        estimatePowerW,
        estimateHeartRateFraction,
        analyzeRoute,
        aggregate
    };
});
