const ROUTE_FULL_AUDIT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ROUTE_SYNC_CURSOR_OVERLAP_MS = 5000;
const ROUTE_TRACK_MAX_BYTES = 26214400;
function routeBelongsToGarageAccount(route, server, uid) {
    if (route.localDataScope === 'device') return false;
    const owner = route.accountOwnerIdentity || route.garageOwnerIdentity || (route.remoteOwnerId && route.remoteServer
        ? JSON.stringify([route.remoteServer, route.remoteOwnerId]) : '');
    return Boolean(owner) && owner === JSON.stringify([server, uid]);
}

function cloudSyncStorageKey(name, server = Cloud.server, uid = Cloud.uid) {
    return `mtb_pro_${name}_${encodeURIComponent(server)}_${uid}`;
}

async function fetchRemoteRoutes(fullAudit, cursor, api = cloudApi, isCurrent = () => true, server = Cloud.server, uid = Cloud.uid) {
    const unsupportedKey = cloudSyncStorageKey('routes_incremental_unsupported', server, uid);
    const fetchPages = async (sort, filter = '') => {
        const remote = [];
        for (let page = 1; ; page++) {
            const result = await api(`/api/collections/routes/records?page=${page}&perPage=200&sort=${sort}${filter}`);
            if (!isCurrent()) return null;
            remote.push(...result.items);
            if (page >= result.totalPages) break;
        }
        return remote;
    };
    if (fullAudit || localStorage.getItem(unsupportedKey) === '1') {
        const records = await fetchPages('clientId');
        return isCurrent() ? { records, fullAudit: true } : null;
    }
    let since = '';
    if (cursor) {
        const cursorMs = Date.parse(cursor);
        if (Number.isFinite(cursorMs)) since = new Date(Math.max(0, cursorMs - ROUTE_SYNC_CURSOR_OVERLAP_MS)).toISOString();
    }
    const filter = since ? `&filter=${encodeURIComponent(`updated >= "${since}"`)}` : '';
    try {
        const records = await fetchPages('updated,clientId', filter);
        return isCurrent() ? { records, fullAudit: false } : null;
    } catch (error) {
        if (!isCurrent()) return null;
        if (error.status !== 400) throw error;
        // Algunas instalaciones antiguas no tienen el campo updated en routes.
        // Reconciliar todo mantiene la sincronización funcional sin cambiar el esquema del servidor.
        const remote = await fetchPages('clientId');
        if (!isCurrent()) return null;
        localStorage.setItem(unsupportedKey, '1');
        console.warn('La colección routes no admite sincronización incremental; se usará reconciliación completa.', error);
        return { records: remote, fullAudit: true };
    }
}

function newestRemoteUpdate(records, fallbackMs) {
    const latest = records.reduce((value, record) => {
        const updated = Date.parse(record.updated || record.created || '');
        return Number.isFinite(updated) ? Math.max(value, updated) : value;
    }, 0);
    return new Date(Math.max(0, (latest || fallbackMs) - ROUTE_SYNC_CURSOR_OVERLAP_MS)).toISOString();
}
function normalizeRemoteTrack(raw) {
    let value = raw;
    for (let depth = 0; depth < 3 && typeof value === 'string'; depth++) {
        try { value = JSON.parse(value); }
        catch (_) { return null; }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)
        && value.format === 2 && value.indoor === true
        && Array.isArray(value.points) && value.points.length === 0) return [];

    let geoJson = false;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (value.type === 'Feature') value = value.geometry;
        else if (value.type === 'FeatureCollection') {
            geoJson = true;
            value = (Array.isArray(value.features) ? value.features : [])
                .map(feature => feature && feature.geometry)
                .filter(geometry => geometry && ['LineString', 'MultiLineString'].includes(geometry.type))
                .map(geometry => geometry.coordinates);
        }
        if (value && !Array.isArray(value) && ['LineString', 'MultiLineString'].includes(value.type)) {
            geoJson = true;
            value = value.coordinates;
        } else if (value && !Array.isArray(value)) {
            value = value.points ?? value.trackPoints ?? value.routePoints ?? value.coords ??
                value.segments ?? value.lines ?? value.track ?? value.coordinates ?? value.data;
        }
    }

    const isCoordinate = value => (typeof value === 'number' && Number.isFinite(value))
        || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
    const pointFrom = (item, reverseCoordinates) => {
        let point;
        if (Array.isArray(item) && item.length >= 2 && isCoordinate(item[0]) && isCoordinate(item[1])) {
            point = reverseCoordinates
                ? [Number(item[1]), Number(item[0]), ...item.slice(2)]
                : [Number(item[0]), Number(item[1]), ...item.slice(2)];
        } else if (item && typeof item === 'object') {
            const rawLat = item.lat ?? item.latitude;
            const rawLng = item.lng ?? item.lon ?? item.longitude;
            if (!isCoordinate(rawLat) || !isCoordinate(rawLng)) return null;
            const lat = Number(rawLat);
            const lng = Number(rawLng);
            point = [lat, lng, item.altitude ?? item.alt ?? null, item.time ?? null, item.hr ?? null];
        } else return null;
        if (Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180) return null;
        while (point.length < 6) point.push(null);
        return point;
    };

    const points = [];
    const appendSegment = (segment, reverseCoordinates, startsNewSegment = false) => {
        if (!Array.isArray(segment) || !segment.length) return false;
        const parsed = [];
        let breakBeforeNext = startsNewSegment && points.length > 0;
        for (const item of segment) {
            if (item === null) {
                if (points.length || parsed.length) breakBeforeNext = true;
                continue;
            }
            const point = pointFrom(item, reverseCoordinates);
            if (!point) return false;
            if (breakBeforeNext && (points.length || parsed.length)) point[5] = 1;
            parsed.push(point);
            breakBeforeNext = false;
        }
        if (!parsed.length) return false;
        points.push(...parsed);
        return true;
    };
    const visit = (items, reverseCoordinates = geoJson) => {
        if (!Array.isArray(items) || !items.length) return false;
        if (pointFrom(items[0], reverseCoordinates)) return appendSegment(items, reverseCoordinates, false);
        let added = false;
        for (const segment of items) {
            const before = points.length;
            if (Array.isArray(segment) && pointFrom(segment[0], reverseCoordinates)) {
                added = appendSegment(segment, reverseCoordinates, before > 0) || added;
            } else {
                added = visit(segment, reverseCoordinates) || added;
                if (points.length > before && before > 0) points[before][5] = 1;
            }
        }
        return added;
    };

    visit(value);
    return points.length >= 2 ? points : null;
}
function getRouteNickname() {
    return String(Cloud.nickname || '').trim().slice(0, ROUTE_NICKNAME_LIMIT);
}
function routeDataFromSync(trackData) {
    const points = normalizeRemoteTrack(trackData);
    if (!points) return null;
    const hasPrivateMetadata = Boolean(trackData && !Array.isArray(trackData)
        && trackData.format === 2);
    return {
        points,
        hasPrivateMetadata,
        activityType: hasPrivateMetadata && typeof ACTIVITY_TYPES !== 'undefined'
            && Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, trackData.activityType)
            ? trackData.activityType
            : null,
        indoor: hasPrivateMetadata && trackData.indoor === true,
        endedAt: hasPrivateMetadata && typeof trackData.endedAt === 'string'
            && Number.isFinite(Date.parse(trackData.endedAt)) ? trackData.endedAt : null,
        timeStats: hasPrivateMetadata && trackData.timeStats && ['movingMs', 'stoppedMs', 'unknownMs'].every(key =>
            Number.isFinite(trackData.timeStats[key]) && trackData.timeStats[key] >= 0)
            ? trackData.timeStats : null,
        garageBikeId: hasPrivateMetadata && typeof trackData.garageBikeId === 'string'
            ? trackData.garageBikeId.slice(0, 80) : null,
        garageOwnerIdentity: hasPrivateMetadata && typeof trackData.garageOwnerIdentity === 'string'
            ? trackData.garageOwnerIdentity.slice(0, 1000) : null,
        description: hasPrivateMetadata ? String(trackData.description || '').slice(0, 500) : null,
        pois: hasPrivateMetadata ? routePoisFromSync(trackData.pois) : null,
        elevationCorrection: hasPrivateMetadata
            && typeof MTBElevationCorrection !== 'undefined'
            ? MTBElevationCorrection.normalizeCorrection(trackData.elevationCorrection)
            : null
    };
}
async function putLocal(r, options) { await DB.put(r, options); }

