'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const geoDistance = require('../app/geo-distance.js');
const engine = require('../app/statistics-engine.js');

const timestamp = Date.UTC(2026, 0, 1);

function trackPoint(lat, lon, altitude, seconds, extras = []) {
    return [lat, lon, altitude, timestamp + seconds * 1000, ...extras];
}

function steadyClimbRoute({ altitudeMissingFrom = Infinity } = {}) {
    return {
        startedAt: new Date(timestamp).toISOString(),
        points: Array.from({ length: 121 }, (_, index) =>
            trackPoint(0, index * 0.00027, index >= altitudeMissingFrom ? null : 100 + index * 1.8,
                index * 6, [null, null, 18, null, null]))
    };
}

test('calculates GPS distance with the Haversine formula', () => {
    const distance = engine.calculateDistanceMeters([0, 0], [0, 1]);
    assert.ok(Math.abs(distance - 111194.9) < 1);
    assert.equal(distance, geoDistance.distanceMeters([0, 0], [0, 1]));
    assert.ok(Number.isNaN(engine.calculateDistanceMeters([91, 0], [0, 0])));
});

test('filters impossible GPS jumps without connecting across the gap', () => {
    const route = {
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 10,
        distanceKm: 0,
        points: [
            trackPoint(0, 0, 100, 0),
            trackPoint(0, 1, 100, 1),
            trackPoint(0, 0.001, 100, 2)
        ]
    };
    const result = engine.analyzeRoute(route);
    assert.equal(result.rejectedGpsPoints, 1);
    assert.equal(result.distanceKm, 0);
    assert.deepEqual(result.mapSegments.map(segment => segment.length), [1, 1]);
});

test('does not count distance or elapsed time across recorded track breaks', () => {
    const route = {
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 30,
        points: [
            trackPoint(0, 0, 100, 0),
            trackPoint(0, 0.001, 100, 10),
            [0, 1, 100, timestamp + 20000, null, 1],
            trackPoint(0, 1.001, 100, 30)
        ]
    };
    const result = engine.analyzeRoute(route);
    assert.ok(result.distanceKm > 0.2 && result.distanceKm < 0.23);
    assert.equal(result.stoppedTimeSec, 0);
    assert.deepEqual(result.mapSegments.map(segment => segment.length), [2, 2]);
});

test('smooths altitude noise and calculates climb, descent, slope and VAM', () => {
    const points = [];
    for (let index = 0; index < 12; index++) {
        const noise = index % 2 ? 1.5 : -1.5;
        points.push(trackPoint(0, index * 0.0003, 100 + index * 2 + noise, index * 5, [null, 8]));
    }
    const result = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 55,
        points
    });
    assert.ok(result.ascentM > 10);
    assert.ok(result.climbDistanceKm > 0);
    assert.ok(result.climbTimeSec > 0);
    assert.ok(result.vam > 0);
    assert.ok(result.longestClimbDistanceKm > 0);
    assert.ok(result.longestClimbAscentM > 0);
    assert.ok(result.maxAltitude > result.minAltitude);
    const gradeDistance = Object.values(result.gradeDistributionKm).reduce((sum, distance) => sum + distance, 0);
    assert.ok(Math.abs(gradeDistance - result.gradeDistanceKm) < 1e-9);
});

test('classifies sustained descents and does not invent a VAM without climbing time', () => {
    const points = Array.from({ length: 12 }, (_, index) =>
        trackPoint(0, index * 0.0003, 200 - index * 2, index * 5));
    const result = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 55,
        points
    });
    assert.ok(result.descentM > 10);
    assert.ok(result.downhillDistanceKm > 0);
    assert.ok(result.downhillTimeSec > 0);
    assert.ok(result.gradeDistributionKm.downhill > 0);
    assert.equal(result.vam, null);
    assert.equal(result.longestClimbDistanceKm, null);
});

