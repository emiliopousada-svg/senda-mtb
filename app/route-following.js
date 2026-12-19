'use strict';

//  AVISO DE DESVÍO
// ============================================================
const ROUTE_SPATIAL_CELL_SIZE_M = 100;
const ROUTE_SPATIAL_SEARCH_RADIUS_CELLS = 3;
const ROUTE_DIRECTIONS_MAX_POINTS_PER_SEGMENT = 2000;
const ROUTE_DIRECTIONS_MAX_TOTAL_POINTS = 8000;
const ROUTE_DIRECTIONS_MAX_SEGMENTS = 4;
const ROUTE_REROUTE_MIN_FIXES = 3;
const ROUTE_REROUTE_DELAY_MS = 8000;
const ROUTE_REROUTE_RETRY_MS = 30000;
const ROUTE_REJOIN_LOOKAHEAD_M = 500;
let offlineRouteEngine = null;
let offlineRouteEngineManifest = null;
let offlineRouteEngineInitializations = new Map();
let offlineRouteEngineInitializationQueue = Promise.resolve();

function pointSegDistM(p, a, b) { // metros de p al segmento a-b (proyección local)
    const k = Math.cos(p[0] * Math.PI / 180);
    const ax = (a[1] - p[1]) * k * 111320, ay = (a[0] - p[0]) * 110540;
    const bx = (b[1] - p[1]) * k * 111320, by = (b[0] - p[0]) * 110540;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? -(ax * dx + ay * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(ax + t * dx, ay + t * dy);
}

function pointSegFraction(p, a, b) {
    const k = Math.cos(p[0] * Math.PI / 180);
    const ax = (a[1] - p[1]) * k * 111320, ay = (a[0] - p[0]) * 110540;
    const bx = (b[1] - p[1]) * k * 111320, by = (b[0] - p[0]) * 110540;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    if (!l2) return 0;
    return Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2));
}

function buildRouteSpatialIndex(points, breakBefore = []) {
    let latitudeTotal = 0, latitudeCount = 0;
    points.forEach(point => {
        if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return;
        latitudeTotal += point[0];
        latitudeCount++;
    });
    const longitudeScale = 111320 * Math.cos((latitudeCount ? latitudeTotal / latitudeCount : 0) * Math.PI / 180);
    const cells = new Map();
    const longSegments = [];
    const addSegment = (key, index) => {
        let segments = cells.get(key);
        if (!segments) cells.set(key, segments = []);
        segments.push(index);
    };

    for (let index = 0; index < points.length - 1; index++) {
        const from = points[index], to = points[index + 1];
        if (!Array.isArray(from) || !Array.isArray(to)
            || !Number.isFinite(from[0]) || !Number.isFinite(from[1])
            || !Number.isFinite(to[0]) || !Number.isFinite(to[1])
            || breakBefore[index + 1]) continue;
        const fromX = from[1] * longitudeScale, fromY = from[0] * 110540;
        const toX = to[1] * longitudeScale, toY = to[0] * 110540;
        const cellX = Math.floor((toX - fromX) / ROUTE_SPATIAL_CELL_SIZE_M);
        const cellY = Math.floor((toY - fromY) / ROUTE_SPATIAL_CELL_SIZE_M);
        const requiredSteps = Math.max(Math.abs(cellX), Math.abs(cellY), 1);
        if (requiredSteps > 4096) {
            longSegments.push(index);
            continue;
        }
        const steps = requiredSteps;
        let previousKey = null;
        for (let step = 0; step <= steps; step++) {
            const fraction = step / steps;
            const key = `${Math.floor((fromX + (toX - fromX) * fraction) / ROUTE_SPATIAL_CELL_SIZE_M)}:`
                + `${Math.floor((fromY + (toY - fromY) * fraction) / ROUTE_SPATIAL_CELL_SIZE_M)}`;
            if (key !== previousKey) addSegment(key, index);
            previousKey = key;
        }
    }

    return { cells, longitudeScale, longSegments };
}

function findRouteSpatialMatch(position, spatialIndex, points, breakBefore = [], segmentIds = null) {
    const x = position[1] * spatialIndex.longitudeScale;
    const y = position[0] * 110540;
    const cellX = Math.floor(x / ROUTE_SPATIAL_CELL_SIZE_M);
    const cellY = Math.floor(y / ROUTE_SPATIAL_CELL_SIZE_M);
    const candidates = new Set();
    for (let offsetY = -ROUTE_SPATIAL_SEARCH_RADIUS_CELLS;
        offsetY <= ROUTE_SPATIAL_SEARCH_RADIUS_CELLS; offsetY++) {
        for (let offsetX = -ROUTE_SPATIAL_SEARCH_RADIUS_CELLS;
            offsetX <= ROUTE_SPATIAL_SEARCH_RADIUS_CELLS; offsetX++) {
            const segments = spatialIndex.cells.get(`${cellX + offsetX}:${cellY + offsetY}`);
            if (segments) segments.forEach(index => candidates.add(index));
        }
    }
    if (spatialIndex.longSegments) {
        spatialIndex.longSegments.forEach(index => candidates.add(index));
    }

    let bestIndex = null, bestDistance = Infinity;
    candidates.forEach(index => {
        if (!Array.isArray(points[index]) || !Array.isArray(points[index + 1])
            || (breakBefore && breakBefore[index + 1])) return;
        const distance = pointSegDistM(position, points[index], points[index + 1]);
        if (distance < bestDistance) {
            bestIndex = index;
            bestDistance = distance;
        }
    });
    return bestIndex === null ? null : {
        index: bestIndex,
        distance: bestDistance,
        segmentId: segmentIds ? segmentIds[bestIndex] : null
    };
}