async function routeForm(r) {
    const route = r && typeof r === 'object' ? r : {};
    if (typeof DB !== 'undefined' && typeof DB.loadRoutePhotos === 'function') {
        await DB.loadRoutePhotos(route);
    }
    const points = Array.isArray(route.points) ? route.points : [];
    const pois = await routePoisForSync(Array.isArray(route.pois) ? route.pois : []);
    const activityType = typeof ACTIVITY_TYPES !== 'undefined'
        && Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, route.activityType)
        ? route.activityType
        : activityTypeFromName(route.name);
    const elevationCorrection = typeof MTBElevationCorrection !== 'undefined'
        ? MTBElevationCorrection.normalizeCorrection(route.elevationCorrection)
        : null;
    const trackBlob = new Blob([JSON.stringify({
        format: 2,
        activityType,
        indoor: route.indoor === true,
        endedAt: route.endedAt || null,
        timeStats: route.timeStats || null,
        garageBikeId: String(route.garageBikeId || 'default').slice(0, 80),
        garageOwnerIdentity: String(route.garageOwnerIdentity || '').slice(0, 1000),
        points,
        description: String(route.description || '').slice(0, 500),
        pois,
        ...(elevationCorrection ? { elevationCorrection } : {})
    })], { type: 'application/json' });
    if (trackBlob.size > ROUTE_TRACK_MAX_BYTES) {
        throw new Error('El track supera el límite de 25 MiB de sincronización. Sigue guardado en este teléfono; exporta o reduce la ruta antes de volver a sincronizar.');
    }

    const fd = new FormData();
    fd.append('owner', Cloud.uid);
    fd.append('clientId', String(route.id ?? Date.now()));
    fd.append('name', String(route.name ?? 'Ruta sin nombre'));
    if (route.createdBy) fd.append('createdBy', String(route.createdBy).slice(0, ROUTE_NICKNAME_LIMIT));
    fd.append('kind', route.kind || 'recorded');
    if (activityType) fd.append('activityType', activityType);
    fd.append('startedAt', route.startedAt || new Date().toISOString());
    fd.append('movingTimeSec', String(route.movingTimeSec || 0));
    fd.append('distanceKm', String(route.distanceKm || 0));
    fd.append('elevationGain', String(route.elevationGain || 0));
    fd.append('hrAvg', String(route.hrAvg ?? 0));
    fd.append('track', trackBlob, 'track.json');
    return fd;
}

async function flushPendingDeletes({
    server, uid, isCurrentSync, syncCloudApi, noteSyncFailure,
    noteSyncWarning = message => console.warn(message)
}) {
    let pendingDeletes = [];
    try {
        pendingDeletes = (await DB.kvGet('pendingDeletes')) || [];
        if (!isCurrentSync()) return null;
    } catch (error) {
        if (!isCurrentSync()) return null;
        noteSyncFailure(`No se pudo leer la cola de borrados: ${error.message}`);
        console.warn('No se pudo leer la cola de borrados:', error);
        return null;
    }

    const remaining = [];
    const activeDeleteIds = new Set();
    const authorizedLocalDeleteIds = new Set();
    let hasUnboundLegacyDelete = false;
    for (const pendingDelete of pendingDeletes) {
        if (!isCurrentSync()) return null;
        if (!pendingDelete || typeof pendingDelete !== 'object'
            || typeof pendingDelete.remoteId !== 'string' || !pendingDelete.remoteId
            || typeof pendingDelete.server !== 'string' || !pendingDelete.server
            || typeof pendingDelete.ownerId !== 'string' || !pendingDelete.ownerId) {
            remaining.push(pendingDelete);
            hasUnboundLegacyDelete = true;
            if (pendingDelete && typeof pendingDelete.remoteId === 'string' && pendingDelete.remoteId) {
                activeDeleteIds.add(pendingDelete.remoteId);
            } else if (typeof pendingDelete === 'string' && pendingDelete) {
                activeDeleteIds.add(pendingDelete);
            }
            continue;
        }
        if (pendingDelete.server !== server || pendingDelete.ownerId !== uid) {
            remaining.push(pendingDelete);
            continue;
        }
        const remoteId = pendingDelete.remoteId;
        activeDeleteIds.add(remoteId);
        authorizedLocalDeleteIds.add(remoteId);
        try {
            await syncCloudApi(`/api/collections/routes/records/${encodeURIComponent(remoteId)}`, 'DELETE');
        } catch (error) {
            if (!isCurrentSync()) return null;
            if (error.status !== 404) {
                remaining.push(pendingDelete);
                noteSyncFailure(`No se pudo borrar una ruta del servidor: ${error.message}`, error);
                console.warn(`No se pudo borrar la ruta remota ${remoteId}:`, error);
            }
        }
        if (!isCurrentSync()) return null;
    }

    if (hasUnboundLegacyDelete) {
        noteSyncWarning('Hay eliminaciones pendientes antiguas sin servidor o cuenta de origen; se conservan sin enviarlas por seguridad.');
    }

    if (!isCurrentSync()) return null;
    try {
        const deletionKey = entry => entry && typeof entry.remoteId === 'string'
            && typeof entry.server === 'string' && typeof entry.ownerId === 'string'
            ? JSON.stringify([entry.remoteId, entry.server, entry.ownerId])
            : null;
        const originalKeys = new Set(pendingDeletes
            .filter(entry => entry && entry.server === server && entry.ownerId === uid)
            .map(deletionKey)
            .filter(Boolean));
        const remainingKeys = new Set(remaining.map(deletionKey).filter(Boolean));
        await DB.kvUpdate('pendingDeletes', currentValue => {
            const current = Array.isArray(currentValue) ? currentValue : [];
            return current.filter(entry => {
                const key = deletionKey(entry);
                return !key || !originalKeys.has(key) || remainingKeys.has(key);
            });
        });
        if (!isCurrentSync()) return null;
    } catch (error) {
        if (!isCurrentSync()) return null;
        noteSyncFailure(`No se pudo guardar la cola de borrados: ${error.message}`);
        console.warn('No se pudo guardar la cola de borrados:', error);
    }
    return {
        skipRemoteIds: activeDeleteIds,
        authorizedLocalDeleteIds
    };
}