test('keeps continuous-climb records separate across recorded track breaks', () => {
    const points = [];
    for (let index = 0; index < 8; index++) {
        points.push(trackPoint(0, index * 0.0003, 100 + index * 2, index * 5));
    }
    points.push(trackPoint(0, 1, 100, 40, [null, 1]));
    for (let index = 1; index < 8; index++) {
        points.push(trackPoint(0, 1 + index * 0.0003, 100 + index * 2, 40 + index * 5));
    }
    const result = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 75,
        points
    });
    assert.ok(result.longestClimbDistanceKm > 0);
    assert.ok(result.climbDistanceKm > result.longestClimbDistanceKm);
});

test('excludes ascent without valid climbing time from VAM aggregation', () => {
    const makeClimb = secondsPerPoint => Array.from({ length: 12 }, (_, index) =>
        trackPoint(0, index * 0.0003, 100 + index * 2, index * secondsPerPoint));
    const timed = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 55,
        points: makeClimb(5)
    });
    const untimed = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 500,
        points: makeClimb(40)
    });
    const summary = engine.aggregate([timed, untimed]);
    assert.ok(untimed.climbAscentM > 0);
    assert.equal(untimed.climbTimeSec, 0);
    assert.equal(untimed.vam, null);
    assert.equal(summary.vam, timed.vam);
    assert.ok(summary.climbAscentM > summary.vamAscentM);
});

test('uses stored metrics when legacy activity tracks lack usable GPS or altitude', () => {
    const result = engine.analyzeRoute({
        distanceKm: 12.5,
        elevationGain: 320,
        movingTimeSec: 3600,
        points: [[null, null, null, null]]
    });
    assert.equal(result.distanceKm, 12.5);
    assert.equal(result.ascentM, 320);
    assert.equal(result.ascentAvailable, true);
    assert.equal(result.descentAvailable, false);
    assert.equal(result.averageSpeed, 12.5);
    assert.equal(result.descentM, 0);
});

test('indoor activities use stored wheel distance for average speed and have no elevation profile', () => {
    const result = engine.analyzeRoute({
        kind: 'recorded',
        indoor: true,
        distanceKm: 12.5,
        elevationGain: 0,
        movingTimeSec: 3600,
        points: []
    });

    assert.equal(result.distanceKm, 12.5);
    assert.equal(result.averageSpeed, 12.5);
    assert.equal(result.ascentAvailable, false);
    assert.equal(result.descentAvailable, false);
});

test('indoor activities analyze valid sensor metrics and timed heart-rate and power zones', () => {
    const result = engine.analyzeRoute({
        kind: 'recorded',
        indoor: true,
        startedAt: new Date(timestamp).toISOString(),
        endedAt: new Date(timestamp + 50000).toISOString(),
        distanceKm: 0.1736,
        movingTimeSec: 50,
        points: [],
        sensorSamples: [
            { elapsedSec: 0, heartRateBpm: 100, cadenceRpm: 80, speedKmh: 10, powerWatts: 100 },
            { elapsedSec: 5, heartRateBpm: 120, cadenceRpm: 90, speedKmh: 20, powerWatts: 200 },
            { elapsedSec: 10, heartRateBpm: 140, cadenceRpm: 100, speedKmh: 30, powerWatts: 300 },
            { elapsedSec: 45, heartRateBpm: 160, cadenceRpm: 110, speedKmh: 40, powerWatts: 400 },
            { elapsedSec: 50, heartRateBpm: 180, cadenceRpm: 120, speedKmh: 50, powerWatts: 500 }
        ]
    }, {
        heartRateMax: 200,
        ftpWatts: 200,
        hrZones: [{ min: 0.4, max: 0.7 }, { min: 0.7, max: 1 }],
        powerZones: [{ min: 0, max: 0.5 }, { min: 0.5, max: 1.5 }]
    });

    assert.equal(result.averageHr, 140);
    assert.equal(result.maxHr, 180);
    assert.equal(result.hrCount, 5);
    assert.equal(result.averageCadence, 100);
    assert.equal(result.maxCadence, 120);
    assert.equal(result.cadenceCount, 5);
    assert.equal(result.averagePower, 300);
    assert.equal(result.maxPower, 500);
    assert.equal(result.powerCount, 5);
    assert.equal(result.maxSpeed, 50);
    assert.ok(Math.abs(result.averageSpeed - 12.5) < 0.01);
    assert.equal(result.zoneMeasuredSeconds, 15);
    assert.deepEqual(result.zoneSeconds, [10, 5]);
    assert.equal(result.powerZoneMeasuredSeconds, 15);
    assert.equal(result.measuredPowerWorkKj, 4.25);
    assert.deepEqual(result.powerZoneSeconds, [0, 10]);

    const summary = engine.aggregate([result]);
    assert.equal(summary.averagePower, 300);
    assert.equal(summary.maxCadence, 120);
    assert.equal(summary.powerZoneMeasuredSeconds, 15);
    assert.equal(summary.measuredPowerWorkKj, 4.25);
    assert.deepEqual(summary.zoneSeconds, [10, 5]);
});