function buildRouteCumulativeDistances(points, breakBefore = []) {
    const cumulative = [0];
    for (let i = 1; i < points.length; i++) {
        const startsNewSegment = !Array.isArray(points[i - 1])
            || !Array.isArray(points[i])
            || breakBefore[i];
        cumulative.push(cumulative[i - 1]
            + (startsNewSegment ? 0 : dist(points[i - 1], points[i])));
    }
    return cumulative;
}

function routePointAtDistance(points, cumulative, distance, first = 0, last = cumulative.length - 1) {
    if (distance <= cumulative[first]) return points[first];
    if (distance >= cumulative[last]) return points[last];
    let low = first, high = last;
    while (low + 1 < high) {
        const middle = Math.floor((low + high) / 2);
        if (cumulative[middle] < distance) low = middle;
        else high = middle;
    }
    const segmentLength = cumulative[high] - cumulative[low];
    const fraction = segmentLength ? (distance - cumulative[low]) / segmentLength : 0;
    return [
        points[low][0] + (points[high][0] - points[low][0]) * fraction,
        points[low][1] + (points[high][1] - points[low][1]) * fraction
    ];
}

function buildRouteManeuvers(points, cumulative, breakBefore = []) {
    const sampleDistance = 18;
    const minAngle = 45;
    const minSeparation = 20;
    const candidates = [];
    let segmentStart = 0;
    for (let boundary = 0; boundary <= points.length; boundary++) {
        const startsNewSegment = boundary < points.length
            && boundary > segmentStart
            && breakBefore[boundary];
        if (boundary < points.length
            && Array.isArray(points[boundary])
            && !startsNewSegment) continue;

        const segmentEnd = boundary - 1;
        if (segmentEnd - segmentStart >= 2) {
            const segmentStartDistance = cumulative[segmentStart];
            const segmentEndDistance = cumulative[segmentEnd];
            for (let i = segmentStart + 1; i < segmentEnd; i++) {
                const distance = cumulative[i];
                if (distance - segmentStartDistance < sampleDistance
                    || segmentEndDistance - distance < sampleDistance) continue;
                const before = routePointAtDistance(
                    points, cumulative, distance - sampleDistance, segmentStart, segmentEnd
                );
                const after = routePointAtDistance(
                    points, cumulative, distance + sampleDistance, segmentStart, segmentEnd
                );
                const incoming = bearingBetween(before, points[i]);
                const outgoing = bearingBetween(points[i], after);
                const angle = ((outgoing - incoming + 540) % 360) - 180;
                if (Math.abs(angle) < minAngle || Math.abs(angle) >= 160) continue;
                const candidate = {
                    distanceMeters: distance,
                    segmentId: segmentStart,
                    direction: angle > 0 ? 'derecha' : 'izquierda',
                    angle: Math.abs(angle)
                };
                const previous = candidates[candidates.length - 1];
                if (previous && previous.segmentId === candidate.segmentId
                    && candidate.distanceMeters - previous.distanceMeters < minSeparation) {
                    if (candidate.angle > previous.angle) candidates[candidates.length - 1] = candidate;
                } else {
                    candidates.push(candidate);
                }
            }
        }
        segmentStart = boundary < points.length && Array.isArray(points[boundary])
            ? boundary
            : boundary + 1;
    }
    return candidates;
}

function buildRouteDirectionsSegments(route) {
    const segments = [];
    let totalPoints = 0;
    let tooManySegments = false;
    let segmentStart = null;
    const points = route.pts;
    const flushSegment = end => {
        if (segmentStart === null) return;
        if (end - segmentStart < 1) {
            segmentStart = null;
            return;
        }
        if (segments.length >= ROUTE_DIRECTIONS_MAX_SEGMENTS) {
            tooManySegments = true;
            segmentStart = null;
            return;
        }
        const segmentLength = route.cumulativeMeters[end] - route.cumulativeMeters[segmentStart];
        const targetSpacing = Math.max(12, segmentLength / (ROUTE_DIRECTIONS_MAX_POINTS_PER_SEGMENT - 1));
        const selected = [segmentStart];
        for (let index = segmentStart + 1; index < end; index++) {
            const previousSelected = selected[selected.length - 1];
            const distanceFromPrevious = route.cumulativeMeters[index]
                - route.cumulativeMeters[previousSelected];
            const incoming = bearingBetween(points[index - 1], points[index]);
            const outgoing = bearingBetween(points[index], points[index + 1]);
            const turnAngle = Math.abs(((outgoing - incoming + 540) % 360) - 180);
            if (distanceFromPrevious >= targetSpacing || (distanceFromPrevious >= 5 && turnAngle >= 30)) {
                selected.push(index);
            }
        }
        selected.push(end);
        const bounded = selected.length <= ROUTE_DIRECTIONS_MAX_POINTS_PER_SEGMENT
            ? selected
            : Array.from({ length: ROUTE_DIRECTIONS_MAX_POINTS_PER_SEGMENT }, (_, index) =>
                selected[Math.round(index * (selected.length - 1) / (ROUTE_DIRECTIONS_MAX_POINTS_PER_SEGMENT - 1))]
            );
        const tracePoints = bounded.map(index => points[index]);
        totalPoints += tracePoints.length;
        segments.push({
            segmentId: route.segmentIds ? route.segmentIds[segmentStart] : segmentStart,
            startDistanceMeters: route.cumulativeMeters[segmentStart],
            lengthMeters: segmentLength,
            points: tracePoints
        });
        segmentStart = null;
    };

    for (let index = 0; index <= points.length; index++) {
        const point = index < points.length ? points[index] : null;
        const validPoint = Array.isArray(point)
            && Number.isFinite(point[0]) && Number.isFinite(point[1]);
        const startsNewSegment = validPoint && segmentStart !== null
            && route.breakBefore[index];
        if (!validPoint || startsNewSegment) flushSegment(index - 1);
        if (validPoint && segmentStart === null) segmentStart = index;
    }

    if (tooManySegments || segments.length > ROUTE_DIRECTIONS_MAX_SEGMENTS
        || totalPoints > ROUTE_DIRECTIONS_MAX_TOTAL_POINTS) return null;
    return segments.length ? segments : null;
}

