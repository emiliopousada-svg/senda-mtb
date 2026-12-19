'use strict';

// Planificador experimental: utiliza exclusivamente grafos regionales instalados.
const ROUTE_PLANNER_MAX_WAYPOINTS = 3;
const ROUTE_PLANNER_CIRCULAR_MAX_OVERLAP_RATIO = 0.05;
let routePlannerPickingDestination = false;
let routePlannerWaypoints = [];
let routePlannerPreviewLayer = null;
let routePlannerLastResult = null;
let routePlannerWaypointMarkers = [];

function routePlannerElement(id) {
    return typeof $ === 'function' ? $(id) : document.getElementById(id);
}

function routePlannerStatus(message) {
    const status = routePlannerElement('route-planner-status');
    if (status) status.textContent = message;
}

function routePlannerSetDestinationPicking(active) {
    const page = routePlannerElement('page-map');
    if (page && page.classList) {
        page.classList.toggle('route-planner-picking-destination', active);
    }

    const existingPrompt = routePlannerElement('route-planner-pick-prompt');
    if (active) {
        if (existingPrompt) {
            if (existingPrompt.children && existingPrompt.children[0]) {
                existingPrompt.children[0].textContent =
                    `Toca en el mapa para marcar el punto ${routePlannerWaypoints.length + 1} de ${ROUTE_PLANNER_MAX_WAYPOINTS}`;
            }
            return;
        }
        if (!page || typeof document.createElement !== 'function') return;
        const prompt = document.createElement('div');
        prompt.id = 'route-planner-pick-prompt';
        prompt.className = 'route-planner-pick-prompt';
        const message = document.createElement('span');
        message.textContent = `Toca en el mapa para marcar el punto ${routePlannerWaypoints.length + 1} de ${ROUTE_PLANNER_MAX_WAYPOINTS}`;
        const finish = document.createElement('button');
        finish.type = 'button';
        finish.textContent = 'Terminar';
        finish.setAttribute('aria-label', 'Terminar selección de puntos');
        finish.addEventListener('click', routePlannerFinishDestinationPicking);
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancelar';
        cancel.setAttribute('aria-label', 'Cancelar selección de puntos');
        cancel.addEventListener('click', routePlannerCancelDestinationPicking);
        prompt.append(message, finish, cancel);
        page.appendChild(prompt);
    } else if (existingPrompt && typeof existingPrompt.remove === 'function') {
        existingPrompt.remove();
    }
}

function routePlannerCancelDestinationPicking() {
    routePlannerPickingDestination = false;
    routePlannerSetDestinationPicking(false);
    routePlannerStatus('Selección cancelada. Se conservan los puntos marcados.');
    if (typeof goToPage === 'function') goToPage(3);
}

function routePlannerFinishDestinationPicking() {
    routePlannerPickingDestination = false;
    routePlannerSetDestinationPicking(false);
    routePlannerStatus(routePlannerWaypoints.length
        ? `Selección terminada. La llegada será el punto ${routePlannerWaypoints.length}.`
        : 'No has marcado ningún punto.');
    if (typeof goToPage === 'function') goToPage(3);
}