test('indoor sensor analysis rejects invalid values and does not bridge invalid or long time gaps', () => {
    const result = engine.analyzeRoute({
        indoor: true,
        movingTimeSec: 55,
        points: [],
        sensorSamples: [
            { elapsedSec: 0, heartRateBpm: 100, cadenceRpm: 80, speedKmh: 10, powerWatts: 100 },
            { elapsedSec: 5, heartRateBpm: 300, cadenceRpm: 260, speedKmh: 91, powerWatts: 3001 },
            { elapsedSec: 10, heartRateBpm: 140, cadenceRpm: 100, speedKmh: 20, powerWatts: 200 },
            { elapsedSec: NaN, heartRateBpm: 150, cadenceRpm: 110, speedKmh: 30, powerWatts: 300 },
            { elapsedSec: 15, heartRateBpm: 160, cadenceRpm: 120, speedKmh: 40, powerWatts: 400 },
            { elapsedSec: 50, heartRateBpm: 180, cadenceRpm: 130, speedKmh: 50, powerWatts: 500 },
            { elapsedSec: 55, heartRateBpm: 200, cadenceRpm: 140, speedKmh: 60, powerWatts: 600 },
            { elapsedSec: 60, heartRateBpm: 240, cadenceRpm: 240, speedKmh: 70, powerWatts: 800 }
        ]
    }, { heartRateMax: 200, ftpWatts: 200 });

    assert.equal(result.averageHr, 156);
    assert.equal(result.maxHr, 200);
    assert.equal(result.hrCount, 5);
    assert.equal(result.averageCadence, 114);
    assert.equal(result.cadenceCount, 5);
    assert.equal(result.averagePower, 360);
    assert.equal(result.powerCount, 5);
    assert.equal(result.maxSpeed, 60);
    assert.equal(result.zoneMeasuredSeconds, 5);
    assert.equal(result.powerZoneMeasuredSeconds, 5);
});

test('heart-rate samples above 250 bpm do not contribute to GPS route zones', () => {
    const route = {
        startedAt: new Date(timestamp).toISOString(),
        points: [
            trackPoint(0, 0, 100, 0, [200]),
            trackPoint(0, 0.001, 100, 10, [260]),
            trackPoint(0, 0.002, 100, 20, [200])
        ]
    };

    const result = engine.analyzeRoute(route, { heartRateMax: 220 });

    assert.equal(result.averageHr, 200);
    assert.equal(result.maxHr, 200);
    assert.equal(result.zoneMeasuredSeconds, 0);
    assert.deepEqual(result.zoneSeconds, Array(result.zoneSeconds.length).fill(0));
});

test('preserves stored full-track metrics for imported routes with reduced points', () => {
    const result = engine.analyzeRoute({
        kind: 'imported',
        startedAt: new Date(timestamp).toISOString(),
        distanceKm: 12.5,
        elevationGain: 320,
        movingTimeSec: 3600,
        points: [
            trackPoint(0, 0, 100, 0),
            trackPoint(0, 0.001, 100, 10)
        ]
    });

    assert.ok(result.calculatedDistanceKm < 0.2);
    assert.equal(result.distanceKm, 12.5);
    assert.equal(result.ascentM, 320);
    assert.equal(result.averageSpeed, 12.5);
});