function requestRealRouteDirections(route) {
    if (typeof navigator === 'undefined' || navigator.onLine === false
        || typeof cloudApi !== 'function' || typeof AbortController !== 'function') return;
    const segments = buildRouteDirectionsSegments(route);
    if (!segments) return;

    const controller = new AbortController();
    route.directionsController = controller;
    Promise.resolve().then(() => cloudApi('/api/mtb/navigation/maneuvers', 'POST', { segments }, {
        timeoutMs: 10000,
        signal: controller.signal
    })).then(result => {
        if (followedRoute !== route || controller.signal.aborted) return;
        if (!result || result.source !== 'valhalla' || !Array.isArray(result.maneuvers)) {
            throw new Error('El servicio de navegación devolvió indicaciones no válidas.');
        }
        const lastAnnouncedDistance = route.lastManeuverAnnouncedDistance;
        const maneuvers = result.maneuvers
            .filter(maneuver => maneuver
                && Number.isFinite(maneuver.distanceMeters)
                && Number.isSafeInteger(maneuver.segmentId)
                && typeof maneuver.instruction === 'string')
            .map(maneuver => ({
                distanceMeters: maneuver.distanceMeters,
                segmentId: maneuver.segmentId,
                instruction: maneuver.instruction
                    .replace(/[\u0000-\u001f\u007f]/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 180)
            }))
            .filter(maneuver => maneuver.instruction
                && (lastAnnouncedDistance === undefined
                    || maneuver.distanceMeters > lastAnnouncedDistance + 20))
            .sort((a, b) => a.distanceMeters - b.distanceMeters);
        route.maneuvers = maneuvers;
        route.nextManeuverIndex = 0;
        route.nextManeuverWakeIndex = 0;
        if (typeof setRouteDirectionsAttribution === 'function') {
            setRouteDirectionsAttribution(true);
        }
    }).catch(error => {
        if (followedRoute !== route || controller.signal.aborted
            || error.name === 'AbortError') return;
        console.warn('No se pudieron cargar indicaciones giro a giro:', error);
        toast('No se pudieron cargar indicaciones reales; se mantienen los giros aproximados.', 5000);
    }).finally(() => {
        if (route.directionsController === controller) route.directionsController = null;
    });
}

function decodeRoutePolyline6(encoded) {
    if (typeof encoded !== 'string' || !encoded.length || encoded.length > 1000000) {
        throw new Error('El servicio de routing devolvió una geometría no válida.');
    }
    const points = [];
    let index = 0, latitude = 0, longitude = 0;
    while (index < encoded.length) {
        let result = 0, shift = 0, byte;
        do {
            if (index >= encoded.length || shift > 30) throw new Error('La geometría de routing está truncada.');
            byte = encoded.charCodeAt(index++) - 63;
            if (byte < 0 || byte > 63) throw new Error('La geometría de routing contiene caracteres no válidos.');
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);
        latitude += result & 1 ? ~(result >> 1) : result >> 1;

        result = 0;
        shift = 0;
        do {
            if (index >= encoded.length || shift > 30) throw new Error('La geometría de routing está truncada.');
            byte = encoded.charCodeAt(index++) - 63;
            if (byte < 0 || byte > 63) throw new Error('La geometría de routing contiene caracteres no válidos.');
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);
        longitude += result & 1 ? ~(result >> 1) : result >> 1;

        const point = [latitude / 1e6, longitude / 1e6];
        if (Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180) {
            throw new Error('La geometría de routing contiene coordenadas no válidas.');
        }
        points.push(point);
        if (points.length > 20000) throw new Error('La geometría de routing supera el límite de puntos.');
    }
    if (points.length < 2) throw new Error('La ruta recalculada no tiene suficientes puntos.');
    return points;
}

function routeManeuversFromLeg(leg) {
    if (!leg || !Array.isArray(leg.maneuvers)) return [];
    let distanceMeters = 0;
    const maneuvers = [];
    leg.maneuvers.forEach(maneuver => {
        if (!maneuver) return;
        const lengthMeters = Number(maneuver.length) * 1000;
        const instruction = typeof maneuver.instruction === 'string'
            ? maneuver.instruction.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
            : '';
        const type = Number(maneuver.type);
        if (instruction && Number.isFinite(lengthMeters) && lengthMeters >= 0
            && type !== 1 && type !== 4 && type !== 5 && type !== 6) {
            maneuvers.push({ distanceMeters, instruction });
        }
        if (Number.isFinite(lengthMeters) && lengthMeters > 0) distanceMeters += lengthMeters;
    });
    return maneuvers;
}

async function getOfflineRouteEngine(manifestUrl) {
    if (offlineRouteEngine && offlineRouteEngineManifest === manifestUrl) return offlineRouteEngine;
    const pending = offlineRouteEngineInitializations.get(manifestUrl);
    if (pending) return pending;
    const initialization = offlineRouteEngineInitializationQueue.catch(() => {}).then(async () => {
        if (offlineRouteEngine && offlineRouteEngineManifest === manifestUrl) return offlineRouteEngine;
        const previousEngine = offlineRouteEngine;
        offlineRouteEngine = null;
        offlineRouteEngineManifest = null;
        if (previousEngine) await previousEngine.dispose();
        if (!window.MTBRouteEngine) {
            await new Promise((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error('El motor de routing local no está disponible.')), 10000);
                window.addEventListener('mtb-route-engine-ready', () => {
                    clearTimeout(timeout);
                    resolve();
                }, { once: true });
            });
        }
        const engine = await window.MTBRouteEngine.createRouter({
            manifestUrl,
            transport: 'individual-tiles',
            workerUrl: new URL('lib/worker.js', document.baseURI),
            wasmUrl: new URL('lib/valhalla-browser.wasm', document.baseURI),
            timeoutMs: 15000,
            memoryBudgetBytes: 32 * 1024 * 1024
        });
        offlineRouteEngine = engine;
        offlineRouteEngineManifest = manifestUrl;
        return engine;
    });
    offlineRouteEngineInitializations.set(manifestUrl, initialization);
    offlineRouteEngineInitializationQueue = initialization;
    try {
        return await initialization;
    } finally {
        if (offlineRouteEngineInitializations.get(manifestUrl) === initialization) {
            offlineRouteEngineInitializations.delete(manifestUrl);
        }
    }
}