function routePlannerSetDestination(point) {
    const latitude = Number(point && point.lat);
    const longitude = Number(point && point.lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
        || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return false;
    if (routePlannerWaypoints.length >= ROUTE_PLANNER_MAX_WAYPOINTS) return false;

    routePlannerWaypoints.push([latitude, longitude]);
    const reachedMaximum = routePlannerWaypoints.length >= ROUTE_PLANNER_MAX_WAYPOINTS;
    routePlannerPickingDestination = !reachedMaximum;
    routePlannerSetDestinationPicking(routePlannerPickingDestination);
    routePlannerRenderWaypoints();
    const pointNumber = routePlannerWaypoints.length;
    routePlannerStatus(reachedMaximum
        ? `Punto ${pointNumber} marcado. Será la llegada de la ruta.`
        : `Punto ${pointNumber} marcado. Toca para añadir otro o termina la selección; la llegada será el último.`);
    if (typeof toast === 'function') toast(`Punto ${pointNumber} marcado en el mapa.`, 3500);
    if (reachedMaximum && typeof goToPage === 'function') goToPage(3);
    return true;
}

function routePlannerRenderWaypoints() {
    if (typeof map !== 'undefined' && map && typeof map.removeLayer === 'function') {
        routePlannerWaypointMarkers.forEach(marker => map.removeLayer(marker));
    }
    routePlannerWaypointMarkers = [];
    if (typeof map !== 'undefined' && map && typeof L !== 'undefined'
        && typeof L.circleMarker === 'function') {
        routePlannerWaypoints.forEach((point, index) => {
            const marker = L.circleMarker(point, {
                radius: 9,
                color: '#ffffff',
                weight: 3,
                fillColor: index === routePlannerWaypoints.length - 1 ? '#ff7a1a' : '#168cff',
                fillOpacity: 1
            }).addTo(map);
            if (marker && typeof marker.bindPopup === 'function') {
                marker.bindPopup(index === routePlannerWaypoints.length - 1
                    ? `Punto ${index + 1} · llegada`
                    : `Punto ${index + 1} · paso`);
            }
            routePlannerWaypointMarkers.push(marker);
        });
    }

    const label = routePlannerElement('route-planner-destination');
    if (label) {
        label.textContent = routePlannerWaypoints.length
            ? routePlannerWaypoints.map((point, index) => (
                `Punto ${index + 1}${index === routePlannerWaypoints.length - 1 ? ' (llegada)' : ''}: `
                + `${point[0].toFixed(5)}, ${point[1].toFixed(5)}`
            )).join(' → ')
            : 'Sin puntos marcados';
    }
    const pickButton = routePlannerElement('route-planner-pick-destination');
    if (pickButton) pickButton.disabled = routePlannerWaypoints.length >= ROUTE_PLANNER_MAX_WAYPOINTS;
    const removeButton = routePlannerElement('route-planner-remove-last');
    if (removeButton) removeButton.hidden = routePlannerWaypoints.length === 0;
}

function routePlannerRemoveLastWaypoint() {
    if (!routePlannerWaypoints.length) return false;
    routePlannerWaypoints.pop();
    routePlannerRenderWaypoints();
    routePlannerStatus(routePlannerWaypoints.length
        ? `Punto eliminado. La llegada será ahora el punto ${routePlannerWaypoints.length}.`
        : 'Punto eliminado. Marca al menos un punto para calcular.');
    return true;
}

function routePlannerHandleMapClick(event) {
    if (!routePlannerPickingDestination || !event || !event.latlng) return;
    routePlannerSetDestination(event.latlng);
}

function routePlannerChooseDestination() {
    if (routePlannerWaypoints.length >= ROUTE_PLANNER_MAX_WAYPOINTS) {
        routePlannerStatus('Ya has marcado el máximo de tres puntos. El último será la llegada.');
        return;
    }
    routePlannerPickingDestination = true;
    routePlannerSetDestinationPicking(true);
    routePlannerStatus(`Toca en el mapa para marcar el punto ${routePlannerWaypoints.length + 1} de ${ROUTE_PLANNER_MAX_WAYPOINTS}.`);
    if (typeof following !== 'undefined') following = false;
    if (typeof updateCenterBtn === 'function') updateCenterBtn();
    if (typeof goToPage === 'function') goToPage(0);
    if (typeof map !== 'undefined' && map && typeof map.invalidateSize === 'function') {
        setTimeout(() => map.invalidateSize({ pan: false }), 180);
    }
}

function routePlannerBuildCosting(activity) {
    if (activity === 'hiking') {
        return { costing: 'pedestrian', costing_options: { pedestrian: { walking_speed: 5 } } };
    }
    return {
        costing: 'bicycle',
        costing_options: {
            bicycle: {
                bicycle_type: 'mountain',
                use_roads: 0.05
            }
        }
    };
}

function routePlannerOffsetPoint(origin, distanceMeters, bearingDegrees) {
    const bearing = bearingDegrees * Math.PI / 180;
    const angularDistance = distanceMeters / 6371000;
    const latitude = origin[0] * Math.PI / 180;
    const longitude = origin[1] * Math.PI / 180;
    const nextLatitude = Math.asin(
        Math.sin(latitude) * Math.cos(angularDistance)
        + Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing)
    );
    const nextLongitude = longitude + Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude),
        Math.cos(angularDistance) - Math.sin(latitude) * Math.sin(nextLatitude)
    );
    return [nextLatitude * 180 / Math.PI, nextLongitude * 180 / Math.PI];
}

