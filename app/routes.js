'use strict';

//  RUTAS GUARDADAS
// ============================================================
let routesTab = 'done';
let routesShowAll = false;
const routeSortByTab = { done: 'recent', virtual: 'recent', pending: 'recent' };
let trashedRoutes = [];
let routeCardImageUrls = [];
const routeCardMaps = new Map();
const routeCardMapContainers = new Set();
let routeCardMapObserver = null;
const ROUTE_RENDER_BATCH_SIZE = 20;
const ROUTE_PREVIEW_POINT_BUDGET = 500;
const ROUTE_PREVIEW_SEGMENT_BUDGET = 64;
let routeRenderState = null;
let communitySavedRouteDetailOpen = false;
let routesAccessState = null;
let routesLoadedIdentity = null;
let unassignedRouteCount = 0;

function routeLocalAccountIdentity(route) {
    if (!route || typeof route !== 'object') return '';
    if (route.localDataScope === 'device') return '';
    if (typeof route.accountOwnerIdentity === 'string' && route.accountOwnerIdentity) {
        return route.accountOwnerIdentity;
    }
    if (typeof route.garageOwnerIdentity === 'string' && route.garageOwnerIdentity) {
        return route.garageOwnerIdentity;
    }
    return route.remoteOwnerId && route.remoteServer
        ? JSON.stringify([route.remoteServer, route.remoteOwnerId]) : '';
}

function routeBelongsToLocalAccount(route, identity = '') {
    const owner = routeLocalAccountIdentity(route);
    if (identity) return owner === identity;
    return !owner && route.localDataScope === 'device';
}

async function routesReloadForCurrentAccount() {
    if (!DB.db) return false;
    const identity = typeof Cloud !== 'undefined' && Cloud.loggedIn()
        ? Cloud.localAccountIdentity : '';
    const canShowDeviceRoutes = typeof Cloud === 'undefined'
        || Cloud.loggedIn() || Cloud.sessionState === 'none';
    const allRoutes = await DB.all();
    const allTrashedRoutes = await DB.allTrashedRoutes();
    const currentIdentity = typeof Cloud !== 'undefined' && Cloud.loggedIn()
        ? Cloud.localAccountIdentity : '';
    if (identity !== currentIdentity) return false;

    routesLoadedIdentity = identity;
    savedRoutes = allRoutes
        .filter(route => identity
            ? routeBelongsToLocalAccount(route, identity)
            : canShowDeviceRoutes && routeBelongsToLocalAccount(route))
        .sort((a, b) => b.id - a.id);
    trashedRoutes = allTrashedRoutes.filter(route => routeBelongsToLocalAccount(route, identity));
    unassignedRouteCount = identity
        ? allRoutes.filter(route => !routeLocalAccountIdentity(route)
            && route.localDataScope !== 'device').length
        : 0;
    updateRouteSummaryCounts();
    renderSavedRoutes();
    if (typeof refreshStats === 'function') refreshStats();
    if (typeof dashboardRender === 'function') dashboardRender();
    return true;
}

function updateRouteSummaryCounts() {
    $('routes-count-done').textContent = String(savedRoutes.filter(route => routeBelongsInRoutesTab(route, 'done')).length);
    $('routes-count-virtual').textContent = String(savedRoutes.filter(route => routeBelongsInRoutesTab(route, 'virtual')).length);
    $('routes-count-pending').textContent = String(savedRoutes.filter(route => routeBelongsInRoutesTab(route, 'pending')).length);
    $('routes-count-trash').textContent = String(trashedRoutes.length);
}

async function refreshRouteTrash() {
    const identity = typeof Cloud !== 'undefined' && Cloud.loggedIn()
        ? Cloud.localAccountIdentity : '';
    trashedRoutes = (await DB.allTrashedRoutes())
        .filter(route => routeBelongsToLocalAccount(route, identity));
    updateRouteSummaryCounts();
    if (routesTab === 'trash') renderSavedRoutes();
}

function routeBelongsInRoutesTab(route, tab) {
    if (route.communityRouteId && !(typeof Cloud !== 'undefined' && Cloud.loggedIn())) return false;
    if (tab === 'pending') return route.kind === 'imported';
    if (tab === 'virtual') return (route.kind === 'recorded' || !route.kind) && route.indoor === true;
    if (tab === 'done') return (route.kind === 'recorded' || !route.kind) && route.indoor !== true;
    return false;
}

function routesUpdateImportAccess() {
    const hasAccount = typeof Cloud !== 'undefined' && Cloud.loggedIn();
    const importBox = $('routes-import-box');
    const loginNote = $('routes-import-login');
    if (importBox) importBox.hidden = routesTab !== 'pending' || !hasAccount;
    if (loginNote) loginNote.hidden = routesTab !== 'pending' || hasAccount;
}

function routesResetCommunityRouteDetail() {
    communitySavedRouteDetailOpen = false;
}

function routesHandleAccountStateChange() {
    const identity = typeof Cloud !== 'undefined' && Cloud.loggedIn()
        ? Cloud.localAccountIdentity : '';
    if (routesAccessState === identity) return;
    routesAccessState = identity;
    routesLoadedIdentity = null;
    savedRoutes = [];
    trashedRoutes = [];
    unassignedRouteCount = 0;
    if (communitySavedRouteDetailOpen && typeof closeCommunityDialog === 'function') {
        closeCommunityDialog();
    }
    if (followedRoute && !routeBelongsToLocalAccount(followedRoute, identity)
        && typeof unfollowRoute === 'function') {
        unfollowRoute();
    }
    renderSavedRoutes();
    updateRouteSummaryCounts();
    if (typeof refreshStats === 'function') refreshStats();
    return routesReloadForCurrentAccount().catch(error => {
        console.error('No se pudieron cargar las rutas de la cuenta activa:', error);
        toast('No se pudieron cargar las rutas de la cuenta activa.', 6000);
        return false;
    });
}

async function routesClaimUnassignedRoutes() {
    if (typeof Cloud === 'undefined' || !Cloud.loggedIn()) return false;
    const identity = Cloud.localAccountIdentity;
    let candidates;
    try {
        candidates = (await DB.all()).filter(route =>
            !routeLocalAccountIdentity(route) && route.localDataScope !== 'device');
    } catch (error) {
        console.error('No se pudieron leer las rutas antiguas para reclamarlas:', error);
        toast('No se pudieron cargar las rutas antiguas para reclamarlas.', 6000);
        return false;
    }
    if (!candidates.length) {
        await routesReloadForCurrentAccount();
        return false;
    }
    const message = `Se asignarán ${candidates.length} ruta(s) antigua(s) a la cuenta actual. ¿Confirmas que son tuyas?`;
    const confirmed = typeof modal === 'function'
        ? await modal({ message, ok: 'Reclamar' })
        : window.confirm(message);
    if (!confirmed) return false;
    let claimed = 0;
    try {
        for (const route of candidates) {
            if (!Cloud.loggedIn() || Cloud.localAccountIdentity !== identity) {
                throw new Error('La cuenta cambió durante la reclamación.');
            }
            route.accountOwnerIdentity = identity;
            route.localDataScope = 'account';
            await DB.put(route);
            claimed++;
        }
    } catch (error) {
        console.error('No se pudieron reclamar todas las rutas antiguas:', error);
        await routesReloadForCurrentAccount();
        toast(`Se reclamaron ${claimed} de ${candidates.length} rutas. No se pudo completar la operación.`, 7000);
        return false;
    }
    await routesReloadForCurrentAccount();
    toast(`${claimed} ruta(s) asignada(s) a esta cuenta.`);
    if (typeof syncRoutes === 'function') await syncRoutes();
    return true;
}

function routeCanPublishCommunity(route) {
    return route.indoor !== true && route.kind !== 'community'
        && (route.kind !== 'imported' || !route.communityRouteId);
}

function routeCanBeFollowed(route) {
    return route.indoor !== true && Array.isArray(route.points) && route.points.length >= 2;
}