async function calculateRouteRecalculation(origin, destination, signal) {
    let installedGraph = null;
    if (typeof getOfflineRoutingGraphForRoute === 'function') {
        try {
            installedGraph = await getOfflineRoutingGraphForRoute(origin, destination);
        } catch (error) {
            console.warn('No se pudo localizar un grafo de routing offline:', error);
        }
    }
    if (installedGraph) {
        try {
            const router = await getOfflineRouteEngine(installedGraph.manifestUrl);
            const result = await router.route({
                origin: { lat: origin[0], lon: origin[1] },
                destination: { lat: destination[0], lon: destination[1] },
                costing: 'bicycle'
            }, { signal });
            const leg = result && result.native && result.native.trip
                && result.native.trip.legs && result.native.trip.legs[0];
            if (!leg) throw new Error('El motor local no encontró un camino hasta la ruta.');
            const distanceMeters = Number(leg.summary && leg.summary.length) * 1000;
            return {
                source: 'valhalla-local',
                shape: leg.shape,
                distanceMeters,
                maneuvers: routeManeuversFromLeg(leg)
            };
        } catch (error) {
            if (signal.aborted || error.name === 'AbortError' || navigator.onLine === false) throw error;
            console.warn('El grafo offline no pudo calcular la reincorporación; se probará Valhalla online:', error);
        }
    }
    if (navigator.onLine === false) {
        throw new Error('Sin conexión y sin un grafo offline que cubra el tramo de reincorporación. Descarga el grafo de esta región antes de salir.');
    }
    if (typeof cloudApi !== 'function') throw new Error('El servicio online de recálculo no está disponible.');
    const result = await cloudApi('/api/mtb/navigation/recalculate', 'POST', {
        origin,
        destination
    }, { timeoutMs: 12000, signal });
    if (!result || result.source !== 'valhalla' || typeof result.shape !== 'string'
        || !Array.isArray(result.maneuvers) || !Number.isFinite(result.distanceMeters)) {
        throw new Error('El servicio online devolvió un recálculo no válido.');
    }
    return { ...result, source: 'valhalla-online' };
}

function routeRejoinTargetIndex(route, match) {
    if (!route || !Array.isArray(route.pts) || !Array.isArray(route.segmentIds)
        || !Array.isArray(route.cumulativeMeters) || !Number.isInteger(match.index)) return null;
    const startIndex = Math.max(0, Math.min(route.pts.length - 1, match.index + 1));
    const segmentId = route.segmentIds[match.index];
    if (segmentId === null || segmentId === undefined) return null;
    const startDistance = route.cumulativeMeters[match.index] || 0;
    let targetIndex = null;
    for (let index = startIndex; index < route.pts.length; index++) {
        if (!Array.isArray(route.pts[index]) || route.segmentIds[index] !== segmentId) break;
        targetIndex = index;
        if ((route.cumulativeMeters[index] || 0) - startDistance >= ROUTE_REJOIN_LOOKAHEAD_M) break;
    }
    return targetIndex;
}

function applyRecalculatedRoute(route, targetIndex, result, origin) {
    if (!result || !Number.isFinite(result.distanceMeters) || result.distanceMeters <= 0) {
        throw new Error('El servicio de routing devolvió una distancia no válida.');
    }
    const points = decodeRoutePolyline6(result.shape);
    if (dist(points[0], origin) > 100
        || dist(points[points.length - 1], route.pts[targetIndex]) > 100) {
        throw new Error('El camino recalculado no conecta con la posición y la ruta prevista.');
    }
    points[0] = origin;
    points[points.length - 1] = route.pts[targetIndex];
    const oldPoints = route.pts;
    const oldProfilePoints = route.profilePoints;
    const remaining = oldPoints.slice(targetIndex + 1);
    const remainingProfile = oldProfilePoints.slice(targetIndex + 1);
    const reroutedPoints = points.map(point => [point[0], point[1]]);
    const nextPoints = reroutedPoints.concat(remaining);
    const nextProfilePoints = reroutedPoints.map(point => [point[0], point[1], null, null, null])
        .concat(remainingProfile);
    const nextBreakBefore = nextPoints.map((_, index) => index >= reroutedPoints.length
        ? route.breakBefore[targetIndex + 1 + index - reroutedPoints.length] === true
        : false);
    let segmentId = null;
    const nextSegmentIds = nextPoints.map((point, index) => {
        if (!Array.isArray(point)) {
            segmentId = null;
            return null;
        }
        if (segmentId === null || nextBreakBefore[index]) segmentId = index;
        return segmentId;
    });
    const nextCumulative = buildRouteCumulativeDistances(nextPoints, nextBreakBefore);
    route.pts = nextPoints;
    route.profilePoints = nextProfilePoints;
    route.breakBefore = nextBreakBefore;
    route.segmentIds = nextSegmentIds;
    route.cumulativeMeters = nextCumulative;
    route.spatialIndex = buildRouteSpatialIndex(nextPoints, nextBreakBefore);
    route.maneuvers = buildRouteManeuvers(nextPoints, nextCumulative, nextBreakBefore);
    route.nextManeuverIndex = 0;
    route.nextManeuverWakeIndex = 0;
    route.lastManeuverAnnouncedDistance = undefined;
    route.gainCum = gainCumulative(nextProfilePoints);
    route.progressIndex = 0;
    route.recalculationSource = result.source;
    if (route.directionsController) route.directionsController.abort();
    offRouteState = false;
    if (savedRouteLayer) savedRouteLayer.setLatLngs(buildSegments(nextPoints));
    renderMapRouteProfile({
        points: nextProfilePoints,
        name: route.name,
        elevationGain: route.gainCum.length ? route.gainCum[route.gainCum.length - 1] : 0
    });
    if (typeof setRouteDirectionsAttribution === 'function') setRouteDirectionsAttribution(true);
    requestRealRouteDirections(route);
    return points.length;
}