async function routePlannerCalculateLeg(router, origin, destination, costing, signal) {
    const result = await router.route({
        origin: { lat: origin[0], lon: origin[1] },
        destination: { lat: destination[0], lon: destination[1] },
        ...costing
    }, { signal });
    const leg = result && result.native && result.native.trip
        && result.native.trip.legs && result.native.trip.legs[0];
    if (!leg || typeof leg.shape !== 'string' || !Number.isFinite(Number(leg.summary && leg.summary.length))) {
        throw new Error('El motor offline no encontró un camino entre esos puntos.');
    }
    const points = decodeRoutePolyline6(leg.shape);
    if (!Array.isArray(points) || points.length < 2) throw new Error('El trazado calculado no es válido.');
    return { points, distanceMeters: Number(leg.summary.length) * 1000 };
}

async function routePlannerCalculatePointToPoint(origin, waypoints, costing, signal) {
    if (!Array.isArray(waypoints) || waypoints.length < 1
        || waypoints.length > ROUTE_PLANNER_MAX_WAYPOINTS
        || waypoints.some(point => !Array.isArray(point) || point.length !== 2
            || !Number.isFinite(point[0]) || !Number.isFinite(point[1])
            || Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180)) {
        throw new Error('Marca entre uno y tres puntos en el mapa para calcular la ruta.');
    }
    const stops = [origin, ...waypoints];
    const graph = await routePlannerFindInstalledGraph(stops);
    const router = await getOfflineRouteEngine(graph.manifestUrl);
    const points = [];
    let distanceMeters = 0;
    for (let index = 1; index < stops.length; index++) {
        const leg = await routePlannerCalculateLeg(router, stops[index - 1], stops[index], costing, signal);
        if (leg.distanceMeters <= 0) throw new Error('El motor offline devolvió una distancia no válida.');
        points.push(...(index === 1 ? leg.points : leg.points.slice(1)));
        distanceMeters += leg.distanceMeters;
    }
    if (points.length < 2) throw new Error('El motor offline devolvió una ruta incompleta.');
    return { points, distanceMeters };
}

async function routePlannerFindInstalledGraph(points) {
    for (let index = 1; index < points.length; index++) {
        const graph = await getOfflineRoutingGraphForRoute(points[index - 1], points[index]);
        if (!graph) throw new Error('No hay un grafo offline instalado que cubra todo el recorrido. Descarga primero el grafo de la región.');
        if (index === 1) var selectedGraph = graph;
        else if (graph.release !== selectedGraph.release) {
            throw new Error('El recorrido cruza regiones con grafos distintos; todavía no está disponible.');
        }
    }
    return selectedGraph;
}