function routeCoverPhoto(route) {
    const poi = Array.isArray(route.pois) && route.pois.find(item =>
        item && (item.photo instanceof Blob || (typeof item.photoUrl === 'string' && /^https:\/\//i.test(item.photoUrl)))
    );
    if (!poi) return '';
    if (poi.photo instanceof Blob) {
        const url = URL.createObjectURL(poi.photo);
        routeCardImageUrls.push(url);
        return url;
    }
    return poi.photoUrl;
}

function routeCardSampleSegments(segments, maxSegments = 250, maxPoints = 500) {
    const segmentLimit = Math.max(1, maxSegments);
    const visibleSegments = segments.length <= segmentLimit
        ? segments
        : Array.from({ length: segmentLimit }, (_, index) =>
            segments[Math.round(index * (segments.length - 1) / Math.max(1, segmentLimit - 1))]
        );
    const endpointCount = visibleSegments.reduce((count, item) =>
        count + Math.min(item.length, 2), 0);
    const interiorCount = visibleSegments.reduce((count, item) =>
        count + Math.max(0, item.length - 2), 0);
    const interiorBudget = Math.max(0, maxPoints - endpointCount);
    const samplingStep = interiorBudget
        ? Math.max(1, Math.ceil(interiorCount / interiorBudget))
        : Infinity;
    let interiorIndex = 0;
    return visibleSegments.map(item => {
        if (item.length <= 2) return item;
        const sampled = [item[0]];
        for (let index = 1; index < item.length - 1; index++, interiorIndex++) {
            if (interiorBudget && interiorIndex % samplingStep === 0) sampled.push(item[index]);
        }
        sampled.push(item[item.length - 1]);
        return sampled;
    });
}

function routeCardPointIsValid(point) {
    return Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])
        && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180;
}

function routeCardCountSegments(points) {
    let count = 0;
    let segmentOpen = false;
    for (const point of points) {
        if (!routeCardPointIsValid(point)) {
            if (segmentOpen) count++;
            segmentOpen = false;
            continue;
        }
        if (point[5] === 1 && segmentOpen) {
            count++;
            segmentOpen = false;
        }
        segmentOpen = true;
    }
    if (segmentOpen) count++;
    return count;
}

function routeCardSampleTrackPoints(sourcePoints) {
    const points = Array.isArray(sourcePoints) ? sourcePoints : [];
    const segmentCount = routeCardCountSegments(points);
    if (!segmentCount) return [];

    const segmentStep = Math.max(1, Math.ceil(segmentCount / ROUTE_PREVIEW_SEGMENT_BUDGET));
    const sampleBudget = Math.max(1,
        ROUTE_PREVIEW_POINT_BUDGET - (ROUTE_PREVIEW_SEGMENT_BUDGET + 1) * 2);
    const pointStep = Math.max(1, Math.ceil(points.length / sampleBudget));
    const sampledSegments = [];
    let segmentIndex = -1;
    let segmentOpen = false;
    let includeSegment = false;
    let sampledSegment = null;
    let lastSourceIndex = -1;
    let lastSampledIndex = -1;

    const finishSegment = () => {
        if (sampledSegment && sampledSegment.length) {
            if (lastSourceIndex !== lastSampledIndex) {
                const endpoint = points[lastSourceIndex];
                sampledSegment.push([endpoint[0], endpoint[1]]);
            }
            sampledSegments.push(sampledSegment);
        }
        segmentOpen = false;
        sampledSegment = null;
    };

    points.forEach((point, index) => {
        if (!routeCardPointIsValid(point)) {
            finishSegment();
            return;
        }
        if (point[5] === 1 && segmentOpen) finishSegment();
        if (!segmentOpen) {
            segmentIndex++;
            includeSegment = segmentIndex % segmentStep === 0 || segmentIndex === segmentCount - 1;
            sampledSegment = includeSegment ? [] : null;
            lastSourceIndex = -1;
            lastSampledIndex = -1;
            segmentOpen = true;
        }
        lastSourceIndex = index;
        if (sampledSegment && (!sampledSegment.length || index % pointStep === 0)) {
            sampledSegment.push([point[0], point[1]]);
            lastSampledIndex = index;
        }
    });
    finishSegment();
    return sampledSegments;
}

function createRouteCardMap(route) {
    const sampledSegments = routeCardSampleTrackPoints(route && route.points);
    if (!sampledSegments.length) return null;
    const allPoints = sampledSegments.flat();
    const referenceLatitude = allPoints.reduce((sum, point) => sum + point[0], 0) / allPoints.length;
    const longitudeScale = Math.max(0.01, Math.cos(referenceLatitude * Math.PI / 180));
    const projected = allPoints.map(([latitude, longitude]) => [longitude * longitudeScale, latitude]);
    const bounds = projected.reduce((result, point) => ({
        minX: Math.min(result.minX, point[0]),
        maxX: Math.max(result.maxX, point[0]),
        minY: Math.min(result.minY, point[1]),
        maxY: Math.max(result.maxY, point[1])
    }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
    const { minX, maxX, minY, maxY } = bounds;
    const width = 640;
    const height = 300;
    const padding = 36;
    const scale = Math.min(
        (width - padding * 2) / Math.max(maxX - minX, 0.00001),
        (height - padding * 2) / Math.max(maxY - minY, 0.00001)
    );
    const project = ([latitude, longitude]) => [
        (longitude * longitudeScale - minX) * scale + (width - (maxX - minX) * scale) / 2,
        height - ((latitude - minY) * scale + (height - (maxY - minY) * scale) / 2)
    ];
    const container = document.createElement('div');
    container.className = 'route-card-map';
    container.setAttribute('role', 'img');
    container.setAttribute('aria-label', `Mapa con el recorrido de ${route.name || 'la ruta'}`);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.classList.add('route-card-map-fallback');

    sampledSegments.forEach(pointsInSegment => {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        const coordinates = pointsInSegment.map(project);
        path.setAttribute('d', coordinates.map(([x, y], index) =>
            `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`
        ).join(' '));
        const halo = path.cloneNode();
        halo.classList.add('route-card-map-halo');
        svg.appendChild(halo);
        path.classList.add('route-card-map-line');
        svg.appendChild(path);
    });

    [allPoints[0], allPoints[allPoints.length - 1]].forEach((point, index) => {
        const [cx, cy] = project(point);
        const marker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        marker.setAttribute('cx', cx.toFixed(1));
        marker.setAttribute('cy', cy.toFixed(1));
        marker.setAttribute('r', index ? '8' : '9');
        marker.classList.add(index ? 'route-card-map-end' : 'route-card-map-start');
        svg.appendChild(marker);
    });
    container.appendChild(svg);
    return container;
}

function showRouteCardMap(container, route) {
    if (typeof L === 'undefined') return;
    const lines = routeCardSampleTrackPoints(route.points);
    if (!lines.length) return;
    let previewMap = null;
    try {
        previewMap = L.map(container, {
            scrollWheelZoom: false,
            dragging: false,
            doubleClickZoom: false,
            touchZoom: false,
            boxZoom: false,
            keyboard: false,
            zoomControl: false
        });
        createOfflineTileLayer().addTo(previewMap);
        const routeLine = L.polyline(lines, {
            color: '#16883d',
            weight: 4,
            opacity: 0.95
        }).addTo(previewMap);
        L.circleMarker(lines[0][0], {
            radius: 4,
            color: '#16883d',
            weight: 2,
            fillColor: '#fff',
            fillOpacity: 1
        }).addTo(previewMap);
        const lastLine = lines[lines.length - 1];
        L.circleMarker(lastLine[lastLine.length - 1], {
            radius: 4,
            color: '#fff',
            weight: 2,
            fillColor: '#16883d',
            fillOpacity: 1
        }).addTo(previewMap);
        previewMap.fitBounds(routeLine.getBounds(), { padding: [22, 22], maxZoom: 14, animate: false });
        previewMap.invalidateSize({ pan: false });
        container.removeAttribute('role');
        container.removeAttribute('aria-label');
        routeCardMaps.set(container, previewMap);
    } catch (error) {
        if (previewMap) previewMap.remove();
        console.warn('No se pudo cargar el mapa de vista previa de la ruta:', error);
    }
}

function observeRouteCardMap(container, route) {
    routeCardMapContainers.add(container);
    if (typeof IntersectionObserver === 'undefined') {
        showRouteCardMap(container, route);
        return;
    }
    if (!routeCardMapObserver) {
        routeCardMapObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        if (entry.target.isConnected && !routeCardMaps.has(entry.target)) {
                            showRouteCardMap(entry.target, entry.target.routePreviewData);
                        }
                        return;
                    }
                    const previewMap = routeCardMaps.get(entry.target);
                    if (previewMap) {
                        previewMap.remove();
                        routeCardMaps.delete(entry.target);
                    }
            });
        });
    }
    container.routePreviewData = route;
    routeCardMapObserver.observe(container);
}