function requestRouteRecalculation(lat, lon, match) {
    const route = followedRoute;
    if (!isRecording || isPaused || !route || !route.hasReachedRoute
        || !Array.isArray(route.pts) || route.rerouting
        || Date.now() - (route.lastRecalculationAt || 0) < ROUTE_REROUTE_RETRY_MS) return;
    const targetIndex = routeRejoinTargetIndex(route, match);
    if (targetIndex === null || !Array.isArray(route.pts[targetIndex])) return;
    const controller = new AbortController();
    route.rerouting = true;
    route.lastRecalculationAt = Date.now();
    route.recalculationController = controller;
    toast('Buscando un camino para reincorporarte a la ruta…', 5000);
    calculateRouteRecalculation([lat, lon], route.pts[targetIndex], controller.signal).then(result => {
        if (followedRoute !== route || controller.signal.aborted) return;
        const points = applyRecalculatedRoute(route, targetIndex, result, [lat, lon]);
        route.offRouteFixCount = 0;
        route.offRouteSince = 0;
        route.rerouting = false;
        toast(`Ruta recalculada para reincorporarte (${points} puntos).`, 5000);
    }).catch(error => {
        if (followedRoute !== route) return;
        if (controller.signal.aborted) {
            route.rerouting = false;
            return;
        }
        console.error('No se pudo recalcular la ruta:', error);
        route.rerouting = false;
        toast(error.message || 'No se pudo recalcular la ruta; sigue las indicaciones de desvío.', 7000);
    }).finally(() => {
        if (route.recalculationController === controller) route.recalculationController = null;
    });
}

function unlockOffRouteSound() {
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) return;
    try {
        if (!offRouteAudioContext) offRouteAudioContext = new AudioContextCtor();
        if (offRouteAudioContext.state === 'suspended') offRouteAudioContext.resume().catch(() => {});
    } catch (e) {}
}

function playRouteSound(frequencies) {
    if (localStorage.getItem('mtb_pro_route_sound') === '0') return;
    const ctx = offRouteAudioContext;
    if (!ctx || ctx.state !== 'running') return;
    const start = ctx.currentTime;
    frequencies.forEach((frequency, i) => {
        const at = start + i * 0.22;
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, at);
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.linearRampToValueAtTime(0.18, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(at);
        oscillator.stop(at + 0.17);
    });
}

function playOffRouteSound() { playRouteSound([880, 660]); }
function playBackOnRouteSound() { playRouteSound([660, 880, 1040]); }

function announceRouteVoiceFallback(message) {
    if (typeof toast === 'function') toast(message, 7000);
    const text = String(message || '').toLocaleLowerCase('es-ES');
    const frequencies = text.includes('izquierda') ? [740, 520]
        : text.includes('derecha') ? [520, 740]
            : [880, 880, 660];
    playRouteSound(frequencies);
}

function announceRouteVoice(message) {
    if (localStorage.getItem('mtb_pro_route_voice') === '0') return;
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance !== 'function') {
        announceRouteVoiceFallback(message);
        return;
    }
    try {
        const voices = typeof window.speechSynthesis.getVoices === 'function'
            ? window.speechSynthesis.getVoices() : [];
        const localSpanishVoice = voices.find(voice => voice.localService === true
            && typeof voice.lang === 'string' && /^es(?:-|$)/i.test(voice.lang));
        if (!localSpanishVoice) {
            announceRouteVoiceFallback(message);
            return;
        }
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(message);
        utterance.lang = 'es-ES';
        utterance.voice = localSpanishVoice;
        utterance.rate = 1;
        utterance.pitch = 1;
        utterance.volume = 0.9;
        utterance.onerror = event => {
            if (!event || !['canceled', 'interrupted'].includes(event.error)) {
                announceRouteVoiceFallback(message);
            }
        };
        window.speechSynthesis.speak(utterance);
    } catch (error) {
        console.warn('No se pudo emitir el aviso de navegación por voz:', error);
        announceRouteVoiceFallback(message);
    }
}

function findFollowedRouteMatch(lat, lon) {
    const pts = followedRoute && followedRoute.pts;
    if (!pts || pts.length < 2) return null;

    const lastSegment = pts.length - 2;
    const hint = Number.isInteger(followedRoute.progressIndex) ? followedRoute.progressIndex : 0;
    const position = [lat, lon];
    const scan = (from, to) => {
        let bestIndex = null;
        let bestDistance = Infinity;
        for (let i = from; i <= to; i++) {
            if (!Array.isArray(pts[i]) || !Array.isArray(pts[i + 1])
                || (followedRoute.breakBefore && followedRoute.breakBefore[i + 1])) continue;
            const distance = pointSegDistM(position, pts[i], pts[i + 1]);
            if (distance < bestDistance) {
                bestIndex = i;
                bestDistance = distance;
            }
        }
        return bestIndex === null ? null : {
            index: bestIndex,
            distance: bestDistance,
            segmentId: followedRoute.segmentIds ? followedRoute.segmentIds[bestIndex] : null
        };
    };

    let match = scan(Math.max(0, hint - 30), Math.min(lastSegment, hint + 180));
    if ((!match || match.distance > 250) && followedRoute.spatialIndex) {
        const nearbyMatch = findRouteSpatialMatch(
            position,
            followedRoute.spatialIndex,
            pts,
            followedRoute.breakBefore,
            followedRoute.segmentIds
        );
        if (nearbyMatch) {
            match = nearbyMatch;
        } else {
            return {
                index: hint,
                distance: OFFROUTE_M + 1,
                distanceLowerBound: true,
                segmentId: followedRoute.segmentIds ? followedRoute.segmentIds[hint] : null
            };
        }
    } else if (!match || match.distance > 250) {
        const fullMatch = scan(0, lastSegment);
        if (fullMatch) match = fullMatch;
    }
    if (!match) return null;
    match.fraction = pointSegFraction(position, pts[match.index], pts[match.index + 1]);
    if (!match.distanceLowerBound) followedRoute.progressIndex = match.index;
    return match;
}

