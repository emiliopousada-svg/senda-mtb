'use strict';

(function (root, factory) {
    const api = factory();
    root.MTBGeoDistance = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    function distanceMeters(from, to) {
        if (!Array.isArray(from) || !Array.isArray(to)) return NaN;
        const lat1 = Number(from[0]), lon1 = Number(from[1]);
        const lat2 = Number(to[0]), lon2 = Number(to[1]);
        if (![lat1, lon1, lat2, lon2].every(Number.isFinite)
            || Math.abs(lat1) > 90 || Math.abs(lat2) > 90
            || Math.abs(lon1) > 180 || Math.abs(lon2) > 180) return NaN;
        const radians = Math.PI / 180;
        const latitude1 = lat1 * radians;
        const latitude2 = lat2 * radians;
        const deltaLatitude = (lat2 - lat1) * radians;
        const deltaLongitude = (lon2 - lon1) * radians;
        const haversine = Math.sin(deltaLatitude / 2) ** 2
            + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(deltaLongitude / 2) ** 2;
        return 6371000 * 2 * Math.atan2(
            Math.sqrt(Math.min(1, haversine)),
            Math.sqrt(Math.max(0, 1 - haversine))
        );
    }

    return { distanceMeters };
});