function clearRouteCardMaps(container) {
    if (container) {
        for (const cardContainer of routeCardMapContainers) {
            if (!container.contains(cardContainer)) continue;
            if (routeCardMapObserver) routeCardMapObserver.unobserve(cardContainer);
            const previewMap = routeCardMaps.get(cardContainer);
            if (previewMap) previewMap.remove();
            routeCardMaps.delete(cardContainer);
            routeCardMapContainers.delete(cardContainer);
        }
        return;
    }
    if (routeCardMapObserver) routeCardMapObserver.disconnect();
    routeCardMapObserver = null;
    routeCardMaps.forEach(previewMap => previewMap.remove());
    routeCardMaps.clear();
    routeCardMapContainers.clear();
}

function routesDisposePageResources() {
    routeRenderState = null;
    clearRouteCardMaps();
    routeCardImageUrls.forEach(url => URL.revokeObjectURL(url));
    routeCardImageUrls = [];
    const list = $('saved-routes-list');
    if (list) list.replaceChildren();
}

function routeTimeSummary(seconds) {
    const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
    if (totalSeconds < 60) return `${totalSeconds} s`;
    const minutes = Math.floor(totalSeconds / 60);
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return hours
        ? `${hours}:${String(remainingMinutes).padStart(2, '0')}`
        : `${minutes} min`;
}

function routeAverageSpeed(route) {
    const analysis = typeof statsAnalyzeRoute === 'function' ? statsAnalyzeRoute(route) : null;
    if (analysis) return Number.isFinite(analysis.averageSpeed) ? analysis.averageSpeed : null;
    const movingTimeSec = Number(route.movingTimeSec) || 0;
    return movingTimeSec > 0 ? (Number(route.distanceKm) || 0) / (movingTimeSec / 3600) : null;
}

function routeMovingTime(route) {
    const analysis = typeof statsAnalyzeRoute === 'function' ? statsAnalyzeRoute(route) : null;
    return analysis && Number.isFinite(analysis.movingTimeSec)
        ? analysis.movingTimeSec
        : Number(route.movingTimeSec) || 0;
}

function routeMovingTimeLabel(route, label) {
    const analysis = typeof statsAnalyzeRoute === 'function' ? statsAnalyzeRoute(route) : null;
    return analysis && analysis.movingTimeEstimated && routeMovingTime(route) > 0
        ? `${label} (estimado)`
        : label;
}

function routeDistanceKm(route) {
    const stored = route.distanceKm == null ? null : Number(route.distanceKm);
    if (Number.isFinite(stored) && (stored > 0 || route.kind !== 'imported')) return stored;
    const points = Array.isArray(route.points) ? route.points : [];
    let distanceM = 0, pointCount = 0, previous = null;
    points.forEach(point => {
        if (!Array.isArray(point) || !Number.isFinite(Number(point[0])) || !Number.isFinite(Number(point[1]))
            || Math.abs(Number(point[0])) > 90 || Math.abs(Number(point[1])) > 180) {
            previous = null;
            return;
        }
        if (point[5] === 1) previous = null;
        if (previous) distanceM += dist(previous, point);
        previous = point;
        pointCount++;
    });
    return pointCount >= 2 ? distanceM / 1000 : Number.isFinite(stored) ? stored : null;
}

function routeElevationCorrection(route) {
    return typeof MTBElevationCorrection !== 'undefined'
        ? MTBElevationCorrection.normalizeCorrection(route && route.elevationCorrection)
        : null;
}

function routeAscentMeters(route) {
    const correction = routeElevationCorrection(route);
    if (correction) return correction.ascentM;
    const stored = route && route.elevationGain != null ? Number(route.elevationGain) : null;
    if (Number.isFinite(stored)) return stored;
    const analysis = route && typeof statsAnalyzeRoute === 'function' ? statsAnalyzeRoute(route) : null;
    return analysis && analysis.ascentAvailable ? analysis.ascentM : null;
}

function routePerformedAt(route) {
    if (route.communityRouteId) {
        const date = String(route.performedAt || '').slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(`${date}T12:00:00`))
            ? `${date}T12:00:00`
            : '';
    }
    if (route.kind === 'imported') {
        const startedAt = (Array.isArray(route.points) ? route.points : []).reduce((earliest, point) => {
            const timestamp = Array.isArray(point) ? point[3] : null;
            if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0
                || !Number.isFinite(new Date(timestamp).getTime())) return earliest;
            return earliest === null || timestamp < earliest ? timestamp : earliest;
        }, null);
        return startedAt === null ? '' : new Date(startedAt).toISOString();
    }
    return route.startedAt || '';
}

function routeImportTimestamp(route) {
    const importedAt = Date.parse(route.importedAt || route.createdAt || '');
    if (Number.isFinite(importedAt)) return importedAt;
    const id = Number(route.id);
    if (Number.isSafeInteger(id) && id >= 100000000000) return id;
    return Date.parse(route.startedAt) || 0;
}

function sortRoutesForList(routes, order, tab) {
    const metricKey = order.startsWith('distance-') ? 'distance'
        : order.startsWith('time-') ? 'time'
            : order.startsWith('elevation-') ? 'elevation' : '';
    const values = new Map(routes.map(route => {
        let value = null;
        if (metricKey === 'distance') value = routeDistanceKm(route);
        if (metricKey === 'time') {
            const movingTime = routeMovingTime(route);
            value = movingTime > 0 ? movingTime : null;
        }
        if (metricKey === 'elevation') {
            value = routeAscentMeters(route);
        }
        if (!metricKey) value = tab === 'pending'
            ? routeImportTimestamp(route)
            : Date.parse(routePerformedAt(route)) || 0;
        return [route, value];
    }));
    return routes.slice().sort((a, b) => {
        const aValue = values.get(a), bValue = values.get(b);
        if (aValue == null || !Number.isFinite(aValue)) return bValue == null || !Number.isFinite(bValue) ? 0 : 1;
        if (bValue == null || !Number.isFinite(bValue)) return -1;
        const descending = !metricKey || order.endsWith('-desc');
        return (aValue - bValue) * (descending ? -1 : 1);
    });
}

function routeHasElevationData(route) {
    if (route.indoor === true) return false;
    if (routeElevationCorrection(route)) return true;
    const stored = route.elevationGain == null ? null : Number(route.elevationGain);
    if (Number.isFinite(stored) && (stored > 0 || route.kind !== 'imported')) return true;
    const points = Array.isArray(route.points) ? route.points : [];
    let segmentAltitudeCount = 0;
    for (const point of points) {
        if (!Array.isArray(point) || point[5] === 1) segmentAltitudeCount = 0;
        if (Array.isArray(point) && point[2] != null && Number.isFinite(Number(point[2]))) {
            if (++segmentAltitudeCount >= 2) return true;
        }
    }
    return false;
}

const routeMetadataSaveQueues = new WeakMap();

function routeSaveEditedMetadata(route, changes) {
    const save = async () => {
        const previous = new Map(Object.keys(changes).map(key => [
            key,
            { exists: Object.prototype.hasOwnProperty.call(route, key), value: route[key] }
        ]));
        const hadDirty = Object.prototype.hasOwnProperty.call(route, 'dirty');
        const previousDirty = route.dirty;
        Object.assign(route, changes);
        if (route.remoteId) route.dirty = true;
        try {
            await DB.put(route);
        } catch (error) {
            previous.forEach((value, key) => {
                if (value.exists) route[key] = value.value;
                else delete route[key];
            });
            if (hadDirty) route.dirty = previousDirty;
            else delete route.dirty;
            console.warn('No se pudieron guardar los detalles de la ruta:', error);
            toast('No se pudieron guardar los detalles de la ruta.');
            return false;
        }
        if (typeof statsInvalidateRouteAnalysis === 'function') statsInvalidateRouteAnalysis(route);
        renderSavedRoutes();
        if (typeof refreshStats === 'function') refreshStats();
        syncRoutes();
        return true;
    };
    const previousSave = routeMetadataSaveQueues.get(route) || Promise.resolve();
    const pendingSave = previousSave.then(save, save);
    routeMetadataSaveQueues.set(route, pendingSave);
    return pendingSave;
}