function checkUpcomingRouteTurn(match) {
    if (!followedRoute || !match || match.distance > OFFROUTE_M) return;
    const cumulative = followedRoute.cumulativeMeters;
    const segmentLength = cumulative[match.index + 1] - cumulative[match.index];
    const progress = cumulative[match.index] + segmentLength * match.fraction;
    const segmentId = match.segmentId ?? (followedRoute.segmentIds
        ? followedRoute.segmentIds[match.index]
        : null);
    const maneuvers = followedRoute.maneuvers;
    while (followedRoute.nextManeuverWakeIndex < maneuvers.length) {
        const maneuver = maneuvers[followedRoute.nextManeuverWakeIndex];
        if (segmentId !== null && Number.isInteger(maneuver.segmentId)
            && maneuver.segmentId !== segmentId) {
            if (maneuver.segmentId < segmentId) {
                followedRoute.nextManeuverWakeIndex++;
                continue;
            }
            break;
        }
        const remaining = maneuver.distanceMeters - progress;
        if (remaining < -15) {
            followedRoute.nextManeuverWakeIndex++;
            continue;
        }
        if (remaining > 40) break;
        followedRoute.nextManeuverWakeIndex++;
        if (typeof screenWakeForNavigation === 'function') screenWakeForNavigation();
        break;
    }
    while (followedRoute.nextManeuverIndex < maneuvers.length) {
        const maneuver = maneuvers[followedRoute.nextManeuverIndex];
        if (segmentId !== null && Number.isInteger(maneuver.segmentId)
            && maneuver.segmentId !== segmentId) {
            if (maneuver.segmentId < segmentId) {
                followedRoute.nextManeuverIndex++;
                continue;
            }
            return;
        }
        const remaining = maneuver.distanceMeters - progress;
        if (remaining < -15) {
            followedRoute.nextManeuverIndex++;
            continue;
        }
        if (remaining > 50) return;
        followedRoute.nextManeuverIndex++;
        const distanceText = remaining <= 15
            ? 'ahora'
            : `en ${Math.max(10, Math.round(remaining / 10) * 10)} metros`;
        const message = maneuver.instruction
            ? `${distanceText === 'ahora' ? 'Ahora' : `En ${distanceText.slice(3)}`}, ${maneuver.instruction.replace(/[.!?]+$/, '')}.`
            : `Gira a la ${maneuver.direction} ${distanceText}.`;
        followedRoute.lastManeuverAnnouncedDistance = maneuver.distanceMeters;
        announceRouteVoice(message);
        toast(message, 4500);
        return;
    }
}

function checkOffRoute(lat, lon, match) {
    if (!followedRoute || !match) return;
    const min = match.distance;
    if (!offRouteState && min > OFFROUTE_M) {
        offRouteState = true;
        if (typeof screenWakeForNavigation === 'function') screenWakeForNavigation();
        const distance = match.distanceLowerBound ? 'más de 60 m' : `${Math.round(min)} m`;
        toast(`⚠️ Te has salido de la ruta (${distance})`, 5000);
        announceRouteVoice(`Atención. Estás fuera de la ruta, a ${distance}. Comprueba el mapa cuando sea seguro.`);
        playOffRouteSound();
        if (navigator.vibrate && localStorage.getItem('mtb_pro_route_vibration') !== '0') navigator.vibrate([200, 100, 200]);
    }
    // La entrada se confirma únicamente con una posición próxima al trazado
    // mientras hay una grabación activa; cargar/seguir una ruta no basta.
    if (isRecording && !isPaused && min < BACKONROUTE_M) {
        followedRoute.hasReachedRoute = true;
    }
    const canReroute = isRecording && !isPaused && followedRoute.hasReachedRoute === true;
    if (min > OFFROUTE_M && canReroute) {
        if (!followedRoute.offRouteSince) followedRoute.offRouteSince = Date.now();
        followedRoute.offRouteFixCount = (followedRoute.offRouteFixCount || 0) + 1;
        if (followedRoute.offRouteFixCount >= ROUTE_REROUTE_MIN_FIXES
            && Date.now() - followedRoute.offRouteSince >= ROUTE_REROUTE_DELAY_MS) {
            requestRouteRecalculation(lat, lon, match);
        }
    } else {
        followedRoute.offRouteFixCount = 0;
        followedRoute.offRouteSince = 0;
    }
    if (offRouteState && min < BACKONROUTE_M) {
        offRouteState = false;
        followedRoute.offRouteFixCount = 0;
        followedRoute.offRouteSince = 0;
        followedRoute.lastRecalculationAt = 0;
        if (followedRoute.recalculationController) {
            followedRoute.recalculationController.abort();
            followedRoute.recalculationController = null;
            followedRoute.rerouting = false;
        }
        toast('✅ De nuevo en la ruta');
        announceRouteVoice('Has vuelto a la ruta.');
        playBackOnRouteSound();
    }
}

