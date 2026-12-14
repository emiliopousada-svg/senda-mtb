'use strict';

// Planificador experimental: utiliza exclusivamente grafos regionales instalados.
let routePlannerPickingDestination = false;
let routePlannerDestination = null;
let routePlannerPreviewLayer = null;
let routePlannerLastResult = null;
let routePlannerDestinationMarker = null;
let routePlannerCalculationController = null;
let routePlannerCalculationRouter = null;

function routePlannerElement(id) {
    return typeof $ === 'function' ? $(id) : document.getElementById(id);
}

function routePlannerStatus(message) {
    const status = routePlannerElement('route-planner-status');
    if (status) status.textContent = message;
}

function routePlannerAbortError() {
    const error = new Error('Cálculo cancelado.');
    error.name = 'AbortError';
    return error;
}

function routePlannerThrowIfAborted(signal) {
    if (signal && signal.aborted) throw routePlannerAbortError();
}

function routePlannerAwaitWithAbort(promise, signal) {
    if (!signal) return Promise.resolve(promise);
    routePlannerThrowIfAborted(signal);
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (callback, value) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            callback(value);
        };
        const onAbort = () => finish(reject, routePlannerAbortError());
        signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(promise).then(
            value => finish(resolve, value),
            error => finish(reject, error)
        );
        if (signal.aborted) onAbort();
    });
}

function routePlannerCancelCalculation() {
    const controller = routePlannerCalculationController;
    if (!controller || controller.signal.aborted) return;
    routePlannerStatus('Cancelando cálculo de la ruta…');
    const button = routePlannerElement('route-planner-calculate');
    if (button) {
        button.textContent = 'Cancelando…';
        button.disabled = true;
    }
    controller.abort();
}

async function routePlannerCreateRouter(manifestUrl, signal) {
    const router = await createOfflineRouteEngine(manifestUrl, signal);
    routePlannerCalculationRouter = router;
    routePlannerThrowIfAborted(signal);
    return router;
}

function routePlannerSetDestinationPicking(active) {
    const page = routePlannerElement('page-map');
    if (page && page.classList) {
        page.classList.toggle('route-planner-picking-destination', active);
    }

    const existingPrompt = routePlannerElement('route-planner-pick-prompt');
    if (active) {
        if (existingPrompt || !page || typeof document.createElement !== 'function') return;
        const prompt = document.createElement('div');
        prompt.id = 'route-planner-pick-prompt';
        prompt.className = 'route-planner-pick-prompt';
        const message = document.createElement('span');
        message.textContent = 'Toca en el mapa para elegir la dirección del recorrido';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancelar';
        cancel.setAttribute('aria-label', 'Cancelar selección del destino');
        cancel.addEventListener('click', routePlannerCancelDestinationPicking);
        prompt.append(message, cancel);
        page.appendChild(prompt);
    } else if (existingPrompt && typeof existingPrompt.remove === 'function') {
        existingPrompt.remove();
    }
}

function routePlannerCancelDestinationPicking() {
    routePlannerPickingDestination = false;
    routePlannerSetDestinationPicking(false);
    routePlannerStatus('Selección de destino cancelada.');
    if (typeof goToPage === 'function') goToPage(3);
}