async function syncLocalRoutes(context) {
    const {
        savedRoutes, skipRemoteIds, fullAudit, pendingRemoteByClient,
        authorizedLocalDeleteIds, retryServer, retryUid, nickname, byClient,
        byRemoteId, blockedIds, rankingDeletionFor, isCurrentSync, syncCloudApi,
        syncRouteRanking, hasPendingGroupRanking, downloadRouteData,
        noteSyncFailure, onGarageUsageChanged, onRouteDeleted
    } = context;
    let pushed = 0;

    for (const r of [...savedRoutes]) {
        if (!isCurrentSync()) return;
        if (blockedIds.has(r.id)) continue;
        if (!routeBelongsToGarageAccount(r, retryServer, retryUid)) continue;
        const previousCreator = r.createdBy || '';
        const previousRemoteServer = r.remoteServer || '';
        let pendingDeletionCleared = false;
        r.createdBy = nickname;
        const found = byClient.get(r.id);
        const remoteRecord = r.remoteId && (!r.remoteServer || r.remoteServer === retryServer)
            && !skipRemoteIds.has(r.remoteId)
            ? byRemoteId.get(r.remoteId)
            : null;
        const matched = remoteRecord || (found && !skipRemoteIds.has(found.id) ? found : null)
            || (!fullAudit ? pendingRemoteByClient.get(Number(r.id)) : null);

        let remoteIdOnCurrentServer = Boolean(r.remoteId
            && (r.remoteServer === retryServer || (!r.remoteServer && remoteRecord)));
        if (r.remoteId && !r.remoteServer && !matched) {
            noteSyncFailure(`No se puede reconciliar «${r.name || 'ruta'}»: no se conoce el servidor de origen de su identificador remoto.`);
            blockedIds.add(r.id);
            continue;
        }
        if (r.remoteDeletionPending
            && (r.remoteDeletionPending.server !== retryServer || matched)) {
            delete r.remoteDeletionPending;
            pendingDeletionCleared = true;
        }
        if (remoteIdOnCurrentServer && authorizedLocalDeleteIds.has(r.remoteId)) {
            try {
                const rankingDelete = rankingDeletionFor(r);
                if (!isCurrentSync()) return;
                await DB.deleteRoute(r.id, null, rankingDelete);
                onRouteDeleted(r.id);
                onGarageUsageChanged();
                if (!isCurrentSync()) {
                    renderSavedRoutes();
                    refreshStats();
                    return;
                }
                if (rankingDelete) {
                    if (!isCurrentSync()) return;
                    await syncPendingGroupRankingDeletes({
                        server: retryServer,
                        uid: retryUid,
                        api: syncCloudApi,
                        isCurrent: isCurrentSync
                    });
                    if (!isCurrentSync()) return;
                }
            } catch (e) {
                if (!isCurrentSync()) return;
                blockedIds.add(r.id);
                noteSyncFailure(`No se pudo aplicar el cambio remoto a «${r.name || 'ruta'}»: ${e.message}`);
                console.warn(`No se pudo aplicar el borrado remoto de la ruta ${r.id}:`, e);
            }
            continue;
        }

        if (matched && !r.dirty) {
            const remoteIdChanged = r.remoteId !== matched.id;
            const previousRemoteOwnerId = r.remoteOwnerId || '';
            r.remoteId = matched.id;
            r.remoteServer = retryServer;
            r.remoteOwnerId = retryUid;
            const remoteName = matched.name || r.name;
            const localActivity = Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, r.activityType)
                ? r.activityType
                : null;
            let remoteActivity = (Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, matched.activityType)
                ? matched.activityType
                : null) || activityTypeFromName(remoteName) || localActivity || 'mtb';
            let remoteIndoor = r.indoor === true;
            const remoteCreator = nickname;
            let remoteTrackChanged = false;
            let replacePhotos = false;
            let uploadLocalMetadata = false;
            const remoteUpdated = String(matched.updated || matched.created || 'unknown');
            if (matched.track && (!r.remoteUpdated || remoteUpdated !== r.remoteUpdated)) {
                try {
                    const routeData = await downloadRouteData(matched);
                    if (!isCurrentSync()) return;
                    if (!routeData) return;
                    if (r.dirty) {
                        r.syncConflict = {
                            remoteUpdated,
                            detectedAt: Date.now()
                        };
                        try { await putLocal(r); }
                        catch (error) {
                            if (!isCurrentSync()) return;
                            noteSyncFailure(`No se pudo guardar el conflicto de «${r.name || 'ruta'}» en este teléfono: ${error.message}`, error);
                        }
                        noteSyncFailure(`«${r.name || 'ruta'}» cambió localmente durante la sincronización; conservé sus cambios y no apliqué la versión remota.`);
                        blockedIds.add(r.id);
                        continue;
                    }
                    r.points = routeData.points;
                    if (!Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, matched.activityType)
                        && Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, routeData.activityType)) {
                        remoteActivity = routeData.activityType;
                    }
                    if (routeData.elevationCorrection) {
                        r.elevationCorrection = routeData.elevationCorrection;
                    } else {
                        delete r.elevationCorrection;
                    }
                    if (routeData.hasPrivateMetadata) {
                        remoteIndoor = routeData.indoor === true;
                        r.endedAt = routeData.endedAt;
                        r.timeStats = routeData.timeStats;
                        if ((routeData.garageBikeId !== null && routeData.garageBikeId !== undefined && (r.garageBikeId || 'default') !== routeData.garageBikeId)
                            || (routeData.garageOwnerIdentity !== null && routeData.garageOwnerIdentity !== undefined && (r.garageOwnerIdentity || '') !== routeData.garageOwnerIdentity)) {
                            if (routeData.garageBikeId != null) r.garageBikeId = routeData.garageBikeId;
                            if (routeData.garageOwnerIdentity != null) r.garageOwnerIdentity = routeData.garageOwnerIdentity;
                            onGarageUsageChanged();
                        }
                        r.description = routeData.description;
                        r.pois = routeData.pois;
                        replacePhotos = true;
                    } else if (r.description || (Array.isArray(r.pois) && r.pois.length > 0)) {
                        uploadLocalMetadata = true;
                        r.dirty = true;
                    }
                    r.remoteUpdated = remoteUpdated;
                    delete r.syncConflict;
                    remoteTrackChanged = true;
                } catch (e) {
                    if (!isCurrentSync()) return;
                    blockedIds.add(r.id);
                    noteSyncFailure(`No se pudo actualizar «${r.name || 'ruta'}» desde el servidor: ${e.message}`, e);
                    console.warn(`No se pudo descargar la actualización remota de la ruta ${r.id}:`, e);
                    continue;
                }
            }
            if (remoteCreator && matched.createdBy !== remoteCreator) {
                try {
                    await syncCloudApi(`/api/collections/routes/records/${r.remoteId}`, 'PATCH', { createdBy: remoteCreator });
                    if (!isCurrentSync()) return;
                    matched.createdBy = remoteCreator;
                } catch (e) {
                    if (!isCurrentSync()) return;
                    noteSyncFailure(`No se pudo actualizar el apodo de «${r.name || 'ruta'}»: ${e.message}`, e);
                    console.warn(`No se pudo actualizar el apodo de la ruta ${r.id}:`, e);
                }
            }
            const changed = remoteIdChanged || previousRemoteServer !== retryServer
                || previousRemoteOwnerId !== retryUid
                || r.name !== remoteName || r.activityType !== remoteActivity
                || previousCreator !== remoteCreator || remoteTrackChanged || pendingDeletionCleared
                || (r.indoor === true) !== remoteIndoor;
            r.name = remoteName;
            r.activityType = remoteActivity;
            if (remoteIndoor) r.indoor = true;
            else delete r.indoor;
            if (remoteCreator) r.createdBy = remoteCreator;
            r.dirty = r.dirty === true || uploadLocalMetadata;
            if (changed) {
                if (!isCurrentSync()) return;
                try { await putLocal(r, { replacePhotos }); }
                catch (e) {
                    if (!isCurrentSync()) return;
                    blockedIds.add(r.id);
                    noteSyncFailure(`No se pudo guardar «${r.name || 'ruta'}» en este teléfono: ${e.message}`);
                    console.warn(`No se pudo actualizar localmente la ruta ${r.id}:`, e);
                }
                if (!isCurrentSync()) return;
            }
            if (!blockedIds.has(r.id) && Cloud.groupCode && hasPendingGroupRanking(r)) {
                await syncRouteRanking(r);
                if (!isCurrentSync()) return;
            }
            if (!uploadLocalMetadata) continue;
        }
        if (blockedIds.has(r.id)) continue;
        if (matched) {
            r.remoteId = matched.id;
            r.remoteServer = retryServer;
            r.remoteOwnerId = retryUid;
            remoteIdOnCurrentServer = true;
        }
        if (matched && r.dirty) {
            const matchedVersion = String(matched.updated || matched.created || 'unknown');
            const baselineVersion = String(r.remoteUpdated || '');
            const hasVersionConflict = !baselineVersion || baselineVersion === 'unknown'
                || matchedVersion === 'unknown' || matchedVersion !== baselineVersion;
            if (hasVersionConflict) {
                let overwriteConfirmed = false;
                if (context.manual) {
                    overwriteConfirmed = await modal({
                        message: `«${r.name || 'Ruta'}» ha cambiado en este dispositivo y también en el servidor. Si reemplazas la versión del servidor, sus cambios se perderán. Si cancelas, se conservarán ambas versiones sin sincronizar.`,
                        ok: 'Reemplazar versión del servidor',
                        cancel: 'Conservar ambas'
                    });
                }
                if (overwriteConfirmed) {
                    try {
                        const latest = await syncCloudApi(
                            `/api/collections/routes/records/${encodeURIComponent(matched.id)}`
                        );
                        if (!isCurrentSync()) return;
                        const latestVersion = String(latest.updated || latest.created || 'unknown');
                        if (latestVersion === matchedVersion) {
                            r.remoteUpdated = latestVersion;
                            delete r.syncConflict;
                        } else {
                            r.syncConflict = {
                                remoteUpdated: latestVersion,
                                detectedAt: Date.now()
                            };
                        }
                    } catch (error) {
                        if (!isCurrentSync()) return;
                        noteSyncFailure(`No se pudo comprobar la versión actual de «${r.name || 'ruta'}»: ${error.message}`, error);
                        blockedIds.add(r.id);
                        continue;
                    }
                    if (r.syncConflict) {
                        try { await putLocal(r); }
                        catch (error) {
                            if (!isCurrentSync()) return;
                            noteSyncFailure(`No se pudo guardar el conflicto de «${r.name || 'ruta'}» en este teléfono: ${error.message}`, error);
                        }
                        noteSyncFailure(`«${r.name || 'ruta'}» volvió a cambiar en el servidor; conserva ambas versiones y vuelve a revisarlas.`);
                        blockedIds.add(r.id);
                        continue;
                    }
                } else {
                    r.syncConflict = {
                        remoteUpdated: matchedVersion,
                        detectedAt: Date.now()
                    };
                    try { await putLocal(r); }
                    catch (error) {
                        if (!isCurrentSync()) return;
                        noteSyncFailure(`No se pudo guardar el conflicto de «${r.name || 'ruta'}» en este teléfono: ${error.message}`, error);
                    }
                    noteSyncFailure(`«${r.name || 'ruta'}» cambió en ambos dispositivos; conservé la versión local y no sobrescribí el servidor.`);
                    blockedIds.add(r.id);
                    continue;
                }
            } else {
                delete r.syncConflict;
            }
        }
        if (remoteIdOnCurrentServer && !r.dirty) {
            if (pendingDeletionCleared) {
                try { await putLocal(r); }
                catch (error) {
                    noteSyncFailure(`No se pudo actualizar «${r.name || 'ruta'}» en este móvil: ${error.message}`, error);
                    console.warn(`No se pudo actualizar la ruta local ${r.id}:`, error);
                    blockedIds.add(r.id);
                    continue;
                }
            }
            if (Cloud.groupCode && hasPendingGroupRanking(r)) {
                await syncRouteRanking(r);
                if (!isCurrentSync()) return;
            }
            continue;
        }
        try {
            const form = await routeForm(r);
            const rec = remoteIdOnCurrentServer
                ? await syncCloudApi(`/api/collections/routes/records/${r.remoteId}`, 'PATCH', form, { timeoutMs: 60000 })
                : await syncCloudApi('/api/collections/routes/records', 'POST', form, { timeoutMs: 60000 });
            if (!isCurrentSync()) return;
            r.remoteId = rec.id;
            r.remoteServer = retryServer;
            r.remoteOwnerId = retryUid;
            r.remoteUpdated = String(rec.updated || rec.created || 'unknown');
            r.dirty = false;
            delete r.syncConflict;
            if (r.kind === 'recorded' && Cloud.groupCode) {
                await syncRouteRanking(r);
                if (!isCurrentSync()) return;
            }
            if (!isCurrentSync()) return;
            await putLocal(r);
            if (!isCurrentSync()) return;
            pushed++;
        } catch (e) {
            if (!isCurrentSync()) return;
            noteSyncFailure(`No se pudo sincronizar «${r.name || 'ruta'}»: ${e.message}`, e);
            console.warn(`No se pudo sincronizar la ruta ${r.id}:`, e);
            if (e.status === 404 && remoteIdOnCurrentServer) {
                r.remoteDeletionPending = {
                    server: retryServer,
                    remoteId: r.remoteId,
                    detectedAt: Date.now()
                };
                try {
                    if (!isCurrentSync()) return;
                    await putLocal(r);
                    if (!isCurrentSync()) return;
                } catch (localError) {
                    if (!isCurrentSync()) return;
                    console.warn(`No se pudo actualizar la ruta local ${r.id}:`, localError);
                }
            }
        }
    }

    return { pushed };
}

