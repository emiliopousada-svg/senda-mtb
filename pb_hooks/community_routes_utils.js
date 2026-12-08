let sharedGeoDistance = null

function communityRouteDistance(a, b) {
    if (!sharedGeoDistance) {
        const helperPath = typeof __hooks !== "undefined"
            ? `${__hooks}/geo_distance_utils.js`
            : "./geo_distance_utils.js"
        sharedGeoDistance = require(helperPath).distanceMeters
    }
    return sharedGeoDistance(a, b)
}

function communityRouteDistanceMeters(lines) {
    let distanceMeters = 0;
    for (const line of lines) {
        for (let i = 1; i < line.length; i++) {
            distanceMeters += communityRouteDistance(line[i - 1], line[i]);
        }
    }
    return distanceMeters;
}

function communityRouteElevationGain(lines) {
    let gain = 0;
    for (const line of lines || []) {
        let segment = [];
        const flush = () => {
            if (segment.length === 2) {
                const delta = segment[1] - segment[0];
                if (delta >= 3) gain += delta;
                segment = [];
                return;
            }

            let samples = [];
            let reference = null;
            for (const altitude of segment) {
                samples.push(altitude);
                if (samples.length > 5) samples.shift();
                const sorted = samples.slice().sort((a, b) => a - b);
                const middle = Math.floor(sorted.length / 2);
                const smoothed = sorted.length % 2
                    ? sorted[middle]
                    : (sorted[middle - 1] + sorted[middle]) / 2;
                if (reference === null) reference = smoothed;
                else if (smoothed - reference >= 3) {
                    gain += smoothed - reference;
                    reference = smoothed;
                } else if (reference - smoothed >= 3) {
                    reference = smoothed;
                }
            }
            segment = [];
        };

        for (const point of line || []) {
            const altitude = Array.isArray(point) && point.length > 2 && point[2] != null && point[2] !== ''
                ? Number(point[2])
                : NaN;
            if (!Number.isFinite(altitude) || altitude < -500 || altitude > 9000) {
                flush();
                continue;
            }
            segment.push(altitude);
        }
        flush();
    }
    return Math.round(gain);
}

function communityRouteTrimStart(lines, meters) {
    const result = lines.map(line => line.map(point => point.slice()));
    let remaining = meters;
    while (result.length && remaining > 0) {
        const line = result[0];
        if (line.length < 2) { result.shift(); continue; }
        let passed = 0;
        let index = 1;
        while (index < line.length) {
            const length = communityRouteDistance(line[index - 1], line[index]);
            if (passed + length >= remaining) break;
            passed += length;
            index++;
        }
        if (index >= line.length) {
            remaining -= passed;
            result.shift();
            continue;
        }
        const a = line[index - 1];
        const b = line[index];
        const length = communityRouteDistance(a, b) || 1;
        const fraction = Math.max(0, Math.min(1, (remaining - passed) / length));
        const longitudeDelta = ((b[1] - a[1] + 540) % 360) - 180;
        let longitude = a[1] + longitudeDelta * fraction;
        if (longitude > 180) longitude -= 360;
        else if (longitude < -180) longitude += 360;
        const cut = [a[0] + (b[0] - a[0]) * fraction, longitude];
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

function communityRouteTrimEnds(lines, meters) {
    let result = communityRouteTrimStart(lines, meters);
    result = communityRouteTrimStart(
        result.slice().reverse().map(line => line.slice().reverse()),
        meters
    ).reverse().map(line => line.slice().reverse());
    return result;
}

function communityRouteBounds(lines) {
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    let count = 0;
    for (const line of lines) {
        if (!Array.isArray(line)) return { error: "invalid-line" };
        for (const point of line) {
            if (!Array.isArray(point) || point.length < 2) return { error: "invalid-point" };
            const lat = Number(point[0]), lng = Number(point[1]);
            if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
                return { error: "out-of-range" };
            }
            minLat = Math.min(minLat, lat);
            maxLat = Math.max(maxLat, lat);
            minLng = Math.min(minLng, lng);
            maxLng = Math.max(maxLng, lng);
            count++;
        }
    }
    return { minLat, maxLat, minLng, maxLng, count };
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = {
        communityRouteBounds,
        communityRouteDistance,
        communityRouteDistanceMeters,
        communityRouteElevationGain,
        communityRouteTrimEnds
    };
}