test('estimates missing moving time from valid timed GPS intervals', () => {
    const result = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        distanceKm: 0.22,
        points: [
            trackPoint(0, 0, 100, 0),
            trackPoint(0, 0.001, 100, 10),
            trackPoint(0, 0.002, 100, 20)
        ]
    });
    assert.equal(result.movingTimeEstimated, true);
    assert.ok(result.movingTimeSec > 0);
});

test('includes plausible long GPS intervals in estimated moving time, not sensor zones', () => {
    const result = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        points: [
            trackPoint(0, 0, 100, 0, [120, null, null, null, 200]),
            trackPoint(0, 0.09, 100, 3600, [120, null, null, null, 200])
        ]
    }, { ftpWatts: 200 });

    assert.equal(result.movingTimeSec, 3600);
    assert.ok(result.averageSpeed > 9.9 && result.averageSpeed < 10.1);
    assert.equal(result.zoneMeasuredSeconds, 0);
    assert.equal(result.powerZoneMeasuredSeconds, 0);
});

test('elevation profile inserts one gap for consecutive points without altitude', () => {
    const result = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        points: [
            trackPoint(0, 0, 100, 0),
            trackPoint(0, 0.0001, 101, 10),
            trackPoint(0, 0.0002, null, 20),
            trackPoint(0, 0.0003, null, 30),
            trackPoint(0, 0.0004, 105, 40)
        ]
    });

    const gaps = result.profile.filter(point => point.y === null);
    assert.equal(gaps.length, 1);
    assert.ok(result.profile.some(point => Number.isFinite(point.y)));
});

test('aggregates elapsed, climbing, sensor and heart-rate zone statistics', () => {
    const route = {
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 20,
        points: [
            trackPoint(0, 0, 100, 0, [120, null, 10, 80, 70]),
            trackPoint(0, 0.001, 110, 30, [140, null, 10, 90, 100])
        ]
    };
    const analysis = engine.analyzeRoute(route, { heartRateMax: 200 });
    const summary = engine.aggregate([analysis]);
    assert.equal(summary.rideCount, 1);
    assert.equal(summary.maxHr, 140);
    assert.equal(summary.maxCadence, 90);
    assert.equal(summary.maxPower, 100);
    assert.equal(summary.zoneMeasuredSeconds, 30);
    assert.equal(summary.elapsedTimeSec, 30);
    assert.equal(summary.stoppedTimeSec, 0);
    assert.equal(summary.unknownTimeSec, 10);
    assert.equal(summary.averageAscent, analysis.ascentM);
    assert.ok(summary.vam > 0);
    assert.ok(summary.gradeDistributionKm);
});

test('uses recorded time categories without treating missing signal as a stop', () => {
    const analysis = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        endedAt: new Date(timestamp + 30000).toISOString(),
        movingTimeSec: 0,
        timeStats: { movingMs: 12000, stoppedMs: 8000, unknownMs: 10000 },
        points: [trackPoint(0, 0, 100, 0), trackPoint(0, 0.001, 110, 30)]
    });
    assert.equal(analysis.movingTimeSec, 12);
    assert.equal(analysis.stoppedTimeSec, 8);
    assert.equal(analysis.unknownTimeSec, 10);
    assert.equal(analysis.elapsedTimeSec, 30);
});

test('replaces impossible recorded average speed with an estimate from timed GPS points', () => {
    const analysis = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        endedAt: new Date(timestamp + 10000).toISOString(),
        movingTimeSec: 1,
        timeStats: { movingMs: 1000, stoppedMs: 0, unknownMs: 9000 },
        points: [trackPoint(0, 0, 100, 0), trackPoint(0, 0.001, 100, 10)]
    });

    assert.equal(analysis.movingTimeSec, 10);
    assert.equal(analysis.movingTimeEstimated, true);
    assert.ok(analysis.averageSpeed > 39 && analysis.averageSpeed < 41);
    assert.equal(analysis.unknownTimeSec, 0);
});