let syncing = false, syncQueued = false, syncQueuedManual = false;
let syncQueuedUid = '', syncQueuedServer = '', syncQueuedAuthGeneration = -1;
async function syncRoutes(manual = false) {
    if (!Cloud.loggedIn()) return false;
    if (syncing) {
        const sameQueuedContext = syncQueued && syncQueuedUid === Cloud.uid
            && syncQueuedServer === Cloud.server
            && syncQueuedAuthGeneration === Cloud.authGeneration;
        if (!sameQueuedContext) syncQueuedManual = Boolean(manual);
        else syncQueuedManual = syncQueuedManual || manual;
        syncQueued = true;
        syncQueuedUid = Cloud.uid;
        syncQueuedServer = Cloud.server;
        syncQueuedAuthGeneration = Cloud.authGeneration;
        return false;
    }
    if (!Cloud.nickname) {
        if (manual) toast('Completa el apodo de tu cuenta antes de sincronizar rutas.');
        return false;
    }
    if (!navigator.onLine) { if (manual) toast('Sin conexión: se sincronizará cuando vuelva internet'); return false; }
    clearCloudSyncRetryTimer();
    if (manual) resetCloudSyncRetryDelay();
    const retryUid = Cloud.uid;
    const retryServer = Cloud.server;
    const retryGeneration = getCloudSyncRetryGeneration();
    const retryAuthGeneration = Cloud.authGeneration;
    const isCurrentSync = () => Cloud.loggedIn() && Cloud.uid === retryUid
        && Cloud.server === retryServer && Cloud.authGeneration === retryAuthGeneration;
    if (typeof routesReloadForCurrentAccount === 'function'
        && routesLoadedIdentity !== Cloud.localAccountIdentity) {
        const routesLoaded = await routesReloadForCurrentAccount();
        if (!routesLoaded || !isCurrentSync()) return false;
    }
    const syncCloudApi = (path, method, body, options) => {
        if (!isCurrentSync()) return Promise.resolve(null);
        const apiOptions = options && typeof options === 'object' ? options : {};
        return cloudApi(path, method, body, { ...apiOptions, server: retryServer });
    };
    syncing = true;
    const accountStatus = $('acc-status');
    accountStatus.hidden = false;
    accountStatus.textContent = 'Sincronizando…';
    let pushed = 0, pulled = 0, syncFailures = 0, garageUsageChanged = false;
    let retryableSyncFailure = false;
    let permanentSyncFailure = false;
    const syncFailureDetails = [];
    const syncWarningDetails = [];
    const noteSyncWarning = message => {
        if (syncWarningDetails.length < 3 && message) syncWarningDetails.push(String(message).slice(0, 180));
        console.warn(message);
    };
    const markSyncError = error => {
        if (error && error.retryable === true) retryableSyncFailure = true;
        else if (error && Number.isFinite(error.status)) permanentSyncFailure = true;
    };
    const noteSyncFailure = (message, error = null) => {
        syncFailures++;
        if (syncFailureDetails.length < 3 && message) syncFailureDetails.push(String(message).slice(0, 150));
        markSyncError(error);
    };
    let groupRankingFailureNotified = false;
    const syncRouteRanking = async route => {
        if (!isCurrentSync()) return;
        try {
            await shareRouteToGroupRanking(route, null, {
                automatic: true,
                server: retryServer,
                uid: retryUid,
                api: syncCloudApi,
                isCurrent: isCurrentSync
            });
        } catch (error) {
            if (!isCurrentSync()) return;
            const message = `La ruta «${route.name || 'sin nombre'}» se subió, pero no se pudo añadir al ranking: ${error.message || 'error del servidor'}`;
            noteSyncFailure(message, error);
            console.warn(message, error);
            if (!manual && !groupRankingFailureNotified) {
                toast(message, 7000);
                groupRankingFailureNotified = true;
            }
        }
    };
    const hasPendingGroupRanking = route => route.kind === 'recorded' && route.indoor !== true && (
        route.groupRankingPending
        || (route.groupRankingOwnerId === retryUid
            && route.groupRankingServer === retryServer
            && (!route.groupRankingGroupId || route.groupRankingVerified !== true))
    );
    const cursorKey = cloudSyncStorageKey('routes_sync_cursor', retryServer, retryUid);
    const auditKey = cloudSyncStorageKey('routes_full_audit_at', retryServer, retryUid);
    let cursor = '', lastFullAudit = 0;
    try {
        cursor = localStorage.getItem(cursorKey) || '';
        lastFullAudit = Number(localStorage.getItem(auditKey) || 0);
    } catch (e) { console.warn('No se pudo leer el estado incremental de rutas; se hará una reconciliación completa:', e); }
    let fullAudit = manual || !cursor || !lastFullAudit || Date.now() - lastFullAudit >= ROUTE_FULL_AUDIT_INTERVAL_MS;
    const syncStartedAt = Date.now();
    try {
        // 0) renovar la sesión (si ha caducado, se cierra)
        try {
            const record = await Cloud.refreshSession();
            if (!record) return;
            renderAccountProfile(record);
            if (!isCurrentSync()) return;
            try { await syncPendingAccountAvatar(record); }
            catch (avatarError) {
                if (!isCurrentSync()) return;
                markSyncError(avatarError);
                console.warn('No se pudo sincronizar el avatar pendiente:', avatarError);
            }
            if (!isCurrentSync()) return;
        } catch (e) {
            if (e.status === 401) {
                await Cloud.clearSession();
                toast('La sesión ha caducado. Vuelve a entrar.', 5000);
                return;
            }
            throw e;
        }

        // 1) rutas que ya hay en el servidor
        const routeInventory = await fetchRemoteRoutes(fullAudit, cursor, syncCloudApi, isCurrentSync, retryServer, retryUid);
        if (!isCurrentSync() || !routeInventory) return;
        const remote = routeInventory.records;
        fullAudit = routeInventory.fullAudit;
        const pendingRemoteByClient = new Map();
        if (!fullAudit) {
            const pendingClientIds = savedRoutes.filter(route => !route.remoteId
                || !route.remoteServer || route.remoteServer !== retryServer)
                .map(route => Number(route.id)).filter(Number.isSafeInteger);
            for (let offset = 0; offset < pendingClientIds.length; offset += 50) {
                const ids = pendingClientIds.slice(offset, offset + 50);
                const filter = encodeURIComponent(`(${ids.map(id => `clientId = ${id}`).join(' || ')})`);
                try {
                    const result = await syncCloudApi(`/api/collections/routes/records?filter=${filter}&perPage=200`);
                    if (!isCurrentSync()) return;
                    (result.items || []).forEach(record => pendingRemoteByClient.set(Number(record.clientId), record));
                } catch (error) {
                    if (!isCurrentSync()) return;
                    // No impide subir rutas nuevas; el índice único owner/clientId protege frente a duplicados.
                    markSyncError(error);
                    console.warn('No se pudieron buscar rutas locales pendientes por clientId:', error);
                }
            }
        }

        const nickname = String(Cloud.nickname || '').trim().slice(0, ROUTE_NICKNAME_LIMIT);

        // 2) borrados pendientes
        const pendingDeleteState = await flushPendingDeletes({
            server: retryServer,
            uid: retryUid,
            isCurrentSync,
            syncCloudApi,
            noteSyncFailure,
            noteSyncWarning
        });
        if (!isCurrentSync()) return;
        if (!pendingDeleteState) {
            if (manual) {
                toast(`⚠️ Sincronización interrumpida: ${syncFailureDetails.join(' · ') || 'No se pudo leer la cola de borrados.'}`, 10000);
            }
            return;
        }
        const { skipRemoteIds, authorizedLocalDeleteIds } = pendingDeleteState;

        // 3) reconciliar lo remoto y subir cambios locales sin bloquear otras rutas
        const byClient = new Map(remote.map(x => [Number(x.clientId), x]));
        const byRemoteId = new Map(remote.map(x => [x.id, x]));
        const blockedIds = new Set();
        const unresolvedLegacyRoutes = fullAudit ? savedRoutes.filter(route => route.remoteId
            && !route.remoteServer
            && !byRemoteId.has(route.remoteId)
            && !byClient.has(Number(route.id))) : [];
        if (unresolvedLegacyRoutes.length && manual) {
            const names = unresolvedLegacyRoutes.slice(0, 3)
                .map(route => `«${route.name || 'ruta'}»`).join(', ');
            const more = unresolvedLegacyRoutes.length > 3
                ? ` y ${unresolvedLegacyRoutes.length - 3} más`
                : '';
            const shouldPrompt = typeof document === 'undefined' || document.visibilityState !== 'hidden';
            const confirmed = shouldPrompt && typeof modal === 'function'
                ? await modal({
                    title: 'Servidor de origen desconocido',
                    message: `${names}${more} conservan un identificador remoto sin servidor de origen y no aparecen en la cuenta actual. Si las vuelvo a sincronizar, se subirán como rutas nuevas a ${retryServer}; no borraré nada del servidor desconocido y allí podrían quedar copias antiguas. ¿Continuar?`,
                    ok: 'Volver a sincronizar',
                    cancel: 'Conservar sin sincronizar'
                })
                : false;
            if (!isCurrentSync()) return;
            if (confirmed) {
                for (const route of unresolvedLegacyRoutes) {
                    if (!isCurrentSync()) return;
                    const previousRemoteState = {
                        remoteId: route.remoteId,
                        remoteServer: route.remoteServer,
                        remoteOwnerId: route.remoteOwnerId,
                        remoteUpdated: route.remoteUpdated,
                        remoteDeletionPending: route.remoteDeletionPending,
                        dirty: route.dirty
                    };
                    route.remoteId = null;
                    delete route.remoteServer;
                    delete route.remoteOwnerId;
                    delete route.remoteUpdated;
                    delete route.remoteDeletionPending;
                    route.dirty = true;
                    try {
                        await putLocal(route);
                    } catch (error) {
                        Object.entries(previousRemoteState).forEach(([key, value]) => {
                            if (value === undefined) delete route[key];
                            else route[key] = value;
                        });
                        blockedIds.add(route.id);
                        noteSyncFailure(`No se pudo preparar «${route.name || 'ruta'}» para volver a sincronizar: ${error.message}`, error);
                        continue;
                    }
                    if (!isCurrentSync()) return;
                }
                noteSyncWarning(`Se desvincularon ${unresolvedLegacyRoutes.length} ruta(s) local(es) sin servidor de origen; se intentarán subir como nuevas sin borrar las copias remotas desconocidas.`);
            } else {
                unresolvedLegacyRoutes.forEach(route => blockedIds.add(route.id));
                noteSyncFailure(`Se conservaron ${unresolvedLegacyRoutes.length} ruta(s) con servidor de origen desconocido; confirma manualmente si quieres volver a subirlas.`);
            }
        }
        const rankingDeletionFor = route => {
            const ownerId = route.kind === 'recorded' ? (route.groupRankingOwnerId || retryUid) : '';
            const rankingServer = route.groupRankingServer || retryServer;
            const clientId = Number(route.id);
            return ownerId && rankingServer && Number.isSafeInteger(clientId) && clientId > 0
                ? { ownerId, server: rankingServer, clientId }
                : null;
        };
        const FILE_TOKEN_REFRESH_INTERVAL_MS = 60_000;
        let fileToken = '';
        let fileTokenIssuedAt = 0;
        const refreshFileToken = async () => {
            const result = await syncCloudApi('/api/files/token', 'POST');
            if (!isCurrentSync()) return null;
            if (!result || !result.token) throw new Error('El servidor no devolvió un token de descarga.');
            fileToken = result.token;
            fileTokenIssuedAt = Date.now();
            return fileToken;
        };
        const downloadTrack = async rec => {
            let retriedWithFreshToken = false;
            while (true) {
                if (!isCurrentSync()) return null;
                if (!fileToken || Date.now() - fileTokenIssuedAt >= FILE_TOKEN_REFRESH_INTERVAL_MS) {
                    if (!await refreshFileToken()) return null;
                }
                const dlController = new AbortController();
                const dlTimer = setTimeout(() => dlController.abort(), 15000);
                let res;
                try {
                    res = await fetch(`${retryServer}/api/files/routes/${rec.id}/${encodeURIComponent(rec.track)}?token=${encodeURIComponent(fileToken)}`, { signal: dlController.signal });
                } catch (error) {
                    if (error && (error.status === undefined || error.name === 'AbortError')) error.retryable = true;
                    throw error;
                } finally {
                    clearTimeout(dlTimer);
                }
                if (!isCurrentSync()) return null;
                if (res.ok) return res;
                if (!retriedWithFreshToken && [401, 403, 404].includes(res.status)) {
                    retriedWithFreshToken = true;
                    if (!await refreshFileToken()) return null;
                    continue;
                }
                const error = new Error(`El servidor respondió ${res.status}`);
                error.status = res.status;
                error.retryable = isRetryableCloudStatus(res.status);
                throw error;
            }
        };
        const downloadRouteData = async rec => {
            const res = await downloadTrack(rec);
            if (!res || !isCurrentSync()) return null;
            let trackData;
            try { trackData = JSON.parse(await res.text()); }
            catch (_) { throw new Error('El archivo del track no contiene JSON válido'); }
            if (!isCurrentSync()) return null;
            const routeData = routeDataFromSync(trackData);
            if (!routeData) {
                const shape = Array.isArray(trackData) ? `array (${trackData.length} elementos)`
                    : trackData && typeof trackData === 'object'
                        ? `objeto (${Object.keys(trackData).slice(0, 6).join(', ') || 'sin campos'})`
                        : typeof trackData;
                throw new Error(`El formato del track no es compatible: ${shape}`);
            }
            return routeData;
        };

        const remoteDeletionCandidates = savedRoutes.filter(route => {
            if (!route.remoteId || skipRemoteIds.has(route.remoteId)) return false;
            const remoteRecord = (!route.remoteServer || route.remoteServer === retryServer)
                ? byRemoteId.get(route.remoteId)
                : null;
            const found = byClient.get(Number(route.id));
            const matched = remoteRecord || (found && !skipRemoteIds.has(found.id) ? found : null)
                || (!fullAudit ? pendingRemoteByClient.get(Number(route.id)) : null);
            const belongsToCurrentServer = route.remoteServer === retryServer
                || (!route.remoteServer && remoteRecord);
            const pending = route.remoteDeletionPending;
            const pendingForCurrentRemote = pending
                && pending.server === retryServer
                && pending.remoteId === route.remoteId;
            return Boolean(belongsToCurrentServer && !matched && (fullAudit || pendingForCurrentRemote));
        });
        if (remoteDeletionCandidates.length) {
            const names = remoteDeletionCandidates.slice(0, 3)
                .map(route => `«${route.name || 'ruta'}»`).join(', ');
            const more = remoteDeletionCandidates.length > 3
                ? ` y ${remoteDeletionCandidates.length - 3} más`
                : '';
            const gpxCandidates = remoteDeletionCandidates
                .filter(route => Array.isArray(route.points) && route.points.some(point =>
                    Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])));
            const shouldPrompt = typeof document === 'undefined' || document.visibilityState !== 'hidden';
            const confirmed = shouldPrompt && typeof modal === 'function'
                ? await modal({
                    title: 'Rutas ausentes del servidor',
                    message: `${names}${more} ya no aparecen en este servidor. ¿Exportar en GPX las rutas con GPS y moverlas a la papelera local durante 30 días? Si lo pospones, se conservarán en este móvil y no se volverán a subir automáticamente.`,
                    ok: 'Exportar y mover a papelera',
                    cancel: 'Conservar por ahora'
                })
                : false;
            if (!isCurrentSync()) return;
            let canMoveToTrash = Boolean(confirmed);
            if (canMoveToTrash) {
                try {
                    if (gpxCandidates.length
                        && (typeof routesToGpx !== 'function' || typeof download !== 'function')) {
                        throw new Error('No está disponible la exportación GPX.');
                    }
                    if (gpxCandidates.length) {
                        const date = new Date().toISOString().slice(0, 10);
                        await download(`rutas-papelera-${date}.gpx`, routesToGpx(gpxCandidates), 'application/gpx+xml');
                    }
                } catch (error) {
                    canMoveToTrash = false;
                    noteSyncFailure(`No se pudieron exportar las rutas ausentes; se conservarán en este móvil: ${error.message}`, error);
                    console.warn('No se pudieron exportar las rutas remotas ausentes:', error);
                }
            }
            let movedToTrash = 0;
            for (const route of remoteDeletionCandidates) {
                if (!isCurrentSync()) return;
                blockedIds.add(route.id);
                if (!canMoveToTrash) {
                    route.remoteDeletionPending = {
                        server: retryServer,
                        remoteId: route.remoteId,
                        detectedAt: Date.now()
                    };
                    try { await putLocal(route); }
                    catch (error) {
                        noteSyncFailure(`No se pudo guardar la revisión pendiente de «${route.name || 'ruta'}»: ${error.message}`, error);
                        console.warn(`No se pudo proteger localmente la ruta ${route.id}:`, error);
                    }
                    continue;
                }
                try {
                    const rankingDelete = rankingDeletionFor(route);
                    const moved = await DB.moveRouteToTrash(route.id, {
                        remoteId: route.remoteId,
                        server: retryServer,
                        ownerId: retryUid
                    }, rankingDelete);
                    if (moved === false) throw new Error('La ruta ya no está disponible en el almacenamiento local.');
                    savedRoutes = savedRoutes.filter(item => item.id !== route.id);
                    garageUsageChanged = true;
                    movedToTrash++;
                    if (rankingDelete) {
                        await syncPendingGroupRankingDeletes({
                            server: retryServer,
                            uid: retryUid,
                            api: syncCloudApi,
                            isCurrent: isCurrentSync
                        });
                        if (!isCurrentSync()) return;
                    }
                } catch (error) {
                    noteSyncFailure(`No se pudo mover «${route.name || 'ruta'}» a la papelera: ${error.message}`, error);
                    console.warn(`No se pudo archivar la ruta ${route.id}:`, error);
                }
            }
            if (movedToTrash && typeof refreshRouteTrash === 'function') {
                try { await refreshRouteTrash(); }
                catch (error) {
                    noteSyncFailure(`Las rutas se movieron a la papelera, pero no se pudo actualizar su lista: ${error.message}`, error);
                    console.warn('No se pudo actualizar la lista de rutas en papelera:', error);
                }
            }
            if (remoteDeletionCandidates.length && !canMoveToTrash && manual) {
                toast('Las rutas ausentes se conservaron en este móvil. Puedes revisarlo en la próxima sincronización.');
            }
        }

        const localRouteSync = await syncLocalRoutes({
            savedRoutes,
            skipRemoteIds,
            fullAudit,
            pendingRemoteByClient,
            authorizedLocalDeleteIds,
            retryServer,
            retryUid,
            nickname,
            byClient,
            byRemoteId,
            blockedIds,
            rankingDeletionFor,
            isCurrentSync,
            syncCloudApi,
            syncRouteRanking,
            hasPendingGroupRanking,
            downloadRouteData,
            noteSyncFailure,
            manual,
            onGarageUsageChanged: () => { garageUsageChanged = true; },
            onRouteDeleted: id => { savedRoutes = savedRoutes.filter(route => route.id !== id); }
        });
        if (!localRouteSync || !isCurrentSync()) return;
        pushed += localRouteSync.pushed;

        // 4) bajar las que faltan en este móvil
        const localIds = new Set(savedRoutes.map(r => r.id));
        const missing = remote.filter(x => !skipRemoteIds.has(x.id) && x.track && !localIds.has(Number(x.clientId)));
        if (missing.length) {
            const downloadTrack = async rec => {
                let retriedWithFreshToken = false;
                while (true) {
                    if (!isCurrentSync()) return null;
                    if (!fileToken || Date.now() - fileTokenIssuedAt >= FILE_TOKEN_REFRESH_INTERVAL_MS) {
                        if (!await refreshFileToken()) return null;
                    }
                    const dlController = new AbortController();
                    const dlTimer = setTimeout(() => dlController.abort(), 15000);
                    let res;
                    try {
                        res = await fetch(`${retryServer}/api/files/routes/${rec.id}/${encodeURIComponent(rec.track)}?token=${encodeURIComponent(fileToken)}`, { signal: dlController.signal });
                    } catch (error) {
                        if (error && (error.status === undefined || error.name === 'AbortError')) error.retryable = true;
                        throw error;
                    } finally {
                        clearTimeout(dlTimer);
                    }
                    if (!isCurrentSync()) return null;
                    if (res.ok) return res;
                    if (!retriedWithFreshToken && [401, 403, 404].includes(res.status)) {
                        retriedWithFreshToken = true;
                        if (!await refreshFileToken()) return null;
                        continue;
                    }
                    const error = new Error(`El servidor respondió ${res.status}`);
                    error.status = res.status;
                    error.retryable = isRetryableCloudStatus(res.status);
                    throw error;
                }
            };
            for (const rec of missing) {
                if (!isCurrentSync()) return;
                try {
                    const routeData = await downloadRouteData(rec);
                    if (!isCurrentSync()) return;
                    if (!routeData) return;
                    const id = Number(rec.clientId);
                    if (!Number.isSafeInteger(id) || id < 0) throw new Error('El identificador de ruta no es válido');
                    const r = {
                        id, remoteId: rec.id, remoteServer: retryServer, remoteOwnerId: retryUid, dirty: false,
                        accountOwnerIdentity: JSON.stringify([retryServer, retryUid]),
                        localDataScope: 'account',
                        kind: rec.kind || 'recorded', name: rec.name, startedAt: rec.startedAt,
                        remoteUpdated: String(rec.updated || rec.created || 'unknown'),
                        createdBy: rec.createdBy || 'Usuario local',
                        activityType: Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, rec.activityType)
                            ? rec.activityType
                            : routeData.activityType || activityTypeFromName(rec.name) || 'mtb',
                        indoor: routeData.indoor === true,
                        endedAt: routeData.endedAt,
                        timeStats: routeData.timeStats,
                        garageBikeId: routeData.garageBikeId || 'default',
                        garageOwnerIdentity: routeData.garageOwnerIdentity || '',
                        movingTimeSec: rec.movingTimeSec || 0, distanceKm: rec.distanceKm || 0,
                        elevationGain: rec.elevationGain || 0, hrAvg: rec.hrAvg || null,
                        description: routeData.description || '',
                        pois: routeData.pois || [],
                        points: routeData.points
                    };
                    if (!isCurrentSync()) return;
                    await putLocal(r, { replacePhotos: routeData.hasPrivateMetadata });
                    savedRoutes.push(r);
                    pulled++;
                    garageUsageChanged = true;
                    if (!isCurrentSync()) {
                        renderSavedRoutes();
                        refreshStats();
                        return;
                    }
                } catch (e) {
                    if (!isCurrentSync()) return;
                    noteSyncFailure(`No se pudo descargar «${rec.name || 'una ruta'}»: ${e.message}`, e);
                    console.warn(`No se pudo descargar la ruta remota ${rec.id}:`, e);
                }
            }
            savedRoutes.sort((a, b) => b.id - a.id);
        }

        if ((pulled > 0 || pushed > 0) && typeof communityScheduleAutomaticSegmentEffortScan === 'function') {
            communityScheduleAutomaticSegmentEffortScan();
        }
        if (!isCurrentSync()) return;
        try {
            Cloud.setSessionValue('mtb_pro_lastsync', String(Date.now()));
            Cloud.setSessionValue('mtb_pro_sync_failures', String(syncFailures));
        } catch (e) {
            console.warn('No se pudo guardar el estado de sincronización de rutas:', e);
        }
        if (syncFailures === 0) {
            try {
                if (remote.length || fullAudit) {
                    localStorage.setItem(cursorKey, newestRemoteUpdate(remote, remote.length ? syncStartedAt : 0));
                }
                if (fullAudit) localStorage.setItem(auditKey, String(Date.now()));
            } catch (e) { console.warn('No se pudo guardar el cursor de sincronización de rutas:', e); }
        }
        renderSavedRoutes();
        refreshStats();
        if (manual) {
            const resultMessage = syncFailures
                ? `⚠️ Sincronización parcial: ${pushed} subidas, ${pulled} descargadas y ${syncFailures} pendiente(s). ${syncFailureDetails.join(' · ')}`
                : `✅ Sincronizado: ${pushed} subidas, ${pulled} descargadas`;
            const warningMessage = syncWarningDetails.length
                ? ` Advertencia: ${syncWarningDetails.join(' · ')}`
                : '';
            toast(resultMessage + warningMessage, syncFailures || syncWarningDetails.length ? 10000 : 3500);
        }
        return syncFailures === 0;
    } catch (e) {
        if (!isCurrentSync()) return false;
        markSyncError(e);
        console.warn('Sync:', e);
        if (manual || e.status !== undefined) {
            toast(e.status === undefined ? 'No se pudo conectar con el servidor' : 'Error al sincronizar: ' + e.message, 6000);
        }
        return false;
    } finally {
        if (garageUsageChanged && typeof garageRoutesChanged === 'function') {
            try {
                if (!garageRoutesChanged(savedRoutes)) {
                    toast('Rutas sincronizadas, pero no se pudo actualizar el mantenimiento preventivo.', 6000);
                }
            } catch (e) {
                console.warn('No se pudo actualizar el mantenimiento preventivo tras sincronizar rutas:', e);
                toast('Rutas sincronizadas, pero no se pudo actualizar el mantenimiento preventivo.', 6000);
            }
        }
        const queued = syncQueued;
        const queuedManual = syncQueuedManual;
        const queuedUid = syncQueuedUid;
        const queuedServer = syncQueuedServer;
        const queuedAuthGeneration = syncQueuedAuthGeneration;
        syncQueued = false;
        syncQueuedManual = false;
        syncQueuedUid = '';
        syncQueuedServer = '';
        syncQueuedAuthGeneration = -1;
        syncing = false;
        renderAccount();
        const sameSession = retryGeneration === getCloudSyncRetryGeneration()
            && isCurrentSync();
        if (retryableSyncFailure && sameSession && navigator.onLine) {
            scheduleCloudSyncRetry(retryUid, retryServer, retryGeneration);
        } else if (!retryableSyncFailure) {
            resetCloudSyncRetryDelay();
        }
        const queuedForDifferentSession = queuedUid !== retryUid || queuedServer !== retryServer
            || queuedAuthGeneration !== retryAuthGeneration;
        if (queued && Cloud.loggedIn() && navigator.onLine
            && (queuedManual || queuedForDifferentSession
                || (!retryableSyncFailure && !permanentSyncFailure && syncFailures === 0))) {
            setTimeout(() => {
                if (!Cloud.loggedIn() || Cloud.uid !== queuedUid || Cloud.server !== queuedServer
                    || Cloud.authGeneration !== queuedAuthGeneration) return;
                syncRoutes(queuedManual);
            }, 250);
        }
    }
}