async function routePlannerCalculateCircular(router, origin, targetMeters, costing, signal) {
    let best = null;
    let optimizationIncomplete = false;
    const waypointOrders = [
        [0, 120, 240],
        [0, 240, 120],
        [120, 0, 240],
        [120, 240, 0],
        [240, 0, 120],
        [240, 120, 0]
    ];
    for (const order of waypointOrders) {
        let radius = targetMeters / 5.2;
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                const waypoints = order.map(angle => routePlannerOffsetPoint(origin, radius, angle));
                const stops = [origin, ...waypoints, origin];
                await routePlannerFindInstalledGraph(stops);
                const legs = [];
                let distanceMeters = 0;
                for (let index = 1; index < stops.length; index++) {
                    const leg = await routePlannerCalculateLeg(router, stops[index - 1], stops[index], costing, signal);
                    legs.push(...(index === 1 ? leg.points : leg.points.slice(1)));
                    distanceMeters += leg.distanceMeters;
                }
                if (legs.length < 2) throw new Error('El motor offline devolvió un circuito incompleto.');
                legs[0] = [...origin];
                legs[legs.length - 1] = [...origin];
                const candidate = {
                    points: legs,
                    distanceMeters,
                    overlapRatio: routePlannerCircularOverlapRatio(legs)
                };
                const candidateInRange = distanceMeters >= targetMeters * 0.8
                    && distanceMeters <= targetMeters * 1.2;
                const bestInRange = best && best.distanceMeters >= targetMeters * 0.8
                    && best.distanceMeters <= targetMeters * 1.2;
                const candidateHasAcceptableOverlap =
                    candidate.overlapRatio <= ROUTE_PLANNER_CIRCULAR_MAX_OVERLAP_RATIO;
                const bestHasAcceptableOverlap = best
                    && best.overlapRatio <= ROUTE_PLANNER_CIRCULAR_MAX_OVERLAP_RATIO;
                const closerToTarget = best
                    && Math.abs(targetMeters - distanceMeters)
                        < Math.abs(targetMeters - best.distanceMeters);
                if (!best
                    || (candidateHasAcceptableOverlap && !bestHasAcceptableOverlap)
                    || (candidateHasAcceptableOverlap === bestHasAcceptableOverlap
                        && ((candidateInRange && !bestInRange)
                            || (candidateInRange === bestInRange
                                && (candidate.overlapRatio < best.overlapRatio
                                    || (candidate.overlapRatio === best.overlapRatio && closerToTarget)))))) {
                    best = candidate;
                }
                if (candidateInRange) break;
                radius *= targetMeters / Math.max(distanceMeters, 1);
            }
        } catch (error) {
            if (!best || (signal && signal.aborted)) throw error;
            optimizationIncomplete = true;
            console.warn('No se pudo evaluar otra variante de ruta circular; se conserva la mejor disponible:', error);
        }
        if (best && best.overlapRatio === 0
            && best.distanceMeters >= targetMeters * 0.8
            && best.distanceMeters <= targetMeters * 1.2) break;
    }
    if (best && best.overlapRatio > ROUTE_PLANNER_CIRCULAR_MAX_OVERLAP_RATIO) {
        throw new Error('No se encontró un circuito circular sin repetir tramos de forma significativa. Prueba otra distancia o descarga un grafo de otra zona.');
    }
    if (best && optimizationIncomplete) best.optimizationIncomplete = true;
    return best;
}

function routePlannerCircularOverlapRatio(points) {
    const earthRadiusMeters = 6371000;
    const sampleSpacingMeters = 20;
    const gridSizeMeters = 20;
    const radians = Math.PI / 180;
    const segments = [];
    let totalDistance = 0;
    for (let index = 1; index < points.length; index++) {
        const from = points[index - 1];
        const to = points[index];
        const latitude1 = from[0] * radians;
        const latitude2 = to[0] * radians;
        const deltaLatitude = latitude2 - latitude1;
        const deltaLongitude = (to[1] - from[1]) * radians;
        const haversine = Math.sin(deltaLatitude / 2) ** 2
            + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(deltaLongitude / 2) ** 2;
        const distanceMeters = earthRadiusMeters * 2 * Math.atan2(
            Math.sqrt(Math.min(1, haversine)),
            Math.sqrt(Math.max(0, 1 - haversine))
        );
        if (!Number.isFinite(distanceMeters)) return 1;
        segments.push({ from, to, distanceMeters });
        totalDistance += distanceMeters;
    }
    if (totalDistance <= sampleSpacingMeters) return 0;

    const visitedCells = new Set();
    let totalSamples = 0;
    let repeatedSamples = 0;
    let travelledMeters = 0;
    let nextSampleMeters = sampleSpacingMeters / 2;
    const referenceLatitude = points[0][0] * radians;
    for (const segment of segments) {
        if (segment.distanceMeters === 0) continue;
        while (nextSampleMeters < totalDistance - sampleSpacingMeters / 2
            && nextSampleMeters <= travelledMeters + segment.distanceMeters) {
            const fraction = (nextSampleMeters - travelledMeters) / segment.distanceMeters;
            const latitude = segment.from[0] + (segment.to[0] - segment.from[0]) * fraction;
            const longitude = segment.from[1] + (segment.to[1] - segment.from[1]) * fraction;
            const northing = latitude * radians * earthRadiusMeters;
            const easting = longitude * radians * earthRadiusMeters * Math.cos(referenceLatitude);
            const cell = `${Math.floor(easting / gridSizeMeters)}:${Math.floor(northing / gridSizeMeters)}`;
            totalSamples++;
            if (visitedCells.has(cell)) repeatedSamples++;
            else visitedCells.add(cell);
            nextSampleMeters += sampleSpacingMeters;
        }
        travelledMeters += segment.distanceMeters;
    }
    return totalSamples ? repeatedSamples / totalSamples : 0;
}