async function editRouteDetails(route) {
    const description = await modal({
        message: 'Descripción de la actividad (opcional):',
        input: route.description || '',
        ok: 'Guardar'
    });
    if (description === null) return;
    await routeSaveEditedMetadata(route, {
        description: String(description).trim().slice(0, 500)
    });
}

function openRouteEditDialog(route) {
    const dialog = $('route-edit-dialog');
    const form = $('route-edit-form');
    const nameInput = $('route-edit-name');
    const activitySelect = $('route-edit-activity-type');
    const descriptionInput = $('route-edit-description');
    const closeButton = $('route-edit-close');
    const cancelButton = $('route-edit-cancel');
    if (!dialog || typeof dialog.showModal !== 'function' || !form || !nameInput
        || !activitySelect || !descriptionInput || !closeButton || !cancelButton) {
        console.error('No se puede editar la ruta: falta el formulario de edición.');
        toast('No se puede abrir el formulario para editar la ruta.');
        return Promise.resolve(null);
    }

    nameInput.value = routeNameWithoutActivity(route);
    descriptionInput.value = String(route.description || '');
    nameInput.setCustomValidity('');
    const currentType = activityTypeForRoute(route);
    activitySelect.replaceChildren(...Object.entries(ACTIVITY_TYPES).map(([type, activity]) => {
        const option = document.createElement('option');
        option.value = type;
        option.textContent = `${activity.icon} ${activity.label}`;
        return option;
    }));
    activitySelect.setCustomValidity('');
    activitySelect.value = Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, currentType)
        ? currentType
        : 'mtb';
    dialog.returnValue = '';

    return new Promise(resolve => {
        const onNameInput = () => nameInput.setCustomValidity('');
        const cleanup = () => {
            form.removeEventListener('submit', onSubmit);
            nameInput.removeEventListener('input', onNameInput);
            closeButton.removeEventListener('click', onCancel);
            cancelButton.removeEventListener('click', onCancel);
            dialog.removeEventListener('close', onClose);
        };
        const onClose = () => {
            cleanup();
            resolve(dialog.returnValue === 'save'
                ? {
                    name: nameInput.value.trim().slice(0, 80),
                    activityType: activitySelect.value,
                    description: descriptionInput.value.trim().slice(0, 500)
                }
                : null);
        };
        const onSubmit = event => {
            event.preventDefault();
            if (!nameInput.value.trim()) {
                nameInput.setCustomValidity('El nombre de la actividad es obligatorio.');
                nameInput.reportValidity();
                return;
            }
            nameInput.setCustomValidity('');
            if (!Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, activitySelect.value)) {
                activitySelect.setCustomValidity('Selecciona un tipo de actividad válido.');
                activitySelect.reportValidity();
                return;
            }
            activitySelect.setCustomValidity('');
            dialog.close('save');
        };
        const onCancel = () => dialog.close('cancel');

        form.addEventListener('submit', onSubmit);
        nameInput.addEventListener('input', onNameInput);
        closeButton.addEventListener('click', onCancel);
        cancelButton.addEventListener('click', onCancel);
        dialog.addEventListener('close', onClose, { once: true });
        dialog.showModal();
    });
}

async function editSavedRoute(route) {
    const changes = await openRouteEditDialog(route);
    if (!changes) return;
    await routeSaveEditedMetadata(route, {
        activityType: changes.activityType,
        name: `${routeActivityPrefix(changes.activityType, route.indoor === true)}${changes.name}`,
        description: changes.description
    });
}

function routeGpxFilename(route) {
    const baseName = String(route && route.name || 'ruta')
        .replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]+/g, '_').trim().replace(/\.gpx$/i, '') || 'ruta';
    return `${baseName}.gpx`;
}

async function exportSavedRouteGpx(route) {
    try {
        toast('Preparando archivo GPX para guardar o compartir...');
        await download(routeGpxFilename(route), routeToGpx(route), 'application/gpx+xml');
    } catch (error) {
        console.warn('No se pudo exportar la ruta GPX:', error);
        toast('No se pudo exportar la ruta GPX.');
    }
}

function routeTcxFilename(route) {
    const baseName = String(route?.name || 'ruta')
        .replace(/\.(?:gpx|tcx)$/i, '').replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]+/g, '_').trim() || 'ruta';
    return `${baseName}.tcx`;
}

async function exportSavedRouteTcx(route) {
    try {
        toast('Preparando archivo TCX para guardar o compartir...');
        await download(routeTcxFilename(route), routeToTcx(route), 'application/vnd.garmin.tcx+xml');
    } catch (error) {
        console.warn('No se pudo exportar la ruta TCX:', error);
        toast(error?.code === 'TCX_MISSING_TIME' ? error.message : 'No se pudo exportar la ruta TCX.');
    }
}

async function shareSavedRoute(route) {
    const filename = routeGpxFilename(route);
    const cap = window.Capacitor;
    try {
        const gpx = routeToGpx(route);
        if (cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins?.Share) {
            await download(filename, gpx, 'application/gpx+xml');
        } else if (typeof File === 'function' && navigator.share && navigator.canShare) {
            const file = new File([gpx], filename, { type: 'application/gpx+xml' });
            if (navigator.canShare({ files: [file] })) {
                await navigator.share({ title: route.name || filename, files: [file] });
            } else {
                await download(filename, gpx, 'application/gpx+xml');
            }
        } else {
            await download(filename, gpx, 'application/gpx+xml');
        }
    } catch (error) {
        if (error && (error.name === 'AbortError' || /cancel/i.test(String(error.message || error)))) return;
        console.warn('No se pudo compartir la actividad:', error);
        toast('No se pudo compartir la actividad.');
    }
}

