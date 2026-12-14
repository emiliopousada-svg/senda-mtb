'use strict';

/*
 * SENDA MTB · Virtual route geometry.
 * Parses GPX geometry and elevation without using device GPS or outdoor route stores.
 */
(function (root, factory) {
    const api = factory();
    root.SendaVirtualRouteEngine = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const EARTH_RADIUS_M = 6371008.8;
    const MAX_GPX_BYTES = 15 * 1024 * 1024;
    const MAX_ROUTE_POINTS = 50000;

    function createId() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return 'vroute-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    function decodeXmlText(value) {
        return String(value || '')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'");
    }

    function haversineMeters(a, b) {
        const toRad = value => value * Math.PI / 180;
        const lat1 = toRad(a.lat), lat2 = toRad(b.lat);
        const deltaLat = lat2 - lat1;
        const deltaLon = toRad(b.lon - a.lon);
        const h = Math.sin(deltaLat / 2) ** 2
            + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
        return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
    }

    function buildRoute(input) {
        if (!input || typeof input !== 'object' || !Array.isArray(input.points)) {
            throw new TypeError('La ruta virtual no contiene puntos.');
        }
        if (input.points.length < 2 || input.points.length > MAX_ROUTE_POINTS) {
            throw new RangeError('La ruta debe contener entre 2 y 50000 puntos.');
        }
        const points = [];
        let totalDistanceM = 0;
        let totalAscentM = 0;
        let totalDescentM = 0;
        for (let index = 0; index < input.points.length; index++) {
            const point = input.points[index];
            if (!point || typeof point !== 'object') throw new TypeError('Punto GPX no válido.');
            const lat = Number(point.lat), lon = Number(point.lon);
            const elevationM = point.elevationM == null ? null : Number(point.elevationM);
            if (!Number.isFinite(lat) || lat < -90 || lat > 90
                || !Number.isFinite(lon) || lon < -180 || lon > 180) {
                throw new RangeError('La ruta contiene coordenadas fuera de rango.');
            }
            if (elevationM !== null && (!Number.isFinite(elevationM) || elevationM < -12000 || elevationM > 10000)) {
                throw new RangeError('La ruta contiene una elevación no válida.');
            }
            if (index > 0) {
                const previous = points[index - 1];
                totalDistanceM += haversineMeters(previous, { lat, lon });
                if (previous.elevationM !== null && elevationM !== null) {
                    const delta = elevationM - previous.elevationM;
                    if (delta > 0) totalAscentM += delta;
                    else if (delta < 0) totalDescentM += Math.abs(delta);
                }
            }
            points.push({
                lat,
                lon,
                elevationM,
                distanceM: totalDistanceM,
                ascentM: totalAscentM,
                descentM: totalDescentM
            });
        }
        if (!Number.isFinite(totalDistanceM) || totalDistanceM <= 0) {
            throw new RangeError('La ruta no tiene una distancia válida.');
        }
        const name = typeof input.name === 'string' && input.name.trim()
            ? input.name.trim().slice(0, 120)
            : 'Ruta virtual';
        const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : createId();
        return {
            schemaVersion: 1,
            id,
            name,
            source: 'gpx',
            pointCount: points.length,
            totalDistanceM,
            totalAscentM,
            totalDescentM,
            hasElevation: points.some(point => point.elevationM !== null),
            points,
            createdAt: typeof input.createdAt === 'string' ? input.createdAt : new Date().toISOString()
        };
    }

    function parseGpx(xml, fallbackName = 'Ruta GPX') {
        if (typeof xml !== 'string' || !xml.trim()) throw new TypeError('El archivo GPX está vacío.');
        if (new TextEncoder().encode(xml).byteLength > MAX_GPX_BYTES) {
            throw new RangeError('El archivo GPX supera el límite de 15 MB.');
        }
        if (!/<(?:[\w-]+:)?gpx\b/i.test(xml)) throw new TypeError('El archivo no parece ser un GPX válido.');
        const trackPoints = [...xml.matchAll(/<(?:[\w-]+:)?trkpt\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/(?:[\w-]+:)?trkpt\s*>)/gi)];
        const routePoints = [...xml.matchAll(/<(?:[\w-]+:)?rtept\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/(?:[\w-]+:)?rtept\s*>)/gi)];
        const matches = trackPoints.length ? trackPoints : routePoints;
        if (matches.length < 2) throw new RangeError('El GPX debe incluir al menos dos puntos de track o ruta.');
        if (matches.length > MAX_ROUTE_POINTS) throw new RangeError('El GPX supera los 50000 puntos permitidos.');
        const points = matches.map(match => {
            const attributes = match[1];
            const body = match[2] || '';
            const getAttribute = name => {
                const found = attributes.match(new RegExp("(?:^|\\s)" + name + "\\s*=\\s*([\"\'])(.*?)\\1", "i"));
                return found ? Number(found[2]) : NaN;
            };
            const elevationMatch = body.match(/<(?:[\w-]+:)?ele\b[^>]*>\s*([-+\d.eE]+)\s*<\/(?:[\w-]+:)?ele\s*>/i);
            return {
                lat: getAttribute('lat'),
                lon: getAttribute('lon'),
                elevationM: elevationMatch ? Number(elevationMatch[1]) : null
            };
        });
        const nameMatch = xml.match(/<(?:[\w-]+:)?name\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?name\s*>/i);
        const name = nameMatch ? decodeXmlText(nameMatch[1].replace(/<[^>]+>/g, '').trim()) : fallbackName;
        return buildRoute({ name: name || fallbackName, points });
    }

    function findSegment(route, distanceM) {
        const points = route && route.points;
        if (!Array.isArray(points) || points.length < 2) throw new TypeError('La ruta virtual no está cargada.');
        const distance = Math.max(0, Math.min(Number(distanceM) || 0, route.totalDistanceM));
        let low = 0, high = points.length - 1;
        while (low < high - 1) {
            const middle = Math.floor((low + high) / 2);
            if (points[middle].distanceM <= distance) low = middle;
            else high = middle;
        }
        return { index: low, distance };
    }

    function pointAtDistance(route, distanceM) {
        const { index, distance } = findSegment(route, distanceM);
        const a = route.points[index], b = route.points[index + 1];
        const span = b.distanceM - a.distanceM;
        const ratio = span > 0 ? Math.max(0, Math.min(1, (distance - a.distanceM) / span)) : 0;
        return {
            lat: a.lat + (b.lat - a.lat) * ratio,
            lon: a.lon + (b.lon - a.lon) * ratio,
            elevationM: a.elevationM === null || b.elevationM === null
                ? null : a.elevationM + (b.elevationM - a.elevationM) * ratio,
            distanceM: distance
        };
    }

    function gradeAtDistance(route, distanceM, windowM = 30) {
        const distance = Math.max(0, Math.min(Number(distanceM) || 0, route.totalDistanceM));
        const halfWindow = Math.max(5, Number.isFinite(windowM) ? windowM / 2 : 15);
        const start = Math.max(0, distance - halfWindow);
        const end = Math.min(route.totalDistanceM, distance + halfWindow);
        if (end <= start) return null;
        const a = pointAtDistance(route, start);
        const b = pointAtDistance(route, end);
        if (a.elevationM === null || b.elevationM === null) return null;
        return Math.round(((b.elevationM - a.elevationM) / (end - start)) * 10000) / 100;
    }

    function progressAtDistance(route, distanceM, gradeWindowM = 30) {
        const { index, distance } = findSegment(route, distanceM);
        const a = route.points[index], b = route.points[index + 1];
        const span = b.distanceM - a.distanceM;
        const ratio = span > 0 ? Math.max(0, Math.min(1, (distance - a.distanceM) / span)) : 0;
        let ascentM = a.ascentM;
        let descentM = a.descentM;
        if (a.elevationM !== null && b.elevationM !== null) {
            const partialDelta = (b.elevationM - a.elevationM) * ratio;
            if (partialDelta > 0) ascentM += partialDelta;
            else if (partialDelta < 0) descentM += Math.abs(partialDelta);
        }
        const completed = distance >= route.totalDistanceM;
        return {
            distanceM: distance,
            elevationM: pointAtDistance(route, distance).elevationM,
            ascentM,
            descentM,
            gradePercent: completed ? 0 : gradeAtDistance(route, distance, gradeWindowM),
            completed
        };
    }

    return Object.freeze({
        MAX_GPX_BYTES,
        MAX_ROUTE_POINTS,
        buildRoute,
        parseGpx,
        pointAtDistance,
        gradeAtDistance,
        progressAtDistance
    });
});