function routePlannerDifficulty(distanceMeters, ascentMeters) {
    if (!Number.isFinite(distanceMeters) || distanceMeters <= 0
        || !Number.isFinite(ascentMeters) || ascentMeters < 0) return null;
    const distanceKm = distanceMeters / 1000;
    const effortKm = distanceKm + ascentMeters / 100;
    const ascentPerKm = ascentMeters / Math.max(distanceKm, 0.1);
    let label = 'Fácil';
    if (effortKm > 36 || ascentPerKm >= 60) label = 'Muy alta';
    else if (effortKm > 24 || ascentPerKm >= 40) label = 'Alta';
    else if (effortKm > 12 || ascentPerKm >= 20) label = 'Moderada';
    return { label, effortKm, ascentPerKm };
}

function routePlannerClearElevationProfile() {
    const profile = routePlannerElement('route-planner-elevation');
    const area = routePlannerElement('route-planner-elevation-area');
    const line = routePlannerElement('route-planner-elevation-line');
    const summary = routePlannerElement('route-planner-elevation-summary');
    if (profile) profile.hidden = true;
    if (area) area.setAttribute('d', '');
    if (line) line.setAttribute('d', '');
    if (summary) summary.textContent = '';
}

function routePlannerRenderElevationProfile(routeId, samples, elevation) {
    if (!routePlannerLastResult || routePlannerLastResult.id !== routeId) return false;
    const profile = routePlannerElement('route-planner-elevation');
    const area = routePlannerElement('route-planner-elevation-area');
    const line = routePlannerElement('route-planner-elevation-line');
    const summary = routePlannerElement('route-planner-elevation-summary');
    if (!profile || !area || !line || !summary) {
        throw new Error('No se pudo mostrar el perfil de elevación.');
    }

    const points = samples.map((sample, index) => ({
        index,
        altitude: Number(sample.elevationM)
    }));
    if (points.length < 2 || points.some(point => !Number.isFinite(point.altitude))) {
        throw new Error('El servicio DEM no devolvió un perfil de elevación válido.');
    }

    let min = Infinity;
    let max = -Infinity;
    points.forEach(point => {
        min = Math.min(min, point.altitude);
        max = Math.max(max, point.altitude);
    });
    const range = Math.max(max - min, 1);
    const coordinates = points.map(point => ({
        ...point,
        x: point.index / (points.length - 1) * 320,
        y: 53 - ((point.altitude - min) / range) * 42
    }));
    let lineCoordinates = coordinates;
    if (coordinates.length > 1280) {
        const columns = new Array(321);
        coordinates.forEach(point => {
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
        lineCoordinates = [];
        columns.forEach(column => {
            if (!column) return;
            [column.first, column.top, column.bottom, column.last]
                .sort((a, b) => a.index - b.index)
                .forEach(point => {
                    if (lineCoordinates[lineCoordinates.length - 1] !== point) {
                        lineCoordinates.push(point);
                    }
                });
        });
    }

    const path = lineCoordinates.map((point, index) =>
        `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
    line.setAttribute('d', path);
    area.setAttribute('d', `${path} L320,60 L0,60 Z`);
    summary.textContent = `${Math.round(min)}–${Math.round(max)} m · +${elevation.ascentM} / −${elevation.descentM} m`;
    profile.hidden = false;
    return true;
}

function routePlannerAddElevationToRoutePoints(points, samples) {
    if (typeof MTBGeoDistance === 'undefined'
        || typeof MTBGeoDistance.distanceMeters !== 'function') {
        throw new Error('No está disponible el cálculo de distancia para el perfil de elevación.');
    }

    const routeDistances = [0];
    for (let index = 1; index < points.length; index++) {
        const distance = MTBGeoDistance.distanceMeters(points[index - 1], points[index]);
        if (!Number.isFinite(distance)) {
            throw new Error('No se pudo asociar la elevación al trazado calculado.');
        }
        routeDistances.push(routeDistances[index - 1] + distance);
    }

    const sampleDistances = [0];
    for (let index = 1; index < samples.length; index++) {
        const previous = samples[index - 1];
        const current = samples[index];
        const distance = MTBGeoDistance.distanceMeters(
            [previous.lat, previous.lon],
            [current.lat, current.lon]
        );
        if (!Number.isFinite(distance)) {
            throw new Error('El servicio DEM devolvió coordenadas no válidas.');
        }
        sampleDistances.push(sampleDistances[index - 1] + distance);
    }

    let sampleIndex = 0;
    return points.map((point, index) => {
        const distance = routeDistances[index];
        while (sampleIndex + 1 < samples.length
            && sampleDistances[sampleIndex + 1] < distance) {
            sampleIndex++;
        }
        const before = samples[sampleIndex];
        const after = samples[Math.min(sampleIndex + 1, samples.length - 1)];
        const span = sampleDistances[sampleIndex + 1] - sampleDistances[sampleIndex];
        const fraction = span > 0
            ? Math.max(0, Math.min(1, (distance - sampleDistances[sampleIndex]) / span))
            : 0;
        const altitude = Number(before.elevationM)
            + (Number(after.elevationM) - Number(before.elevationM)) * fraction;
        const elevatedPoint = [...point];
        elevatedPoint[2] = altitude;
        return elevatedPoint;
    });
}

async function routePlannerCalculateElevation(points) {
    if (!navigator.onLine || typeof cloudApi !== 'function'
        || typeof MTBElevationCorrection === 'undefined') return null;
    const samples = MTBElevationCorrection.resampleRoute(points, 50);
    if (!Array.isArray(samples) || samples.length < 2) return null;
    const elevated = [];
    for (let offset = 0; offset < samples.length; offset += 1500) {
        const chunk = samples.slice(offset, offset + 1500);
        const response = await cloudApi('/api/mtb/elevation/height', 'POST', {
            shape: chunk.map(sample => ({ lat: sample.lat, lon: sample.lon }))
        }, { timeoutMs: 12000 });
        if (!response || !Array.isArray(response.height)
            || response.height.length !== chunk.length
            || response.height.some(value => typeof value !== 'number' || !Number.isFinite(value)
                || value < -500 || value > 9000)) {
            throw new Error('El servicio no ha podido obtener el desnivel de todo el recorrido.');
        }
        chunk.forEach((sample, index) => elevated.push({
            ...sample,
            elevationM: response.height[index]
        }));
    }
    return {
        ...MTBElevationCorrection.calculateGain(elevated),
        samples: elevated
    };
}

async function routePlannerUpdateDifficulty(routeId, points, distanceMeters) {
    const output = routePlannerElement('route-planner-difficulty');
    if (!output) return;
    if (!navigator.onLine) {
        output.textContent = 'Perfil de elevación y dificultad física no disponibles sin conexión.';
        return;
    }
    output.textContent = 'Calculando desnivel y dificultad física…';
    try {
        const elevation = await routePlannerCalculateElevation(points);
        if (!elevation) throw new Error('No hay datos de elevación suficientes.');
        if (!routePlannerLastResult || routePlannerLastResult.id !== routeId) return;
        const difficulty = routePlannerDifficulty(distanceMeters, elevation.ascentM);
        if (!difficulty) throw new Error('No se pudo estimar la dificultad.');
        const profiledPoints = routePlannerAddElevationToRoutePoints(
            routePlannerLastResult.points,
            elevation.samples
        );
        routePlannerRenderElevationProfile(routeId, elevation.samples, elevation);
        routePlannerLastResult.points = profiledPoints;
        routePlannerLastResult.elevationGain = elevation.ascentM;
        routePlannerLastResult.elevationLoss = elevation.descentM;
        routePlannerLastResult.difficulty = difficulty.label;
        output.textContent = `Desnivel +${elevation.ascentM} m · Dificultad física: ${difficulty.label} · Índice ${difficulty.effortKm.toFixed(1)} km-equivalentes. No evalúa la dificultad técnica del terreno.`;
    } catch (error) {
        if (!routePlannerLastResult || routePlannerLastResult.id !== routeId) return;
        output.textContent = 'Perfil y dificultad no disponibles: no se obtuvieron datos fiables del DEM.';
        console.warn('No se pudo calcular la dificultad física de la ruta:', error);
    }
}

function routePlannerShowResult(result, activity, circular) {
    if (!map || typeof L === 'undefined') throw new Error('El mapa todavía no está disponible.');
    routePlannerClearElevationProfile();
    if (routePlannerPreviewLayer) map.removeLayer(routePlannerPreviewLayer);
    routePlannerPreviewLayer = L.polyline(result.points, {
        color: activity === 'hiking' ? '#38bdf8' : '#ff9800',
        weight: 5,
        opacity: 0.95,
        lineCap: 'round'
    }).addTo(map);
    map.fitBounds(routePlannerPreviewLayer.getBounds(), { padding: [35, 35] });
    routePlannerLastResult = {
        id: `planned-${Date.now()}`,
        name: circular ? 'Ruta circular generada' : 'Ruta planificada',
        points: result.points.map(point => [point[0], point[1]]),
        pois: [],
        activityType: activity,
        distanceMeters: result.distanceMeters
    };
    const summary = routePlannerElement('route-planner-result');
    if (summary) {
        summary.hidden = false;
        const distanceLabel = `${(result.distanceMeters / 1000).toFixed(1)} km aprox.`;
        summary.textContent = `${distanceLabel} · ${activity === 'hiking' ? 'Senderismo' : 'MTB'} · ${circular ? 'Circular' : 'Punto a punto'} · Grafo offline`;
    }
    const difficulty = routePlannerElement('route-planner-difficulty');
    if (difficulty) difficulty.textContent = navigator.onLine
        ? 'Desnivel y dificultad física: calculando…'
        : 'Desnivel y dificultad física no disponibles sin conexión.';
    const followButton = routePlannerElement('route-planner-follow');
    if (followButton) followButton.hidden = false;
    return routePlannerLastResult.id;
}

function routePlannerClearPreviewForRoute(routeId) {
    if (!routePlannerLastResult || routePlannerLastResult.id !== routeId || !routePlannerPreviewLayer) return;
    if (map) map.removeLayer(routePlannerPreviewLayer);
    routePlannerPreviewLayer = null;
}

async function routePlannerCalculate() {
    const button = routePlannerElement('route-planner-calculate');
    if (button) button.disabled = true;
    const resultLabel = routePlannerElement('route-planner-result');
    const followButton = routePlannerElement('route-planner-follow');
    if (resultLabel) resultLabel.hidden = true;
    if (followButton) followButton.hidden = true;
    routePlannerClearElevationProfile();
    routePlannerLastResult = null;
    const controller = new AbortController();
    try {
        if (!Number.isFinite(lastLat) || !Number.isFinite(lastLon)) {
            throw new Error('Necesitas una posición GPS válida para iniciar el recorrido.');
        }
        const origin = [lastLat, lastLon];
        const activity = routePlannerElement('route-planner-activity')?.value || 'mtb';
        const circular = routePlannerElement('route-planner-kind')?.value === 'circular';
        const costing = routePlannerBuildCosting(activity);
        const targetKm = circular ? Number(routePlannerElement('route-planner-distance')?.value) : null;
        if (circular && (!Number.isFinite(targetKm) || targetKm < 2 || targetKm > 100)) {
            throw new Error('Indica una distancia objetivo entre 2 y 100 km.');
        }
        if (circular) {
            routePlannerStatus('Buscando un grafo offline para la zona…');
        } else {
            if (!routePlannerWaypoints.length) throw new Error('Marca al menos un punto de llegada en el mapa.');
            routePlannerStatus('Calculando una ruta por los puntos marcados…');
        }
        let result;
        if (circular) {
            const targetMeters = targetKm * 1000;
            const graph = await routePlannerFindInstalledGraph([
                origin,
                ...[0, 120, 240].map(angle => routePlannerOffsetPoint(origin, targetMeters / 5.2, angle)),
                origin
            ]);
            const router = await getOfflineRouteEngine(graph.manifestUrl);
            routePlannerStatus('Calculando recorrido offline…');
            result = await routePlannerCalculateCircular(router, origin, targetMeters, costing, controller.signal);
        } else {
            result = await routePlannerCalculatePointToPoint(
                origin,
                routePlannerWaypoints,
                costing,
                controller.signal
            );
        }
        const routeId = routePlannerShowResult(result, activity, circular);
        const overlapMessage = circular && result.overlapRatio > 0
            ? ` Solapamiento estimado: ${(result.overlapRatio * 100).toFixed(0)}%.`
            : '';
        routePlannerStatus(circular
            ? `Ruta circular cerrada en la ubicación GPS; se eligió la variante con menos solapamiento.${overlapMessage}${result.optimizationIncomplete ? ' No se pudieron evaluar todas las variantes.' : ''} Revisa el trazado antes de iniciar.`
            : `Ruta calculada en el dispositivo. La llegada es el punto ${routePlannerWaypoints.length}; distancia aproximada según el grafo. Revisa el trazado antes de iniciar.`);
        void routePlannerUpdateDifficulty(routeId, result.points, result.distanceMeters);
    } catch (error) {
        console.error('Error al planificar la ruta:', error);
        routePlannerStatus(error.message || 'No se pudo calcular la ruta.');
    } finally {
        if (button) button.disabled = false;
    }
}

function routePlannerFollow() {
    if (!routePlannerLastResult || typeof followRoute !== 'function') return;
    followRoute(routePlannerLastResult);
    if (typeof goToPage === 'function') goToPage(0);
}

if (typeof document !== 'undefined') {
    routePlannerElement('route-planner-pick-destination')?.addEventListener('click', routePlannerChooseDestination);
    routePlannerElement('route-planner-remove-last')?.addEventListener('click', routePlannerRemoveLastWaypoint);
    routePlannerElement('route-planner-calculate')?.addEventListener('click', () => { void routePlannerCalculate(); });
    routePlannerElement('route-planner-follow')?.addEventListener('click', routePlannerFollow);
    routePlannerElement('route-planner-kind')?.addEventListener('change', event => {
        const circular = event.target.value === 'circular';
        const pointFields = routePlannerElement('route-planner-point-fields');
        const pointHelp = routePlannerElement('route-planner-point-help');
        const circularHelp = routePlannerElement('route-planner-circular-help');
        const distanceField = routePlannerElement('route-planner-distance-field');
        if (pointFields) pointFields.hidden = circular;
        if (pointHelp) pointHelp.hidden = circular;
        if (circularHelp) circularHelp.hidden = !circular;
        if (distanceField) distanceField.hidden = !circular;
    });
}