function setRoutesTab(tab) {
    if (tab === 'community' && !requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return;
    const changedTab = routesTab !== tab;
    routesTab = tab;
    if (tab === 'trash') {
        DB.purgeExpiredTrashedRoutes()
            .then(refreshRouteTrash)
            .catch(error => {
                console.warn('No se pudieron purgar las rutas caducadas de la papelera:', error);
                toast('No se pudieron actualizar las rutas caducadas de la papelera.', 6000);
            });
    }
    routesShowAll = tab === 'virtual';
    if (changedTab) {
        $('route-activity-filter').value = 'all';
    }
    if (tab === 'done' || tab === 'pending' || tab === 'virtual') $('route-sort-filter').value = routeSortByTab[tab];
    const communityTab = tab === 'community';
    document.querySelectorAll('[data-routes-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.routesTab === tab)));
    routesUpdateImportAccess();
    $('route-planner').hidden = tab !== 'done';
    $('routes-latest-section').hidden = tab !== 'done' && tab !== 'pending';
    $('routes-show-all').hidden = tab !== 'done' && tab !== 'pending';
    $('routes-latest-title').textContent = tab === 'pending' ? 'Últimas rutas guardadas' : 'Últimas actividades';
    $('community-tab').hidden = !communityTab;
    $('routes-tab-hint').textContent = tab === 'done'
        ? 'Tus rutas, ordenadas por fecha de realización (más reciente primero). También puedes ordenarlas por distancia, tiempo o desnivel.'
        : tab === 'pending'
            ? 'Tracks importados y rutas de la comunidad guardadas en el móvil. Se ordenan por importación o por distancia, tiempo y desnivel.'
            : tab === 'virtual'
                ? 'Entrenos virtuales grabados en modo indoor o rodillo.'
                : tab === 'trash'
                    ? 'Rutas eliminadas o ausentes del servidor conservadas localmente durante 30 días. Puedes exportarlas, restaurarlas o eliminarlas definitivamente.'
                    : 'Explora rutas publicadas por la comunidad.';
    renderSavedRoutes();
    if (communityTab && typeof loadCommunityRoutes === 'function') loadCommunityRoutes();
}
document.querySelectorAll('[data-routes-tab]').forEach(b => b.addEventListener('click', () => {
    setRoutesTab(b.dataset.routesTab);
    $('page-routes').scrollTop = 0;
}));

function routeCreatorName(route) {
    return String(Cloud.nickname || route.createdBy || 'Usuario local').trim();
}

function routesFillActivityFilter(select) {
    const selectedValue = select.value;
    const options = [
        new Option('Todas las rutas', 'all'),
        ...Object.entries(ACTIVITY_TYPES).map(([type, activity]) =>
            new Option(`${activity.icon} ${activity.label}`, type)),
        new Option('📍 Sin clasificar', 'other')
    ];
    const availableValues = new Set(options.map(option => option.value));
    select.replaceChildren(...options);
    select.value = availableValues.has(selectedValue) ? selectedValue : 'all';
}

function renderSavedRoutes() {
    const c = $('saved-routes-list');
    routesDisposePageResources();
    const pendingTab = routesTab === 'pending';
    const virtualTab = routesTab === 'virtual';
    const communityTab = routesTab === 'community';
    const trashTab = routesTab === 'trash';
    const tabRoutes = trashTab ? trashedRoutes : savedRoutes.filter(route => routeBelongsInRoutesTab(route, routesTab));
    updateRouteSummaryCounts();
    if (!trashTab && !communityTab && unassignedRouteCount > 0
        && typeof Cloud !== 'undefined' && Cloud.loggedIn()) {
        const banner = document.createElement('section');
        banner.className = 'routes-empty';
        const message = document.createElement('p');
        message.textContent = `${unassignedRouteCount} ruta(s) local(es) antigua(s) no tienen propietario identificado. Permanecerán ocultas y sin sincronizar hasta que las reclames.`;
        const claim = document.createElement('button');
        claim.type = 'button';
        claim.className = 'btn secondary';
        claim.textContent = 'Reclamar rutas antiguas para esta cuenta';
        claim.addEventListener('click', async () => {
            claim.disabled = true;
            try {
                await routesClaimUnassignedRoutes();
            } catch (error) {
                console.error('No se pudo completar la reclamación de rutas antiguas:', error);
                toast('No se pudo completar la reclamación de rutas antiguas.', 6000);
            } finally {
                claim.disabled = false;
            }
        });
        banner.append(message, claim);
        c.appendChild(banner);
    }
    $('route-list-controls').hidden = communityTab || trashTab || (!routesShowAll && !pendingTab);
    $('route-activity-filter-field').hidden = virtualTab;
    c.hidden = communityTab;
    $('routes-show-all').innerHTML = routesShowAll ? 'Ver menos <span aria-hidden="true">↑</span>' : 'Ver todas <span aria-hidden="true">→</span>';
    if (tabRoutes.length === 0) {
        const e = document.createElement('div');
        e.className = 'routes-empty';
        e.textContent = pendingTab
            ? 'No hay rutas guardadas. Importa un GPX, KML o GeoJSON, o descarga una ruta de la comunidad.'
            : virtualTab
                ? 'Todavía no hay entrenos virtuales. Graba una actividad en modo Indoor / rodillo para verla aquí.'
                : trashTab
                    ? 'La papelera está vacía.'
                    : 'No hay rutas realizadas todavía. Graba una salida para verla aquí.';
        c.appendChild(e);
        return;
    }

    const applyFilters = !virtualTab && (routesShowAll || pendingTab);
    const filter = applyFilters ? $('route-activity-filter').value : 'all';
    const visibleRoutes = tabRoutes.filter(route => {
        if (filter === 'all') return true;
        const activityType = activityTypeForRoute(route);
        const groupKey = activityType || 'other';
        return groupKey === filter;
    });
    if (!visibleRoutes.length) {
        const empty = document.createElement('div');
        empty.className = 'routes-empty';
        empty.textContent = 'No hay rutas con estos filtros.';
        c.appendChild(empty);
        return;
    }
    const sortedRoutes = trashTab
        ? visibleRoutes.slice().sort((a, b) => Number(b.trashedAt) - Number(a.trashedAt))
        : sortRoutesForList(visibleRoutes, $('route-sort-filter').value || 'recent', routesTab);
    const routesToRender = !routesShowAll && !virtualTab && !trashTab
        ? sortedRoutes.slice(0, 5)
        : sortedRoutes;
    routeRenderState = {
        container: c,
        routes: routesToRender,
        trashed: trashTab,
        nextIndex: 0,
        moreButton: null
    };
    appendRouteCardBatch();
}

function appendRouteCardBatch() {
    const state = routeRenderState;
    if (!state) return;
    const end = Math.min(state.nextIndex + ROUTE_RENDER_BATCH_SIZE, state.routes.length);
    for (; state.nextIndex < end; state.nextIndex++) {
        state.container.appendChild(createRouteCard(state.routes[state.nextIndex], {
            trashed: state.trashed
        }));
    }
    if (state.nextIndex >= state.routes.length) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'routes-load-more';
    button.textContent = `Cargar más rutas (${state.routes.length - state.nextIndex} restantes)`;
    button.addEventListener('click', () => {
        if (routeRenderState !== state) return;
        button.remove();
        state.moreButton = null;
        appendRouteCardBatch();
    });
    state.moreButton = button;
    state.container.appendChild(button);
}

function createRouteCard(route, options = {}) {
    const trashed = Boolean(options.trashed);
    const card = document.createElement('article');
    card.className = `route-item route-activity-card route-card-designed${trashed ? ' is-trashed' : ''}`;
    card.dataset.id = route.id;
    const indoorName = route.indoor === true ? routeNameWithoutActivity(route) : '';
    const accessibleName = route.indoor === true
        ? indoorName || 'entreno'
        : route.name || 'la ruta';
    const detailOptions = trashed
        ? { viewOnly: true, backLabel: 'Volver a la papelera' }
        : {};
    card.tabIndex = 0;
    card.setAttribute('aria-label', `Abrir ficha completa de ${accessibleName}`);
    card.addEventListener('click', event => {
        if (event.target.closest && event.target.closest('.route-actions')) return;
        void openSavedRouteDetail(route, detailOptions);
    });
    card.addEventListener('keydown', event => {
        if (event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        void openSavedRouteDetail(route, detailOptions);
    });

    const cover = document.createElement('div');
    cover.className = 'route-card-cover';
    const activityType = activityTypeForRoute(route);
    const activity = ACTIVITY_TYPES[activityType] || null;
    cover.dataset.activity = activityType || 'other';
    const completedVisual = routesTab === 'done' && !trashed;
    const compactMetrics = completedVisual || (!trashed && routesTab === 'pending');
    if (completedVisual) {
        const photoUrl = routeCoverPhoto(route);
        if (photoUrl) {
            const photo = document.createElement('img');
            photo.src = photoUrl;
            photo.alt = `Foto de ${route.name}`;
            photo.loading = 'lazy';
            cover.appendChild(photo);
        } else {
            const mapPreview = createRouteCardMap(route);
            if (mapPreview) {
                cover.appendChild(mapPreview);
                observeRouteCardMap(mapPreview, route);
            } else {
                const coverIcon = document.createElement('span');
                coverIcon.className = 'route-cover-icon';
                coverIcon.setAttribute('aria-hidden', 'true');
                coverIcon.textContent = activity ? activity.icon : '📍';
                cover.appendChild(coverIcon);
            }
        }
    } else {
        const mapPreview = createRouteCardMap(route);
        if (mapPreview) {
            cover.appendChild(mapPreview);
            observeRouteCardMap(mapPreview, route);
        } else {
            const photoUrl = routeCoverPhoto(route);
            if (photoUrl) {
                const photo = document.createElement('img');
                photo.src = photoUrl;
                photo.alt = `Foto de ${route.name}`;
                photo.loading = 'lazy';
                cover.appendChild(photo);
            } else {
                const coverIcon = document.createElement('span');
                coverIcon.className = 'route-cover-icon';
                coverIcon.setAttribute('aria-hidden', 'true');
                coverIcon.textContent = activity ? activity.icon : '📍';
                cover.appendChild(coverIcon);
            }
        }
    }

    const body = document.createElement('div');
    body.className = 'route-card-body';
    const titleRow = document.createElement('div');
    titleRow.className = 'route-card-title-row';
    const titleIcon = document.createElement('span');
    titleIcon.className = 'route-card-title-icon';
    titleIcon.setAttribute('aria-hidden', 'true');
    titleIcon.textContent = activity ? activity.icon : '📍';
    const title = document.createElement('button');
    title.type = 'button';
    title.className = 'route-detail-trigger';
    title.textContent = route.indoor === true
        ? routeNameWithoutActivity(route)
        : activity && route.name.startsWith(activity.icon)
        ? route.name.slice(activity.icon.length).trim().replace(/^[-·]\s*/, '')
        : route.name;
    titleRow.append(titleIcon, title);
    const subtitle = document.createElement('p');
    subtitle.className = 'route-card-subtitle';
    const performedAt = routePerformedAt(route);
    subtitle.textContent = route.indoor === true && routesTab !== 'virtual' ? 'Entreno virtual · Rodillo' : '';
    if (trashed) {
        const expiry = new Date(Number(route.trashedAt) + ROUTE_TRASH_RETENTION_MS).toLocaleDateString('es-ES');
        subtitle.textContent += `${subtitle.textContent ? ' · ' : ''}En papelera hasta ${expiry}`;
    } else if (route.remoteDeletionPending) {
        subtitle.textContent += `${subtitle.textContent ? ' · ' : ''}Pendiente de revisar en la sincronización`;
    }
    if (route.syncConflict) {
        subtitle.textContent += `${subtitle.textContent ? ' · ' : ''}Conflicto de sincronización: versiones local y del servidor conservadas`;
    }
    subtitle.hidden = !subtitle.textContent;
    const description = document.createElement('p');
    description.className = 'route-card-description';
    description.textContent = String(route.description || '');
    description.hidden = !description.textContent;
    const metrics = document.createElement('div');
    metrics.className = 'route-card-metrics';
    const distanceKm = routeDistanceKm(route);
    const routeAnalysis = !compactMetrics && typeof statsAnalyzeRoute === 'function'
        ? statsAnalyzeRoute(route)
        : null;
    const maxSpeedValue = routeAnalysis && Number.isFinite(routeAnalysis.maxSpeed)
        ? routeAnalysis.maxSpeed.toFixed(1)
        : '—';
    const metricEntries = compactMetrics ? [
        [distanceKm != null
            ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(distanceKm)
            : '—', 'Distancia (km)', 'pin'],
        [routeMovingTime(route) > 0 ? routeTimeSummary(routeMovingTime(route)) : '—',
            routeMovingTimeLabel(route, 'Tiempo'), 'clock'],
        [routeHasElevationData(route) ? String(Math.round(routeAscentMeters(route) || 0)) : '—', 'Desnivel (m)', 'mountain']
    ] : route.indoor === true ? [
        [distanceKm != null
            ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(distanceKm)
            : '—', 'Distancia (km)', 'pin'],
        [routeMovingTime(route) > 0 ? routeTimeSummary(routeMovingTime(route)) : '—',
            routeMovingTimeLabel(route, 'Tiempo'), 'clock'],
        [maxSpeedValue, 'km/h máx.', 'speed']
    ] : [
        [distanceKm != null
            ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(distanceKm)
            : '—', 'km', 'pin'],
        [routeHasElevationData(route) ? String(Math.round(routeAscentMeters(route) || 0)) : '—', 'Desnivel (m)', 'mountain'],
        [routeMovingTime(route) > 0 ? routeTimeSummary(routeMovingTime(route)) : '—',
            routeMovingTimeLabel(route, 'Tiempo'), 'clock'],
        [maxSpeedValue, 'km/h máx.', 'speed']
    ];
    metrics.classList.toggle('route-card-metrics-three', compactMetrics || route.indoor === true);
    metricEntries.forEach(([value, label, icon]) => {
        const metric = document.createElement('div');
        metric.className = `route-card-metric route-card-metric-${icon}`;
        const marker = document.createElement('span');
        marker.className = 'route-card-metric-icon';
        marker.setAttribute('aria-hidden', 'true');
        marker.textContent = icon === 'pin' ? '⌁'
            : icon === 'mountain' ? '▲'
                : icon === 'clock' ? '◷'
                    : '◔';
        const strong = document.createElement('strong');
        strong.textContent = value;
        const caption = document.createElement('span');
        caption.textContent = label;
        metric.append(marker, strong, caption);
        metrics.appendChild(metric);
    });

    if (completedVisual) card.classList.add('is-completed-route');
    const overlay = document.createElement('div');
    overlay.className = 'route-card-overlay';
    const dateBadge = document.createElement('span');
    dateBadge.className = 'route-card-date';
    dateBadge.textContent = performedAt
        ? fmtDate(performedAt)
        : route.kind === 'imported' ? 'Importada'
            : routesTab === 'virtual' ? '' : (routeActivityLabel(route) || 'Ruta');
    dateBadge.hidden = routesTab === 'virtual' && !performedAt;
    const statusBadge = document.createElement('span');
    statusBadge.className = `route-card-completed${completedVisual ? '' : trashed ? ' is-trash' : ' is-saved'}`;
    statusBadge.textContent = completedVisual ? '✓ Realizada' : trashed ? 'En papelera' : 'Guardada';
    const overlayTop = document.createElement('div');
    overlayTop.className = 'route-card-overlay-top';
    overlayTop.append(dateBadge, statusBadge);
    const overlayActivity = document.createElement('span');
    overlayActivity.className = 'route-card-activity';
    overlayActivity.textContent = routeActivityLabel(route) || 'Ruta';
    overlay.append(overlayTop);
    if (routesTab !== 'virtual') overlay.appendChild(overlayActivity);
    overlay.appendChild(titleRow);
    cover.appendChild(overlay);
    if (completedVisual) {
        body.append(description, metrics);
    } else {
        body.append(subtitle, description, metrics);
    }
    card.append(cover, body);

    const showFullActions = routesShowAll || routesTab === 'pending';
    const canPublishCommunity = routeCanPublishCommunity(route);
    const canShareGroupRanking = route.kind === 'recorded' && route.indoor !== true;
    if (trashed || showFullActions || routesTab === 'done') {
        const actions = document.createElement('div');
        actions.className = 'route-actions';
        let routeActions = trashed ? [
            ['trash-export', '⬇️ GPX', 'secondary'],
            ['trash-restore', '↩️ Restaurar', ''],
            ['trash-delete', 'Eliminar definitivamente', 'danger']
        ] : showFullActions ? [
            ['follow', 'Seguir', ''],
            ['share', 'Compartir', 'secondary'],
            ['edit-route', '✏️ Cambiar', 'secondary'],
            ['gpx', '⬇️ GPX', 'secondary'],
            ['tcx', '⬇️ TCX', 'secondary'],
            ['del', '🗑️', 'danger']
        ] : routesTab === 'done' ? [
            ['follow', 'Seguir', ''],
            ['community', '🌍 Publicar', 'secondary'],
            ['group-ranking', '🏆 Grupo', 'secondary'],
            ['edit-route', '✏️ Cambiar', 'secondary'],
            ['gpx', '⬇️ GPX', 'secondary'],
            ['tcx', '⬇️ TCX', 'secondary'],
            ['del', '🗑️ Eliminar', 'danger']
        ] : [];
        if (routesTab === 'done') {
            if (!canPublishCommunity) routeActions = routeActions.filter(([action]) => action !== 'community');
            if (!canShareGroupRanking) routeActions = routeActions.filter(([action]) => action !== 'group-ranking');
        }
        if (!routeCanBeFollowed(route)) routeActions = routeActions.filter(([action]) => action !== 'follow');
        if (route.indoor === true) {
            routeActions = routeActions.filter(([action]) => !['share', 'gpx', 'tcx'].includes(action));
        }
        if (!trashed && canPublishCommunity && routesTab !== 'done' && !routeActions.some(([action]) => action === 'community')) {
            routeActions.splice(showFullActions ? 1 : 0, 0, ['community', '🌍 Publicar', 'secondary']);
        }
        if (!trashed && canShareGroupRanking && routesTab !== 'done'
            && !routeActions.some(([action]) => action === 'group-ranking')) {
            const firstEditIndex = routeActions.findIndex(([action]) =>
                ['edit-route', 'gpx', 'del'].includes(action)
            );
            routeActions.splice(firstEditIndex < 0 ? routeActions.length : firstEditIndex, 0,
                ['group-ranking', '🏆 Grupo', 'secondary']);
        }
        routeActions.forEach(([action, label, className]) => {
            const button = document.createElement('button');
            button.className = `btn-small ${className}`;
            button.dataset.act = action;
            button.textContent = label;
            actions.appendChild(button);
        });
        card.appendChild(actions);
    }
    return card;
}

$('routes-show-all').addEventListener('click', () => {
    routesShowAll = !routesShowAll;
    renderSavedRoutes();
});

async function openSavedRouteDetail(route, options = {}) {
    if (route.communityRouteId
        && !requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return false;
    const returnRoutesTab = routesTab;
    try { await DB.loadRoutePhotos(route); }
    catch (error) { console.warn('No se pudieron cargar las fotos de la ruta:', error); }
    if (route.communityRouteId
        && !requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return false;
    const lines = CommunityRouteGeometry.rawSegments(route.points, true);
    if (!lines.length && route.indoor !== true) {
        toast('Esta ruta no contiene un trazado que se pueda mostrar.');
        return false;
    }
    routesDisposePageResources();
    communitySavedRouteDetailOpen = Boolean(route.communityRouteId);
    const creator = routeCreatorName(route);
    const activity = routeActivityLabel(route) || 'No disponible';
    const distanceKm = routeDistanceKm(route);
    const performedAt = routePerformedAt(route);
    const imported = route.kind === 'imported';
    const viewOnly = options.viewOnly === true;
    const distanceFromPositionKm = imported
        && typeof lastLat === 'number' && Number.isFinite(lastLat)
        && typeof lastLon === 'number' && Number.isFinite(lastLon)
        && typeof CommunityRouteGeometry !== 'undefined'
        && typeof CommunityRouteGeometry.distanceToRoute === 'function'
        ? CommunityRouteGeometry.distanceToRoute([lastLat, lastLon], lines) / 1000
        : null;
    const autonomousCommunity = typeof communityAutonomousCommunity === 'function'
        ? communityAutonomousCommunity(route.province)
        : route.province || '';
    const routeAnalysis = typeof statsAnalyzeRoute === 'function' ? statsAnalyzeRoute(route) : null;
    const sensorSamples = Array.isArray(route.sensorSamples) ? route.sensorSamples : [];
    const sensorAverage = key => {
        const limits = {
            heartRateBpm: [1, 250],
            cadenceRpm: [1, 250],
            speedKmh: [0, 100],
            powerWatts: [0, 2500]
        }[key];
        if (!limits) return null;
        const values = sensorSamples
            .filter(sample => sample && Number.isFinite(sample.elapsedSec) && sample.elapsedSec >= 0)
            .map(sample => sample[key])
            .filter(value => Number.isFinite(value) && value >= limits[0] && value <= limits[1]);
        return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    const measuredPower = route.indoor === true ? sensorAverage('powerWatts') : null;
    const estimatedPowerValue = route.indoor === true
        ? Number.isFinite(measuredPower) ? `${Math.round(measuredPower)} W` : 'Sin lecturas'
        : !routeAnalysis
            || routeAnalysis.estimatedPowerConfidence === 'unavailable'
            ? 'No disponible'
            : routeAnalysis.estimatedPowerConfidence === 'low'
                ? 'No fiable (datos insuficientes)'
                : Number.isFinite(routeAnalysis.estimatedAveragePower)
                    ? `≈${Math.round(routeAnalysis.estimatedAveragePower)} W`
                    : 'No disponible';
    const measuredHeartRate = route.indoor === true
        ? sensorAverage('heartRateBpm')
        : null;
    const measuredCadence = route.indoor === true
        ? sensorAverage('cadenceRpm')
        : null;
    const measuredSpeed = route.indoor === true
        ? sensorAverage('speedKmh')
        : null;
    const elevationCorrection = routeElevationCorrection(route);
    const ascentMeters = typeof routeAscentMeters === 'function'
        ? routeAscentMeters(route)
        : Number(route.elevationGain);
    const values = route.indoor === true ? [
        ['Distancia', distanceKm != null ? `${distanceKm.toFixed(1)} km` : 'No disponible'],
        ['Tiempo', routeMovingTime(route) > 0 ? fmtDur(routeMovingTime(route)) : 'No disponible'],
        ['Velocidad media', Number.isFinite(measuredSpeed)
            ? `${measuredSpeed.toFixed(1)} km/h`
            : Number.isFinite(routeAverageSpeed(route))
                ? `${routeAverageSpeed(route).toFixed(1)} km/h`
                : 'No disponible'],
        ['Pulso medio', Number.isFinite(measuredHeartRate)
            ? `${Math.round(measuredHeartRate)} bpm`
            : Number(route.hrAvg) > 0 ? `${Math.round(Number(route.hrAvg))} bpm` : 'No disponible'],
        ['Cadencia media', Number.isFinite(measuredCadence)
            ? `${Math.round(measuredCadence)} rpm` : 'No disponible'],
        ['Potencia media', estimatedPowerValue]
    ] : [
        ...(imported ? [
            ['Distancia desde tu posición', Number.isFinite(distanceFromPositionKm)
                ? `${distanceFromPositionKm.toFixed(1)} km` : 'No disponible'],
            ['Comunidad autónoma', autonomousCommunity || 'No disponible']
        ] : autonomousCommunity ? [['Comunidad autónoma', autonomousCommunity]] : []),
        ['Distancia', distanceKm != null ? `${distanceKm.toFixed(1)} km` : 'No disponible'],
        ...(elevationCorrection ? [
            ['Desnivel positivo (MDT05)', `+${elevationCorrection.ascentM} m`],
            ['Desnivel negativo (MDT05)', `-${elevationCorrection.descentM} m`]
        ] : [
            ['Desnivel', routeHasElevationData(route) && Number.isFinite(ascentMeters)
                ? `+${Math.round(ascentMeters)} m` : 'No disponible']
        ]),
        [routeMovingTimeLabel(route, 'Tiempo en movimiento'),
            routeMovingTime(route) > 0 ? fmtDur(routeMovingTime(route)) : 'No disponible'],
        ['Velocidad media', Number.isFinite(measuredSpeed)
            ? `${measuredSpeed.toFixed(1)} km/h`
            : Number.isFinite(routeAverageSpeed(route))
                ? `${routeAverageSpeed(route).toFixed(1)} km/h`
                : 'No disponible'],
        ['Velocidad máxima', routeAnalysis && Number.isFinite(routeAnalysis.maxSpeed)
            ? `${routeAnalysis.maxSpeed.toFixed(1)} km/h` : 'No disponible'],
        [route.indoor === true ? 'Potencia media (sensor)' : 'Potencia media estimada', estimatedPowerValue],
        ...(route.indoor === true
            ? [['Cadencia media (sensor)', Number.isFinite(measuredCadence)
                ? `${Math.round(measuredCadence)} rpm` : 'No disponible']]
            : []),
        ['Actividad', activity],
        ...(route.kind !== 'imported' ? [['Frecuencia cardiaca media',
            Number.isFinite(measuredHeartRate)
                ? `${Math.round(measuredHeartRate)} bpm`
                : routeAnalysis && Number.isFinite(routeAnalysis.averageHr)
                ? `${Math.round(routeAnalysis.averageHr)} bpm`
                : Number(route.hrAvg) > 0 ? `${Math.round(Number(route.hrAvg))} bpm` : 'No disponible']] : []),
        [route.kind === 'imported' ? 'Importada por' : 'Realizada por', creator],
        ['Fecha de realización', performedAt ? fmtDate(performedAt) : 'No disponible']
    ];
    if (route.indoor !== true && route.description) values.push(['Descripción', route.description]);
    const heartRateZones = route.indoor !== true && route.kind !== 'imported' && routeAnalysis
        ? {
            zones: typeof STATS_HR_ZONES !== 'undefined' && Array.isArray(routeAnalysis.zoneSeconds)
                ? STATS_HR_ZONES.map((zone, index) => ({
                    ...zone,
                    seconds: routeAnalysis.zoneSeconds[index]
                }))
                : [],
            measuredSeconds: routeAnalysis.zoneMeasuredSeconds,
            heartRateMax: typeof statsHeartRateMax === 'number' ? statsHeartRateMax : null
        }
        : null;
    openCommunityDetail({
        title: route.indoor === true
            ? routeNameWithoutActivity(route) || (performedAt ? fmtDate(performedAt) : 'Entreno')
            : route.name,
        distanceKm,
        movingTimeSec: routeMovingTime(route),
        elevationGain: route.elevationGain,
        indoor: route.indoor === true,
        sensorSamples: Array.isArray(route.sensorSamples) ? route.sensorSamples : []
    }, lines, {
        viewOnly,
        returnOnTap: !viewOnly,
        backLabel: options.backLabel || 'Volver a mis rutas',
        onBack: options.onBack || (() => {
            closeCommunityDialog();
            if (currentPage !== 3) goToPage(3);
            setRoutesTab(returnRoutesTab);
        }),
        pois: Array.isArray(route.pois) ? route.pois : [],
        heartRateZones,
        onFollow: route.indoor === true ? null : () => {
            closeCommunityDialog();
            followRoute(route);
        },
        values,
        actions: viewOnly || route.indoor === true ? [] : [
            ['Compartir', () => shareSavedRoute(route)]
        ]
    });
    return true;
}

routesFillActivityFilter($('route-activity-filter'));
$('route-activity-filter').addEventListener('change', renderSavedRoutes);
$('route-sort-filter').addEventListener('change', () => {
    if (routesTab === 'done' || routesTab === 'pending') routeSortByTab[routesTab] = $('route-sort-filter').value;
    renderSavedRoutes();
});

$('btn-import-route').addEventListener('click', async () => {
    if (!requireSignedIn('Inicia sesión o crea una cuenta para importar una ruta.')) return;
    const input = $('route-file-input');
    const file = input.files[0];
    if (!file) { toast('Elige primero un archivo GPX, KML o GeoJSON.'); return; }
    const maxFileSize = 10 * 1024 * 1024;
    if (file.size > maxFileSize) {
        toast('El archivo supera el límite de importación de 10 MB.', 6000);
        return;
    }
    let route;
    try {
        const parsed = /\.fit$/i.test(file.name)
            ? await parseFitTrack(await file.arrayBuffer())
            : await parseTrackInWorker(await file.text(), file.name);
        const base = (parsed.name || file.name.replace(/\.[^.]+$/, '') || 'Track importado').trim();
        route = buildImportedRoute(parsed, `${routeActivityPrefix('mtb')}${base}`);
        route.activityType = 'mtb';
    } catch (e) {
        console.warn('No se pudo importar el track:', e);
        toast(`No se pudo importar el track: ${e.message || e}`);
        return;
    }
    if (!requireSignedIn('Inicia sesión o crea una cuenta para importar una ruta.')) return;
    route.accountOwnerIdentity = Cloud.localAccountIdentity;
    route.localDataScope = 'account';
    if (await saveRoute(route)) {
        input.value = '';
        toast('Track importado y almacenado.');
    }
});

$('saved-routes-list').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const id = Number(btn.closest('.route-item').dataset.id);
    const inTrash = routesTab === 'trash';
    const r = (inTrash ? trashedRoutes : savedRoutes).find(x => x.id === id);
    if (!r) return;
    if (inTrash) {
        if (btn.dataset.act === 'trash-export') {
            await exportSavedRouteGpx(r);
        } else if (btn.dataset.act === 'trash-restore') {
            try {
                const restored = await DB.restoreTrashedRoute(id);
                if (!restored) return;
                trashedRoutes = trashedRoutes.filter(route => route.id !== id);
                savedRoutes.push(restored);
                savedRoutes.sort((a, b) => b.id - a.id);
                if (typeof garageRoutesChanged === 'function' && !garageRoutesChanged(savedRoutes)) {
                    toast('La ruta se restauró, pero no se pudo actualizar el mantenimiento preventivo.', 6000);
                }
                renderSavedRoutes();
                refreshStats();
                syncRoutes();
            } catch (error) {
                console.warn('No se pudo restaurar la ruta:', error);
                toast(`No se pudo restaurar la ruta: ${error.message}`);
            }
        } else if (btn.dataset.act === 'trash-delete') {
            const ok = await modal({ message: `¿Eliminar definitivamente «${r.name}» y sus fotos? Esta acción no se puede deshacer.`, ok: 'Eliminar definitivamente' });
            if (!ok) return;
            try {
                await DB.deleteRoute(id, null, null);
                trashedRoutes = trashedRoutes.filter(route => route.id !== id);
                renderSavedRoutes();
            } catch (error) {
                console.warn('No se pudo eliminar definitivamente la ruta:', error);
                toast(`No se pudo eliminar la ruta: ${error.message}`);
            }
        }
        return;
    }
    if (r.communityRouteId
        && !requireSignedIn('Inicia sesión o crea una cuenta para acceder a rutas comunitarias.')) return;

    if (btn.dataset.act === 'follow') {
        followRoute(r);
        // Las fotos de los POI son accesorias; no deben retrasar la vuelta al mapa.
        DB.loadRoutePhotos(r).then(() => {
            if (!followedRoute || followedRoute.id !== r.id) return;
            followedRoute.pois = Array.isArray(r.pois) ? r.pois : [];
            showRoutePoisOnMap([...(isRecording ? recordingPois : []), ...followedRoute.pois]);
        }).catch(error => console.warn('No se pudieron cargar las fotos de la ruta:', error));
    } else if (btn.dataset.act === 'edit-details') {
        await editRouteDetails(r);
    } else if (btn.dataset.act === 'share') {
        await shareSavedRoute(r);
    } else if (btn.dataset.act === 'edit-route') {
        await editSavedRoute(r);
    } else if (btn.dataset.act === 'gpx') {
        await exportSavedRouteGpx(r);
    } else if (btn.dataset.act === 'tcx') {
        await exportSavedRouteTcx(r);
    } else if (btn.dataset.act === 'community') {
        try { await DB.loadRoutePhotos(r); }
        catch (error) { console.warn('No se pudieron cargar las fotos de la ruta:', error); }
        openCommunityPublish(r);
    } else if (btn.dataset.act === 'group-ranking') {
        await shareRouteToGroupRanking(r, btn);
    } else if (btn.dataset.act === 'del') {
        const trashUntil = new Date(Date.now() + ROUTE_TRASH_RETENTION_MS).toLocaleDateString('es-ES');
        const remoteDeleteNotice = r.remoteId
            ? ' Si está sincronizada, también se solicitará borrar la copia del servidor al sincronizar.'
            : '';
        const ok = await modal({
            title: 'Mover a la papelera',
            message: `«${r.name}» se conservará en la papelera durante 30 días, hasta el ${trashUntil}. Podrás restaurarla desde la pestaña Papelera. Después se eliminarán definitivamente la ruta y sus fotos de este dispositivo.${remoteDeleteNotice}`,
            ok: 'Mover a papelera'
        });
        if (!ok) return;
        const ownerId = r.kind === 'recorded' ? (r.groupRankingOwnerId || Cloud.uid) : '';
        const rankingServer = r.groupRankingServer || Cloud.server;
        const clientId = Number(r.id);
        const rankingDelete = ownerId && rankingServer && Number.isSafeInteger(clientId) && clientId > 0
            ? { ownerId, server: rankingServer, clientId }
            : null;
        try {
            const remoteServer = r.remoteServer || Cloud.server;
            const moved = await DB.moveRouteToTrash(id, {
                remoteId: r.remoteId,
                server: remoteServer,
                ownerId: r.remoteOwnerId || (remoteServer === Cloud.server ? Cloud.uid : '')
            }, rankingDelete, { reason: 'user-deleted', queueRemoteDelete: Boolean(r.remoteId) });
            if (moved === false) throw new Error('La ruta ya no está disponible en el almacenamiento local.');
        } catch (err) {
            if (err && err.message === 'remote-delete-metadata-missing') {
                toast('No se puede mover esta ruta a la papelera porque faltan el servidor o la cuenta de origen del borrado remoto.');
            } else {
                console.warn('No se pudo mover la ruta a la papelera:', err);
                const detail = err && (err.message || err.name);
                toast(`No se pudo mover la ruta a la papelera${detail ? ` (${detail})` : ''}.`, 6000);
            }
            return;
        }
        savedRoutes = savedRoutes.filter(x => x.id !== id);
        let deleteNotice = 'Ruta movida a la papelera. Puedes restaurarla durante 30 días.';
        try { await refreshRouteTrash(); }
        catch (err) {
            console.warn('La ruta se movió a la papelera, pero no se pudo actualizar su contador:', err);
            deleteNotice = 'La ruta se movió a la papelera, pero no se pudo actualizar su contador.';
        }
        if (typeof garageRoutesChanged === 'function' && !garageRoutesChanged(savedRoutes)) {
            deleteNotice += ' No se pudo actualizar el mantenimiento preventivo.';
        }
        if (followedRoute && followedRoute.id === id) unfollowRoute();
        renderSavedRoutes();
        refreshStats();
        if (rankingDelete) await syncPendingGroupRankingDeletes();
        syncRoutes();
        toast(deleteNotice, 6000);
    }
});

// ============================================================