function routePlannerSetDestination(point) {
    const latitude = Number(point && point.lat);
    const longitude = Number(point && point.lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
        || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return false;

    routePlannerDestination = [latitude, longitude];
    routePlannerPickingDestination = false;
    routePlannerSetDestinationPicking(false);

    if (typeof map !== 'undefined' && map && typeof L !== 'undefined'
        && typeof L.circleMarker === 'function') {
        if (routePlannerDestinationMarker && typeof map.removeLayer === 'function') {
            map.removeLayer(routePlannerDestinationMarker);
        }
        routePlannerDestinationMarker = L.circleMarker(routePlannerDestination, {
            radius: 9,
            color: '#ffffff',
            weight: 3,
            fillColor: '#ff7a1a',
            fillOpacity: 1
        }).addTo(map);
        if (routePlannerDestinationMarker && typeof routePlannerDestinationMarker.bindPopup === 'function') {
            routePlannerDestinationMarker.bindPopup('Dirección de referencia');
        }
    }

    const label = routePlannerElement('route-planner-destination');
    if (label) label.textContent = `${routePlannerDestination[0].toFixed(5)}, ${routePlannerDestination[1].toFixed(5)}`;
    routePlannerStatus('Dirección seleccionada. Ya puedes calcular la ruta.');
    if (typeof toast === 'function') toast('Dirección marcada en el mapa.', 3500);
    if (typeof goToPage === 'function') goToPage(3);
    return true;
}

function routePlannerHandleMapClick(event) {
    if (!routePlannerPickingDestination || !event || !event.latlng) return;
    routePlannerSetDestination(event.latlng);
}

function routePlannerChooseDestination() {
    routePlannerPickingDestination = true;
    routePlannerSetDestinationPicking(true);
    routePlannerStatus('Toca el punto de destino en el mapa.');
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

function routePlannerBearing(origin, destination) {
    const latitude1 = origin[0] * Math.PI / 180;
    const latitude2 = destination[0] * Math.PI / 180;
    const deltaLongitude = (destination[1] - origin[1]) * Math.PI / 180;
    const y = Math.sin(deltaLongitude) * Math.cos(latitude2);
    const x = Math.cos(latitude1) * Math.sin(latitude2)
        - Math.sin(latitude1) * Math.cos(latitude2) * Math.cos(deltaLongitude);
    if (Math.abs(x) < 1e-12 && Math.abs(y) < 1e-12) {
        throw new Error('Elige una dirección distinta de la ubicación de salida.');
    }
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

async function routePlannerCalculateLeg(router, origin, destination, costing, signal) {
    routePlannerThrowIfAborted(signal);
    const result = await router.route({
        origin: { lat: origin[0], lon: origin[1] },
        destination: { lat: destination[0], lon: destination[1] },
        ...costing
    }, { signal });
    routePlannerThrowIfAborted(signal);
    const leg = result && result.native && result.native.trip
        && result.native.trip.legs && result.native.trip.legs[0];
    if (!leg || typeof leg.shape !== 'string' || !Number.isFinite(Number(leg.summary && leg.summary.length))) {
        throw new Error('El motor offline no encontró un camino entre esos puntos.');
    }
    const points = decodeRoutePolyline6(leg.shape);
    if (!Array.isArray(points) || points.length < 2) throw new Error('El trazado calculado no es válido.');
    return { points, distanceMeters: Number(leg.summary.length) * 1000 };
}

async function routePlannerCalculatePointToPoint(
    origin,
    directionPoint,
    targetMeters,
    costing,
    signal,
    routerFactory = getOfflineRouteEngine
) {
    const bearing = routePlannerBearing(origin, directionPoint);
    let directDistanceMeters = targetMeters / 1.5;
    let selectedGraph = null;
    let router = null;
    let best = null;

    for (let attempt = 0; attempt < 3; attempt++) {
        routePlannerThrowIfAborted(signal);
        const endpoint = routePlannerOffsetPoint(origin, directDistanceMeters, bearing);
        const graph = await routePlannerFindInstalledGraph([origin, endpoint], signal);
        if (selectedGraph && graph.release !== selectedGraph.release) {
            throw new Error('La distancia objetivo cruza regiones con grafos distintos; todavía no está disponible.');
        }
        if (!selectedGraph) {
            selectedGraph = graph;
            router = await routerFactory(graph.manifestUrl, signal);
        }

        const result = await routePlannerCalculateLeg(router, origin, endpoint, costing, signal);
        if (result.distanceMeters <= 0) throw new Error('El motor offline devolvió una distancia no válida.');
        if (!best || Math.abs(targetMeters - result.distanceMeters) < Math.abs(targetMeters - best.distanceMeters)) {
            best = result;
        }
        if (result.distanceMeters >= targetMeters * 0.8 && result.distanceMeters <= targetMeters * 1.2) {
            return result;
        }
        directDistanceMeters *= targetMeters / result.distanceMeters;
    }
    return best;
}

async function routePlannerFindInstalledGraph(points, signal) {
    let selectedGraph = null;
    for (let index = 1; index < points.length; index++) {
        routePlannerThrowIfAborted(signal);
        const graph = await routePlannerAwaitWithAbort(
            getOfflineRoutingGraphForRoute(points[index - 1], points[index]),
            signal
        );
        routePlannerThrowIfAborted(signal);
        if (!graph) throw new Error('No hay un grafo offline instalado que cubra todo el recorrido. Descarga primero el grafo de la región.');
        if (index === 1) selectedGraph = graph;
        else if (graph.release !== selectedGraph.release) {
            throw new Error('El recorrido cruza regiones con grafos distintos; todavía no está disponible.');
        }
    }
    return selectedGraph;
}

async function routePlannerCalculateCircular(router, origin, targetMeters, costing, signal) {
    let best = null;
    let optimizationIncomplete = false;
    const waypointOrders = [[0, 120, 240], [0, 240, 120]];
    for (const order of waypointOrders) {
        let radius = targetMeters / 5.2;
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                routePlannerThrowIfAborted(signal);
                const waypoints = order.map(angle => routePlannerOffsetPoint(origin, radius, angle));
                const stops = [origin, ...waypoints, origin];
                await routePlannerFindInstalledGraph(stops, signal);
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
                if (!best || (candidateInRange && !bestInRange)
                    || (candidateInRange === bestInRange
                        && (candidateInRange
                            ? candidate.overlapRatio < best.overlapRatio
                                || (candidate.overlapRatio === best.overlapRatio
                                    && Math.abs(targetMeters - distanceMeters)
                                        < Math.abs(targetMeters - best.distanceMeters))
                            : Math.abs(targetMeters - distanceMeters)
                                < Math.abs(targetMeters - best.distanceMeters)))) {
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
    return MTBElevationCorrection.calculateGain(elevated);
}

async function routePlannerUpdateDifficulty(routeId, points, distanceMeters) {
    const output = routePlannerElement('route-planner-difficulty');
    if (!output) return;
    if (!navigator.onLine) {
        output.textContent = 'Desnivel y dificultad física no disponibles sin conexión.';
        return;
    }
    output.textContent = 'Calculando desnivel y dificultad física…';
    try {
        const elevation = await routePlannerCalculateElevation(points);
        if (!elevation) throw new Error('No hay datos de elevación suficientes.');
        if (!routePlannerLastResult || routePlannerLastResult.id !== routeId) return;
        const difficulty = routePlannerDifficulty(distanceMeters, elevation.ascentM);
        if (!difficulty) throw new Error('No se pudo estimar la dificultad.');
        routePlannerLastResult.elevationGain = elevation.ascentM;
        routePlannerLastResult.elevationLoss = elevation.descentM;
        routePlannerLastResult.difficulty = difficulty.label;
        output.textContent = `Desnivel +${elevation.ascentM} m · Dificultad física: ${difficulty.label} · Índice ${difficulty.effortKm.toFixed(1)} km-equivalentes. No evalúa la dificultad técnica del terreno.`;
    } catch (error) {
        if (!routePlannerLastResult || routePlannerLastResult.id !== routeId) return;
        output.textContent = 'Dificultad no disponible: faltan datos fiables de elevación.';
        console.warn('No se pudo calcular la dificultad física de la ruta:', error);
    }
}

function routePlannerShowResult(result, activity, circular) {
    if (!map || typeof L === 'undefined') throw new Error('El mapa todavía no está disponible.');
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
        summary.textContent = `${(result.distanceMeters / 1000).toFixed(1)} km · ${activity === 'hiking' ? 'Senderismo' : 'MTB'} · ${circular ? 'Circular' : 'Punto a punto'} · Grafo offline`;
    }
    const difficulty = routePlannerElement('route-planner-difficulty');
    if (difficulty) difficulty.textContent = navigator.onLine
        ? 'Desnivel y dificultad física: calculando…'
        : 'Desnivel y dificultad física no disponibles sin conexión.';
    const followButton = routePlannerElement('route-planner-follow');
    if (followButton) followButton.hidden = false;
    return routePlannerLastResult.id;
}

async function routePlannerCalculate() {
    if (routePlannerCalculationController) return;
    const button = routePlannerElement('route-planner-calculate');
    const controller = new AbortController();
    routePlannerCalculationController = controller;
    if (button) button.textContent = 'Cancelar cálculo';
    const resultLabel = routePlannerElement('route-planner-result');
    const followButton = routePlannerElement('route-planner-follow');
    if (resultLabel) resultLabel.hidden = true;
    if (followButton) followButton.hidden = true;
    routePlannerLastResult = null;
    try {
        if (!Number.isFinite(lastLat) || !Number.isFinite(lastLon)) {
            throw new Error('Necesitas una posición GPS válida para iniciar el recorrido.');
        }
        const origin = [lastLat, lastLon];
        const activity = routePlannerElement('route-planner-activity')?.value || 'mtb';
        const circular = routePlannerElement('route-planner-kind')?.value === 'circular';
        const costing = routePlannerBuildCosting(activity);
        const targetKm = Number(routePlannerElement('route-planner-distance')?.value);
        if (!Number.isFinite(targetKm) || targetKm < 2 || targetKm > 100) {
            throw new Error('Indica una distancia objetivo entre 2 y 100 km.');
        }
        const targetMeters = targetKm * 1000;
        if (circular) {
            routePlannerStatus('Buscando un grafo offline para la zona…');
        } else {
            if (!routePlannerDestination) throw new Error('Selecciona primero la dirección del recorrido en el mapa.');
            routePlannerStatus('Calculando una ruta hacia la dirección seleccionada…');
        }
        let result;
        if (circular) {
            const graph = await routePlannerFindInstalledGraph([
                origin,
                ...[0, 120, 240].map(angle => routePlannerOffsetPoint(origin, targetMeters / 5.2, angle)),
                origin
            ], controller.signal);
            routePlannerThrowIfAborted(controller.signal);
            const router = await routePlannerCreateRouter(graph.manifestUrl, controller.signal);
            routePlannerThrowIfAborted(controller.signal);
            routePlannerStatus('Calculando recorrido offline…');
            result = await routePlannerCalculateCircular(router, origin, targetMeters, costing, controller.signal);
        } else {
            result = await routePlannerCalculatePointToPoint(
                origin,
                routePlannerDestination,
                targetMeters,
                costing,
                controller.signal,
                routePlannerCreateRouter
            );
        }
        routePlannerThrowIfAborted(controller.signal);
        const routeId = routePlannerShowResult(result, activity, circular);
        routePlannerStatus(circular
            ? `Ruta circular cerrada calculada; se eligió la variante con menos solapamiento.${result.optimizationIncomplete ? ' No se pudieron evaluar todas las variantes.' : ''} Revisa el trazado antes de iniciar.`
            : 'Ruta calculada en el dispositivo. Revisa el trazado antes de iniciar.');
        void routePlannerUpdateDifficulty(routeId, result.points, result.distanceMeters);
    } catch (error) {
        if (controller.signal.aborted || error.name === 'AbortError' || error.code === 'CANCELLED') {
            routePlannerStatus('Cálculo de ruta cancelado.');
        } else {
            console.error('Error al planificar la ruta:', error);
            routePlannerStatus(error.message || 'No se pudo calcular la ruta.');
        }
    } finally {
        const router = routePlannerCalculationRouter;
        routePlannerCalculationRouter = null;
        if (router && typeof router.dispose === 'function') {
            try {
                await router.dispose();
            } catch (error) {
                console.warn('No se pudo liberar el motor de routing de la ruta planificada:', error);
            }
        }
        if (routePlannerCalculationController === controller) routePlannerCalculationController = null;
        if (button) {
            button.textContent = 'Calcular ruta offline';
            button.disabled = false;
        }
    }
}

function routePlannerFollow() {
    if (!routePlannerLastResult || typeof followRoute !== 'function') return;
    followRoute(routePlannerLastResult);
    if (typeof goToPage === 'function') goToPage(0);
}

if (typeof document !== 'undefined') {
    routePlannerElement('route-planner-pick-destination')?.addEventListener('click', routePlannerChooseDestination);
    routePlannerElement('route-planner-calculate')?.addEventListener('click', () => {
        if (routePlannerCalculationController) {
            routePlannerCancelCalculation();
            return;
        }
        void routePlannerCalculate();
    });
    routePlannerElement('route-planner-follow')?.addEventListener('click', routePlannerFollow);
    routePlannerElement('route-planner-kind')?.addEventListener('change', event => {
        const circular = event.target.value === 'circular';
        const pointFields = routePlannerElement('route-planner-point-fields');
        if (pointFields) pointFields.hidden = circular;
    });
}