function renderMapRouteProfile(r) {
    const panel = $('map-route-profile');
    const points = Array.isArray(r.points) ? r.points : [];
    routeProfileCoords = [];
    routeProfilePointCount = points.length;
    $('map-route-name').textContent = r.name || 'Ruta cargada';

    const breakBefore = points.map((point, index) =>
        index > 0 && Array.isArray(point) && point[5] === 1);
    const cumulativeMeters = buildRouteCumulativeDistances(points, breakBefore);
    const totalDistanceM = cumulativeMeters[cumulativeMeters.length - 1] || 0;
    const elevationTracker = MTBStatisticsEngine.createElevationTracker();
    const valid = [];
    points.forEach((point, index) => {
        if (index > 0 && Array.isArray(point) && point[5] === 1) elevationTracker.reset();
        const altitude = Array.isArray(point) && point[2] != null ? Number(point[2]) : null;
        const smoothedAltitude = elevationTracker.add(altitude);
        if (smoothedAltitude !== null) {
            valid.push({ i: index, z: smoothedAltitude, distanceM: cumulativeMeters[index] || 0 });
        }
    });
    if (valid.length < 2) {
        $('map-route-alt').textContent = '';
        $('map-route-area').setAttribute('d', '');
        $('map-route-line').setAttribute('d', '');
        $('map-route-cursor-line').style.display = 'none';
        $('map-route-cursor').style.display = 'none';
        panel.classList.remove('show');
        if (typeof mapPanelSyncRouteProfile === 'function') mapPanelSyncRouteProfile();
        return;
    }

    let min = Infinity, max = -Infinity;
    for (const point of valid) {
        if (point.z < min) min = point.z;
        if (point.z > max) max = point.z;
    }
    const range = Math.max(max - min, 1);
    routeProfileCoords = valid.map(p => ({
        i: p.i,
        distanceM: p.distanceM,
        x: totalDistanceM > 0
            ? p.distanceM / totalDistanceM * 320
            : routeProfilePointCount > 1 ? p.i / (routeProfilePointCount - 1) * 320 : 0,
        y: 53 - ((p.z - min) / range) * 42
    }));
    let profileLineCoords = routeProfileCoords;
    if (profileLineCoords.length > 1280) {
        const columns = new Array(321);
        routeProfileCoords.forEach(point => {
            const column = Math.max(0, Math.min(320, Math.floor(point.x)));
            const current = columns[column];
            if (!current) {
                columns[column] = { first: point, last: point, top: point, bottom: point };
                return;
            }
            current.last = point;
            if (point.y < current.top.y) current.top = point;
            if (point.y > current.bottom.y) current.bottom = point;
        });
        profileLineCoords = [];
        columns.forEach(column => {
            if (!column) return;
            [column.first, column.top, column.bottom, column.last]
                .sort((a, b) => a.i - b.i)
                .forEach(point => {
                    if (profileLineCoords[profileLineCoords.length - 1] !== point) {
                        profileLineCoords.push(point);
                    }
                });
        });
    }
    const line = profileLineCoords.map((p, i) =>
        `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    $('map-route-line').setAttribute('d', line);
    $('map-route-area').setAttribute('d', `${line} L320,60 L0,60 Z`);
    const gain = Number(r.elevationGain) || 0;
    $('map-route-alt').textContent = `${Math.round(min)}–${Math.round(max)} m · +${Math.round(gain)} m`;
    panel.classList.add('show');
    if (typeof mapPanelSyncRouteProfile === 'function') mapPanelSyncRouteProfile();
}

function updateMapRouteProfilePosition(match) {
    if (!followedRoute || !match || !routeProfileCoords.length || !routeProfilePointCount) return;
    const bestIndex = match.index;
    const cumulativeMeters = followedRoute.cumulativeMeters;
    const hasDistanceAxis = Array.isArray(cumulativeMeters) && cumulativeMeters.length >= routeProfilePointCount;
    const totalDistanceM = hasDistanceAxis ? cumulativeMeters[cumulativeMeters.length - 1] : 0;
    const segmentStartM = hasDistanceAxis ? cumulativeMeters[bestIndex] || 0 : 0;
    const segmentLengthM = hasDistanceAxis
        ? (cumulativeMeters[bestIndex + 1] || segmentStartM) - segmentStartM
        : 0;
    const progressDistanceM = segmentStartM
        + segmentLengthM * (Number.isFinite(match.fraction) ? match.fraction : 0);
    const x = totalDistanceM > 0
        ? progressDistanceM / totalDistanceM * 320
        : bestIndex / Math.max(routeProfilePointCount - 1, 1) * 320;
    if (!isRecording && followedRoute.gainCum) $('m-elevation').textContent = Math.round(followedRoute.gainCum[bestIndex] || 0);
    let low = 0, high = routeProfileCoords.length - 1;
    while (low + 1 < high) {
        const middle = Math.floor((low + high) / 2);
        if (routeProfileCoords[middle].i < bestIndex) low = middle;
        else high = middle;
    }
    const before = routeProfileCoords[low], after = routeProfileCoords[high];
    const span = after.i - before.i;
    const distanceSpanM = after.distanceM - before.distanceM;
    const t = distanceSpanM > 0 && totalDistanceM > 0
        ? Math.max(0, Math.min(1, (progressDistanceM - before.distanceM) / distanceSpanM))
        : span ? Math.max(0, Math.min(1, (bestIndex - before.i) / span)) : 0;
    const y = before.y + (after.y - before.y) * t;
    const line = $('map-route-cursor-line'), dot = $('map-route-cursor');
    line.setAttribute('x1', x.toFixed(1)); line.setAttribute('x2', x.toFixed(1));
    dot.setAttribute('cx', x.toFixed(1)); dot.setAttribute('cy', y.toFixed(1));
    line.style.display = 'block';
    dot.style.display = 'block';
}

function followRoute(r) {
    // Volver al mapa antes de preparar capas/perfil: cualquier detalle de la ruta
    // debe cargarse sin dejar al usuario atrapado en Rutas o Comunidad.
    goToPage(0);
    unlockOffRouteSound();
    clearLastRideMapPreview();
    if (followedRoute && followedRoute.directionsController) {
        followedRoute.directionsController.abort();
    }
    if (followedRoute && followedRoute.recalculationController) {
        followedRoute.recalculationController.abort();
    }
    if (typeof setRouteDirectionsAttribution === 'function') {
        setRouteDirectionsAttribution(false);
    }
    const points = r.points.map(p => Array.isArray(p) ? [p[0], p[1]] : null);
    const profilePoints = r.points.map(p => Array.isArray(p) ? [...p] : null);
    const breakBefore = r.points.map((p, index) => index > 0
        && (!Array.isArray(p) || p[5] === 1 || !Array.isArray(r.points[index - 1])));
    let segmentId = null;
    const segmentIds = points.map((point, index) => {
        if (!Array.isArray(point)) {
            segmentId = null;
            return null;
        }
        if (segmentId === null || breakBefore[index]) segmentId = index;
        return segmentId;
    });
    const cumulativeMeters = buildRouteCumulativeDistances(points, breakBefore);
    followedRoute = {
        id: r.id,
        name: r.name,
        kind: r.kind,
        pts: points,
        profilePoints,
        breakBefore,
        segmentIds,
        spatialIndex: buildRouteSpatialIndex(points, breakBefore),
        cumulativeMeters,
        maneuvers: buildRouteManeuvers(points, cumulativeMeters, breakBefore),
        nextManeuverIndex: 0,
        nextManeuverWakeIndex: 0,
        lastManeuverAnnouncedDistance: undefined,
        pois: Array.isArray(r.pois) ? r.pois : [],
        gainCum: gainCumulative(r.points),
        progressIndex: 0,
        offRouteFixCount: 0,
        offRouteSince: 0,
        lastRecalculationAt: 0,
        rerouting: false
    };
    requestRealRouteDirections(followedRoute);
    showRoutePoisOnMap([...(isRecording ? recordingPois : []), ...followedRoute.pois]);
    renderMapRouteProfile(r);
    const hasRecentPrecisePosition = lastLat !== null && lastLon !== null
        && Number.isFinite(lastAccuracy) && lastAccuracy <= MAX_ACC_M
        && Date.now() - lastPositionAt <= 15000;
    offRouteState = false;
    if (hasRecentPrecisePosition) {
        const match = findFollowedRouteMatch(lastLat, lastLon);
        updateMapRouteProfilePosition(match);
        checkOffRoute(lastLat, lastLon, match);
    }
    if (map) {
        savedRouteLayer.setLatLngs(buildSegments(r.points));
        const b = savedRouteLayer.getBounds();
        if (b.isValid()) map.fitBounds(b, { padding: [30, 30] });
        if (hasRecentPrecisePosition) {
            map.setView([lastLat, lastLon], Math.max(16, Math.min(map.getMaxZoom(), map.getZoom())));
        }
        if (r.points.length >= 2 && hasRecentPrecisePosition) {
            const routeHeading = routeHeadingFromFollowedRoute(followedRoute.progressIndex);
            if (routeHeading != null) {
                lastHeading = routeHeading;
                applyMapHeading(routeHeading);
            }
        }
        following = true;
        updateCenterBtn();
    }
    if (typeof mapPanelSyncActions === 'function') mapPanelSyncActions();
    if (typeof mapPanelSetExpanded === 'function') mapPanelSetExpanded(true);
    if (typeof mapSideControlsScheduleAutoCollapse === 'function') mapSideControlsScheduleAutoCollapse();
    refreshGpsMode();
    toast(`Ruta preparada: «${r.name}». Inicia la actividad cuando quieras.`, 4500);
}

function unfollowRoute() {
    const routeToUnfollow = followedRoute;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    if (typeof setRouteDirectionsAttribution === 'function') {
        setRouteDirectionsAttribution(false);
    }
    if (routeToUnfollow && routeToUnfollow.directionsController) {
        routeToUnfollow.directionsController.abort();
    }
    if (routeToUnfollow && routeToUnfollow.recalculationController) {
        routeToUnfollow.recalculationController.abort();
    }
    if (routeToUnfollow && typeof routePlannerClearPreviewForRoute === 'function') {
        routePlannerClearPreviewForRoute(routeToUnfollow.id);
    }
    if (routeToUnfollow && typeof communityClearVisibleRoute === 'function') {
        communityClearVisibleRoute(routeToUnfollow);
    }
    followedRoute = null;
    const recordingStillNeedsGps = isRecording && (!isPaused || autoPaused);
    const stoppingGps = !recordingStillNeedsGps && typeof stopBgWatcher === 'function'
        ? stopBgWatcher({ resumeForegroundGps: false })
        : null;
    showRoutePoisOnMap(isRecording ? recordingPois : []);
    routeProfileCoords = [];
    routeProfilePointCount = 0;
    offRouteState = false;
    if (savedRouteLayer) savedRouteLayer.setLatLngs([]);
    $('map-route-profile').classList.remove('show');
    if (typeof mapPanelSyncActions === 'function') mapPanelSyncActions();
    if (!isRecording) $('m-elevation').textContent = '0';
    if (stoppingGps && typeof stoppingGps.then === 'function') {
        stoppingGps.then(
            () => refreshGpsMode(),
            error => {
                console.warn('No se pudo detener el GPS al dejar de seguir la ruta:', error);
                refreshGpsMode();
            }
        );
    } else {
        refreshGpsMode();
    }
}
// ============================================================