test('calculates and aggregates Coggan power-zone time only from valid sensor intervals', () => {
    const route = {
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 60,
        points: [
            trackPoint(0, 0, 100, 0, [null, null, null, null, 100]),
            trackPoint(0, 0.0003, 100, 30, [null, null, null, null, 200]),
            trackPoint(0, 0.0006, 100, 60, [null, null, null, null, 300])
        ]
    };
    const analysis = engine.analyzeRoute(route, { ftpWatts: 200 });
    const summary = engine.aggregate([analysis, analysis]);
    assert.equal(analysis.powerZoneMeasuredSeconds, 60);
    assert.equal(analysis.measuredPowerWorkKj, 12);
    assert.equal(analysis.powerZoneSeconds[2], 30);
    assert.equal(analysis.powerZoneSeconds[5], 30);
    assert.equal(summary.powerZoneMeasuredSeconds, 120);
    assert.equal(summary.measuredPowerWorkKj, 24);
    assert.equal(summary.powerZoneSeconds[2], 60);
    assert.equal(summary.powerZoneSeconds[5], 60);

    const withoutFtp = engine.analyzeRoute(route);
    assert.equal(withoutFtp.powerZoneMeasuredSeconds, 60);
    assert.equal(withoutFtp.powerZoneSeconds.reduce((total, seconds) => total + seconds, 0), 0);

    const longGap = engine.analyzeRoute({
        ...route,
        points: [
            trackPoint(0, 0, 100, 0, [null, null, null, null, 100]),
            trackPoint(0, 0.0003, 100, 31, [null, null, null, null, 100])
        ]
    }, { ftpWatts: 200 });
    assert.equal(longGap.powerZoneMeasuredSeconds, 0);
});

test('calorie power coverage and mechanical work exclude stationary GPS intervals', () => {
    const result = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        movingTimeSec: 30,
        points: [
            trackPoint(0, 0, 100, 0, [null, null, null, null, 200]),
            trackPoint(0, 0.001, 100, 10, [null, null, null, null, 200]),
            trackPoint(0, 0.001, 100, 20, [null, null, null, null, 200]),
            trackPoint(0, 0.001, 100, 30, [null, null, null, null, 200])
        ]
    });

    assert.equal(result.powerZoneMeasuredSeconds, 30);
    assert.equal(result.measuredPowerMovingSeconds, 10);
    assert.equal(result.measuredPowerWorkKj, 2);

    const summary = engine.aggregate([result]);
    assert.equal(summary.measuredPowerMovingSeconds, 10);
});

test('indoor power work remains usable without wheel-speed or cadence samples', () => {
    const result = engine.analyzeRoute({
        indoor: true,
        movingTimeSec: 20,
        points: [],
        sensorSamples: [
            { elapsedSec: 0, powerWatts: 100 },
            { elapsedSec: 10, powerWatts: 200 },
            { elapsedSec: 20, powerWatts: 0 }
        ]
    });

    assert.equal(result.measuredPowerMovingSeconds, 20);
    assert.equal(result.measuredPowerWorkKj, 2.5);
});

test('marks short power estimates as unreliable instead of presenting them as ride power', () => {
    const power = engine.estimatePowerW({
        speedMs: 5,
        prevSpeedMs: 5,
        dt: 5,
        slope: 5,
        altitudeM: 100,
        massKg: 90
    });
    assert.ok(power > 300 && power < 360);
    assert.equal(engine.estimatePowerW({
        speedMs: 5, prevSpeedMs: 5, dt: 5, slope: -10, altitudeM: 100, massKg: 90
    }), 0);
    assert.equal(engine.estimatePowerW({
        speedMs: 26, prevSpeedMs: 5, dt: 5, slope: 5, altitudeM: 100, massKg: 90
    }), null);
    assert.equal(engine.estimateHeartRateFraction(225, 225), 0.9);

    const route = {
        startedAt: new Date(timestamp).toISOString(),
        points: Array.from({ length: 8 }, (_, index) =>
            trackPoint(0, index * 0.000225, 100 + index * 1.5, index * 5, [null, null, 18, null, null]))
    };
    const analysis = engine.analyzeRoute(route, {
        ftpWatts: 225,
        heartRateMax: 190,
        powerEstimate: { massKg: 90 }
    });
    const summary = engine.aggregate([analysis]);

    assert.equal(analysis.powerZoneMeasuredSeconds, 0);
    assert.equal(analysis.zoneMeasuredSeconds, 0);
    assert.equal(analysis.estimatedPowerConfidence, 'low');
    assert.ok(analysis.estimatedPowerCandidateSeconds > 0);
    assert.equal(analysis.estimatedPowerSeconds, 0);
    assert.equal(analysis.estimatedAveragePower, null);
    assert.equal(analysis.estimatedPowerZoneSeconds.reduce((total, seconds) => total + seconds, 0), 0);
    assert.equal(analysis.estimatedHrZoneMeasuredSeconds, 0);
    assert.equal(summary.unreliablePowerEstimateCount, 1);
    assert.equal(summary.estimatedPowerSeconds, 0);

    const descent = engine.analyzeRoute({
        startedAt: new Date(timestamp).toISOString(),
        points: Array.from({ length: 8 }, (_, index) =>
            trackPoint(0, index * 0.000225, 200 - index * 2.5, index * 5, [null, null, 18, null, null]))
    }, {
        ftpWatts: 225,
        heartRateMax: 190,
        powerEstimate: { massKg: 90 }
    });
    assert.equal(descent.estimatedPowerConfidence, 'low');
    assert.equal(descent.estimatedAveragePower, null);
});

test('keeps estimates only when altitude and moving-time coverage are sufficient', () => {
    const reliable = engine.analyzeRoute(steadyClimbRoute(), {
        ftpWatts: 225,
        heartRateMax: 190,
        powerEstimate: { massKg: 90 }
    });
    assert.equal(reliable.estimatedPowerConfidence, 'high');
    assert.ok(reliable.estimatedPowerCoverage >= 0.6);
    assert.ok(reliable.altitudeCoverage >= 0.75);
    assert.ok(reliable.estimatedPowerSeconds >= 300);
    assert.ok(Number.isFinite(reliable.estimatedAveragePower));
    assert.ok(reliable.estimatedPowerZoneSeconds.reduce((total, seconds) => total + seconds, 0) > 0);

    const incomplete = engine.analyzeRoute(steadyClimbRoute({ altitudeMissingFrom: 70 }), {
        ftpWatts: 225,
        heartRateMax: 190,
        powerEstimate: { massKg: 90 }
    });
    assert.equal(incomplete.estimatedPowerConfidence, 'low');
    assert.ok(incomplete.altitudeCoverage < 0.75);
    assert.equal(incomplete.estimatedAveragePower, null);
    assert.equal(incomplete.estimatedPowerSeconds, 0);
});

test('elevation tracker preserves continuity across null altitude samples', () => {
    const tracker = engine.createElevationTracker({ threshold: 1, smoothingWindow: 1 });

    tracker.add(100);
    tracker.add(null);
    tracker.add(105);

    assert.equal(tracker.gain, 5);
    assert.equal(tracker.loss, 0);
});

test('real power and heart-rate samples suppress their corresponding estimates', () => {
    const route = {
        startedAt: new Date(timestamp).toISOString(),
        points: Array.from({ length: 8 }, (_, index) =>
            trackPoint(0, index * 0.000225, 100 + index * 1.5, index * 5, [140, null, 18, null, 200]))
    };
    const analysis = engine.analyzeRoute(route, {
        ftpWatts: 225,
        heartRateMax: 190,
        powerEstimate: { massKg: 90 }
    });

    assert.ok(analysis.powerZoneMeasuredSeconds > 0);
    assert.ok(analysis.zoneMeasuredSeconds > 0);
    assert.equal(analysis.estimatedPowerSeconds, 0);
    assert.equal(analysis.estimatedPowerZoneSeconds.reduce((total, seconds) => total + seconds, 0), 0);
    assert.equal(analysis.estimatedHrZoneMeasuredSeconds, 0);
});

test('rejects invalid activity input explicitly', () => {
    assert.throws(() => engine.analyzeRoute(null), TypeError);
});
