'use strict';

// RUTAS PÚBLICAS DE LA COMUNIDAD
const COMMUNITY_AUTONOMOUS_COMMUNITIES = [
    'Andalucía', 'Aragón', 'Asturias', 'Canarias', 'Cantabria',
    'Castilla-La Mancha', 'Castilla y León', 'Cataluña', 'Ceuta',
    'Comunidad de Madrid', 'Comunidad Foral de Navarra', 'Comunidad Valenciana',
    'Extremadura', 'Galicia', 'Illes Balears', 'La Rioja', 'Melilla',
    'País Vasco', 'Región de Murcia'
];
const COMMUNITY_PROVINCE_TO_AUTONOMY = {
    'A Coruña': 'Galicia',
    'Álava': 'País Vasco',
    'Albacete': 'Castilla-La Mancha',
    'Alicante': 'Comunidad Valenciana',
    'Almería': 'Andalucía',
    'Asturias': 'Asturias',
    'Ávila': 'Castilla y León',
    'Badajoz': 'Extremadura',
    'Barcelona': 'Cataluña',
    'Burgos': 'Castilla y León',
    'Cáceres': 'Extremadura',
    'Cádiz': 'Andalucía',
    'Cantabria': 'Cantabria',
    'Castellón': 'Comunidad Valenciana',
    'Ciudad Real': 'Castilla-La Mancha',
    'Córdoba': 'Andalucía',
    'Cuenca': 'Castilla-La Mancha',
    'Girona': 'Cataluña',
    'Granada': 'Andalucía',
    'Guadalajara': 'Castilla-La Mancha',
    'Gipuzkoa': 'País Vasco',
    'Huelva': 'Andalucía',
    'Huesca': 'Aragón',
    'Illes Balears': 'Illes Balears',
    'Jaén': 'Andalucía',
    'La Rioja': 'La Rioja',
    'Las Palmas': 'Canarias',
    'León': 'Castilla y León',
    'Lleida': 'Cataluña',
    'Lugo': 'Galicia',
    'Madrid': 'Comunidad de Madrid',
    'Málaga': 'Andalucía',
    'Murcia': 'Región de Murcia',
    'Navarra': 'Comunidad Foral de Navarra',
    'Ourense': 'Galicia',
    'Palencia': 'Castilla y León',
    'Pontevedra': 'Galicia',
    'Salamanca': 'Castilla y León',
    'Santa Cruz de Tenerife': 'Canarias',
    'Segovia': 'Castilla y León',
    'Sevilla': 'Andalucía',
    'Soria': 'Castilla y León',
    'Tarragona': 'Cataluña',
    'Teruel': 'Aragón',
    'Toledo': 'Castilla-La Mancha',
    'Valencia': 'Comunidad Valenciana',
    'Valladolid': 'Castilla y León',
    'Bizkaia': 'País Vasco',
    'Zamora': 'Castilla y León',
    'Zaragoza': 'Aragón'
};

const COMMUNITY_PAGE_SIZE = 100;
const COMMUNITY_MAX_RESULTS = 20;
const COMMUNITY_TRACK_BATCH_SIZE = 5;
const COMMUNITY_MAX_TRACKS_TO_CHECK = 40;
const COMMUNITY_MAX_METADATA_CANDIDATES = 2000;
const COMMUNITY_MAX_TRACK_JSON_CHARS = 262144;
const COMMUNITY_SEARCH_CACHE_KEY = 'community-nearby-search-v4';
const COMMUNITY_SEARCH_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const COMMUNITY_TOTAL_COUNT_CACHE_KEY = 'community-published-total-v1';
const COMMUNITY_PRIVATE_ZONES_KEY = 'community-private-zones-v1';
const COMMUNITY_PRIVATE_ZONE_LIMIT = 5;
const COMMUNITY_PRIVATE_ZONE_RADIUS_M = 200;
const COMMUNITY_DIFFICULTIES = {
    easy: 'Fácil',
    moderate: 'Moderada',
    hard: 'Difícil',
    'very-hard': 'Muy difícil'
};
let communityShareRoute = null;
let communityPublishing = false;
let communityCatalogRoutes = [];
let communityPublishedTotal = 0;
let communityPublishedCountServer = '';
let communityPublishedCountRequest = 0;
let communitySearchActive = false;
let communitySearchRequest = 0;
let communityVisibleLayers = new Map();
let communityLayerGroup = null;
let communityPreviewMap = null;
let communityPreviewBaseLayer = null;
let communityPreviewRouteLayer = null;
let communityPreviewPoiLayer = null;
let communityPreviewMapTimer = null;
let communitySegmentPreviewMap = null;
let communitySegmentPreviewBaseLayer = null;
let communitySegmentPreviewLayer = null;
let communitySegmentPreviewMapTimer = null;
let communityPrivateZoneMap = null;
let communityPrivateZoneBaseLayer = null;
let communityPrivateZoneRouteLayer = null;
let communityPrivateZoneLayer = null;
let communityPrivateZoneMapTimer = null;
let communityPrivateZoneAdding = false;
let communityDetailBackAction = openCommunityCatalog;
let communityDetailFollowAction = null;
let communityDetailTapReturnMode = 'none';
let communityDetailRecord = null;
let communityDetailLines = null;
let communitySegmentSelecting = false;
let communitySegmentStart = null;
let communitySegmentGeometry = null;
let communitySegmentMarkers = [];
let communitySegmentDraftLayer = null;

function communityBeginSegmentCreationIfLoaded() {
    if (typeof communityBeginSegmentCreation === 'function') communityBeginSegmentCreation();
}

function communityCancelSegmentCreationIfLoaded() {
    if (typeof communityCancelSegmentCreation === 'function') communityCancelSegmentCreation();
}

function communitySubmitSegmentIfLoaded() {
    if (typeof communitySubmitSegment === 'function') communitySubmitSegment();
}

function communityPickSegmentPointIfLoaded(event) {
    if (typeof communityPickSegmentPoint === 'function') communityPickSegmentPoint(event);
}

function communitySetStatus(message, isError = false) {
    ['community-status', 'community-modal-status'].forEach(id => {
        const status = $(id);
        status.textContent = message;
        status.classList.toggle('error', isError);
    });
}

function updateCommunityRoutesCount() {
    $('routes-count-community').textContent = String(Math.max(0, communityPublishedTotal));
}

function communityLoadPrivateZones() {
    try {
        const stored = localStorage.getItem(COMMUNITY_PRIVATE_ZONES_KEY);
        if (stored === null) return [];
        const parsed = JSON.parse(stored);
        if (!Array.isArray(parsed)) throw new Error('El formato de las zonas privadas no es válido.');
        return parsed.slice(0, COMMUNITY_PRIVATE_ZONE_LIMIT).map(zone => {
            if (!zone || typeof zone !== 'object' || zone.lat == null || zone.lng == null) {
                throw new Error('Hay una coordenada privada no válida; revisa las zonas guardadas.');
            }
            const lat = Number(zone && zone.lat), lng = Number(zone && zone.lng);
            if (!Number.isFinite(lat) || lat < -90 || lat > 90
                || !Number.isFinite(lng) || lng < -180 || lng > 180) {
                throw new Error('Hay una coordenada privada no válida; revisa las zonas guardadas.');
            }
            return { lat, lng };
        });
    } catch (error) {
        console.warn('No se pudieron leer las zonas privadas:', error);
        throw new Error('No se pudieron leer las zonas privadas de este dispositivo. No publiques la ruta hasta revisar el almacenamiento.');
    }
}

function communitySavePrivateZones(zones) {
    try {
        localStorage.setItem(COMMUNITY_PRIVATE_ZONES_KEY, JSON.stringify(zones));
    } catch (error) {
        console.warn('No se pudieron guardar las zonas privadas:', error);
        throw new Error('No se pudo guardar la zona privada en este dispositivo.');
    }
}

function communityPrivateZoneLists(zones = communityLoadPrivateZones()) {
    const list = $('community-private-zone-list');
    list.replaceChildren();
    zones.forEach((zone, index) => {
        const item = document.createElement('div');
        item.className = 'community-private-zone-item';
        const label = document.createElement('span');
        label.textContent = `Zona ${index + 1} · radio ${COMMUNITY_PRIVATE_ZONE_RADIUS_M} m`;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn-small secondary';
        remove.textContent = 'Quitar';
        remove.setAttribute('aria-label', `Quitar zona privada ${index + 1}`);
        remove.addEventListener('click', () => communityRemovePrivateZone(index));
        item.append(label, remove);
        list.appendChild(item);
    });
    const add = $('community-private-zone-add');
    add.disabled = zones.length >= COMMUNITY_PRIVATE_ZONE_LIMIT;
    add.textContent = zones.length >= COMMUNITY_PRIVATE_ZONE_LIMIT
        ? `Máximo ${COMMUNITY_PRIVATE_ZONE_LIMIT} zonas`
        : '＋ Añadir zona';
}

function communityRenderPrivateZoneMap() {
    if (communityPrivateZoneMapTimer !== null) clearTimeout(communityPrivateZoneMapTimer);
    communityPrivateZoneMapTimer = setTimeout(() => {
        communityPrivateZoneMapTimer = null;
        if (!communityShareRoute || $('community-dialog').hidden || $('community-publish').hidden) return;
        try {
            if (!communityPrivateZoneMap) {
                communityPrivateZoneMap = L.map('community-private-zone-map', { scrollWheelZoom: false });
                const style = selectedMapStyle();
                communityPrivateZoneBaseLayer = !navigator.onLine || style === 'ign'
                    ? createOfflineTileLayer()
                    : createMapStyleLayers()[style];
                communityPrivateZoneBaseLayer.addTo(communityPrivateZoneMap);
                communityPrivateZoneLayer = L.layerGroup().addTo(communityPrivateZoneMap);
                communityPrivateZoneMap.on('click', communityPickPrivateZone);
            }
            if (communityPrivateZoneRouteLayer) communityPrivateZoneMap.removeLayer(communityPrivateZoneRouteLayer);
            const routeLines = CommunityRouteGeometry.prepareUpload(communityShareRoute);
            communityPrivateZoneRouteLayer = L.polyline(routeLines, {
                color: '#ffad69', weight: 4, opacity: 0.85
            }).addTo(communityPrivateZoneMap);
            communityPrivateZoneMap.invalidateSize({ pan: false });
            communityPrivateZoneMap.fitBounds(communityPrivateZoneRouteLayer.getBounds(), {
                padding: [24, 24], maxZoom: 15
            });
            communityRenderPrivateZoneLayers();
        } catch (error) {
            console.warn('No se pudo mostrar el mapa de zonas privadas:', error);
            $('community-private-zone-map').textContent = 'No se pudo cargar el mapa para seleccionar zonas privadas.';
            communitySetStatus('No se pudo preparar el mapa de privacidad; no publiques hasta poder revisar el trazado.', true);
        }
    }, 0);
}

function communityRenderPrivateZoneLayers(zones = communityLoadPrivateZones()) {
    if (!communityPrivateZoneLayer) return;
    communityPrivateZoneLayer.clearLayers();
    zones.forEach((zone, index) => {
        L.circle([zone.lat, zone.lng], {
            radius: COMMUNITY_PRIVATE_ZONE_RADIUS_M,
            color: '#ff7043',
            fillColor: '#ff7043',
            fillOpacity: 0.18,
            weight: 2
        }).bindTooltip(`Zona privada ${index + 1} · ${COMMUNITY_PRIVATE_ZONE_RADIUS_M} m`).addTo(communityPrivateZoneLayer);
    });
}

function communityPickPrivateZone(event) {
    if (!communityPrivateZoneAdding || !event || !event.latlng) return;
    try {
        const zones = communityLoadPrivateZones();
        if (zones.length >= COMMUNITY_PRIVATE_ZONE_LIMIT) {
            communityPrivateZoneAdding = false;
            communityPrivateZoneLists(zones);
            communitySetStatus(`Solo puedes guardar ${COMMUNITY_PRIVATE_ZONE_LIMIT} zonas privadas.`, true);
            return;
        }
        zones.push({ lat: event.latlng.lat, lng: event.latlng.lng });
        communitySavePrivateZones(zones);
        communityPrivateZoneAdding = false;
        communityPrivateZoneLists(zones);
        communityRenderPrivateZoneLayers(zones);
        communitySetStatus(`Zona privada guardada solo en este dispositivo. Se ocultarán ${COMMUNITY_PRIVATE_ZONE_RADIUS_M} m alrededor del punto.`);
    } catch (error) {
        communityPrivateZoneAdding = false;
        communitySetStatus(error.message, true);
    }
}

function communityAddPrivateZone() {
    try {
        const zones = communityLoadPrivateZones();
        if (zones.length >= COMMUNITY_PRIVATE_ZONE_LIMIT) {
            communitySetStatus(`Solo puedes guardar ${COMMUNITY_PRIVATE_ZONE_LIMIT} zonas privadas.`, true);
            return;
        }
        if (!communityPrivateZoneMap) {
            communitySetStatus('Espera a que se cargue el mapa antes de añadir una zona.', true);
            return;
        }
        communityPrivateZoneAdding = true;
        communitySetStatus('Toca en el mapa el centro del lugar que quieres ocultar.');
    } catch (error) {
        communitySetStatus(error.message, true);
    }
}

function communityRemovePrivateZone(index) {
    try {
        const zones = communityLoadPrivateZones();
        if (!Number.isInteger(index) || index < 0 || index >= zones.length) return;
        zones.splice(index, 1);
        communitySavePrivateZones(zones);
        communityPrivateZoneLists(zones);
        communityRenderPrivateZoneLayers(zones);
        communitySetStatus('Zona privada quitada de este dispositivo.');
    } catch (error) {
        communitySetStatus(error.message, true);
    }
}

function communityFillActivities(select) {
    select.replaceChildren(new Option('Todas las actividades', ''));
    Object.entries(ACTIVITY_TYPES).forEach(([type, activity]) => {
        if (activity.legacy) return;
        select.add(new Option(`${activity.icon} ${activity.label}`, type));
    });
}

function communityAutonomousCommunity(value) {
    const place = String(value || '').trim();
    return COMMUNITY_PROVINCE_TO_AUTONOMY[place] || place;
}

function communityFillAutonomousCommunities(select, placeholder = 'Elige una comunidad autónoma') {
    const options = COMMUNITY_AUTONOMOUS_COMMUNITIES.map(community => new Option(community, community));
    if (placeholder) options.unshift(new Option(placeholder, ''));
    select.replaceChildren(...options);
}

function communityAutonomousCommunityFilter(community) {
    const provinces = Object.entries(COMMUNITY_PROVINCE_TO_AUTONOMY)
        .filter(([, autonomousCommunity]) => autonomousCommunity === community)
        .map(([province]) => province);
    const values = [community, ...provinces];
    return `(${values.map(value => `province = "${escapeCommunityFilterValue(value)}"`).join(' || ')})`;
}

function communityNicknameKey(value) {
    return String(value || '')
        .trim()
        .replace(/\s+/g, ' ')
        .normalize('NFKC')
        .toLowerCase()
        .normalize('NFKC');
}

async function refreshCommunityPublishedCount() {
    if (!Cloud.loggedIn()) return;
    const requestId = ++communityPublishedCountRequest;
    const server = Cloud.server;
    const cacheServer = String(server || '').replace(/\/+$/, '');
    const uid = Cloud.uid;
    const authGeneration = Cloud.authGeneration;
    const cacheKey = `${COMMUNITY_TOTAL_COUNT_CACHE_KEY}:${cacheServer}`;
    const isCurrentSession = () => requestId === communityPublishedCountRequest
        && Cloud.loggedIn()
        && Cloud.server === server
        && Cloud.uid === uid
        && Cloud.authGeneration === authGeneration;

    if (communityPublishedCountServer !== cacheServer) {
        communityPublishedCountServer = cacheServer;
        communityPublishedTotal = 0;
        updateCommunityRoutesCount();
    }
    try {
        const cached = await DB.kvGet(cacheKey);
        if (!isCurrentSession()) return;
        const total = Number(cached && cached.total);
        if (cached && Number.isSafeInteger(total) && total >= 0) {
            communityPublishedTotal = total;
            updateCommunityRoutesCount();
        }
    } catch (error) {
        console.warn('No se pudo leer el total guardado de rutas comunitarias:', error);
    }
    if (navigator.onLine === false) return;

    try {
        const result = await cloudApi('/api/collections/community_routes/records?page=1&perPage=1&fields=id&filter='
            + encodeURIComponent('published = true'));
        if (!isCurrentSession()) return;
        const total = Number(result && result.totalItems);
        if (!Number.isSafeInteger(total) || total < 0) {
            throw new Error('El servidor devolvió un total de rutas no válido.');
        }
        communityPublishedTotal = total;
        updateCommunityRoutesCount();
        DB.kvSet(cacheKey, { total, savedAt: Date.now() })
            .catch(error => console.warn('No se pudo guardar el total de rutas comunitarias:', error));
    } catch (error) {
        if (isCurrentSession()) console.warn('No se pudo actualizar el total de rutas comunitarias:', error);
    }
}

function openCommunityCatalog() {
    if (!requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return;
    communityCancelSegmentCreationIfLoaded();
    $('community-publish').hidden = true;
    $('community-detail').hidden = true;
    $('community-segment-map-view').hidden = true;
    closeCommunityDialog();
    setRoutesTab('community');
    $('community-activity').focus();
}

function communityDisposePreviewMap() {
    if (communityPreviewMapTimer !== null) clearTimeout(communityPreviewMapTimer);
    communityPreviewMapTimer = null;
    if (communityPreviewPoiLayer) communityPreviewPoiLayer.dispose();
    communityPreviewPoiLayer = null;
    if (communityPreviewMap) communityPreviewMap.remove();
    communityPreviewMap = null;
    communityPreviewBaseLayer = null;
    communityPreviewRouteLayer = null;
}

function communityDisposeSegmentPreviewMap() {
    if (communitySegmentPreviewMapTimer !== null) clearTimeout(communitySegmentPreviewMapTimer);
    communitySegmentPreviewMapTimer = null;
    if (communitySegmentPreviewMap) communitySegmentPreviewMap.remove();
    communitySegmentPreviewMap = null;
    communitySegmentPreviewBaseLayer = null;
    communitySegmentPreviewLayer = null;
}

function communityDisposePrivateZoneMap() {
    if (communityPrivateZoneMapTimer !== null) clearTimeout(communityPrivateZoneMapTimer);
    communityPrivateZoneMapTimer = null;
    if (communityPrivateZoneMap) communityPrivateZoneMap.remove();
    communityPrivateZoneMap = null;
    communityPrivateZoneBaseLayer = null;
    communityPrivateZoneRouteLayer = null;
    communityPrivateZoneLayer = null;
    communityPrivateZoneAdding = false;
}

function closeCommunityDialog() {
    communityCancelSegmentCreationIfLoaded();
    $('community-dialog').hidden = true;
    $('community-segment-map-view').hidden = true;
    communityShareRoute = null;
    communityDetailRecord = null;
    communityDetailLines = null;
    communityDetailTapReturnMode = 'none';
    communityDisposePreviewMap();
    communityDisposeSegmentPreviewMap();
    communityDisposePrivateZoneMap();
    if (typeof routesResetCommunityRouteDetail === 'function') routesResetCommunityRouteDetail();
    if (typeof currentPage !== 'undefined' && currentPage === 5
        && typeof dashboardRenderMapPreview === 'function'
        && typeof dashboardLatestRecordedRoute === 'function') {
        dashboardRenderMapPreview(dashboardLatestRecordedRoute());
    }
}

function communityHandleDetailTap(event) {
    if (communityDetailTapReturnMode === 'none') return;
    if (communityDetailTapReturnMode === 'content'
        && event.target.closest('#community-detail-map, #community-detail-custom-actions, #community-detail-follow, #community-close')) return;
    communityDetailBackAction();
}

function communityHandleAccountStateChange() {
    if (Cloud.loggedIn()) return;
    communitySearchActive = false;
    communityCatalogRoutes = [];
    if (map) communityVisibleLayers.forEach(layer => map.removeLayer(layer));
    communityVisibleLayers.clear();
    if (communityDetailRecord || communityShareRoute) closeCommunityDialog();
    if (routesTab === 'community') setRoutesTab('done');
    renderCommunityRoutes([]);
    communitySetStatus('Inicia sesión o crea una cuenta para ver rutas comunitarias.', true);
}

function handleCommunityBackButton() {
    if ($('community-dialog').hidden) return false;
    if (!$('community-detail').hidden) {
        if (communitySegmentSelecting || !$('community-segment-editor').hidden) {
            communityCancelSegmentCreationIfLoaded();
        } else {
            communityDetailBackAction();
        }
        return true;
    }

    if (!$('community-publish').hidden) {
        openCommunityCatalog();
        return true;
    }

    closeCommunityDialog();
    if (currentPage === 3) setRoutesTab('community');
    return true;
}

function openCommunityPublish(route) {
    if (!requireSignedIn('Inicia sesión o crea una cuenta para proponer una ruta a la comunidad.')) return;
    if (!navigator.onLine) {
        toast('Necesitas conexión para enviar una ruta a la comunidad.', 4500);
        return;
    }
    let privateZones;
    try {
        privateZones = communityLoadPrivateZones();
    } catch (error) {
        toast(error.message, 6000);
        return;
    }
    communityShareRoute = route;
    communityPrivateZoneAdding = false;
    communityCancelSegmentCreationIfLoaded();
    communityDisposePreviewMap();
    communityDisposeSegmentPreviewMap();
    $('community-segment-map-view').hidden = true;
    $('community-detail').hidden = true;
    $('community-publish').hidden = false;
    $('community-title').textContent = 'Publicar ruta en la comunidad';
    $('community-share-title').textContent = route.name || 'Ruta grabada';
    $('community-share-autonomous-community').value = '';
    $('community-share-description').value = route.description || '';
    $('community-share-difficulty').value = '';
    $('community-share-consent').checked = false;
    $('community-submit').disabled = false;
    communityPrivateZoneLists(privateZones);
    communitySetStatus('Al enviarla, la ruta aparecerá publicada en el mapa comunitario.');
    $('community-dialog').hidden = false;
    communityRenderPrivateZoneMap();
    $('community-share-autonomous-community').focus();
}

function communityPerformedDate(route) {
    const timestamp = Date.parse(route && route.startedAt);
    if (!Number.isFinite(timestamp)) return '';
    const date = new Date(timestamp);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
}

function communityPerformedDateLabel(value) {
    const date = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'No disponible';
    const localDate = `${date}T12:00:00`;
    return Number.isFinite(Date.parse(localDate)) ? fmtDate(localDate) : 'No disponible';
}

function communityStartedAt(value) {
    const date = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const localDate = `${date}T12:00:00`;
    return Number.isFinite(Date.parse(localDate)) ? localDate : null;
}

function openCommunityDetail(record, lines, options = {}) {
    if (record && typeof record.id === 'string'
        && !requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return;
    communityCancelSegmentCreationIfLoaded();
    communityDisposePreviewMap();
    communityDisposeSegmentPreviewMap();
    $('community-segment-map-view').hidden = true;
    communityDetailRecord = record && record.id ? record : null;
    communityDetailLines = lines;
    const viewOnly = options.viewOnly === true;
    const returnOnTap = options.returnOnTap === true;
    communityDetailTapReturnMode = viewOnly || returnOnTap ? 'content' : 'none';
    const pois = Array.isArray(options.pois) ? options.pois : communityPoisFromRecord(record);
    $('community-publish').hidden = true;
    $('community-detail').hidden = false;
    $('community-title').textContent = record.title || 'Ruta de la comunidad';
    $('community-detail-back').textContent = options.backLabel || 'Volver a las rutas';
    $('community-detail-back').hidden = viewOnly || returnOnTap;
    const navigationActions = $('community-detail-navigation-actions');
    if (navigationActions) navigationActions.hidden = viewOnly;
    communityDetailBackAction = options.onBack || openCommunityCatalog;
    communityDetailFollowAction = options.onFollow || null;
    $('community-detail-follow').hidden = viewOnly || !communityDetailFollowAction;
    const customActions = $('community-detail-custom-actions');
    customActions.replaceChildren();
    const actions = options.actions || [];
    customActions.hidden = actions.length === 0;
    actions.forEach(([label, callback]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn secondary';
        button.textContent = label;
        button.addEventListener('click', callback);
        customActions.appendChild(button);
    });
    communitySetStatus('');

    const mapContainer = $('community-detail-map');
    const mapEmpty = $('community-detail-map-empty');
    const activityChart = $('community-detail-activity');
    const hasTrack = Array.isArray(lines) && lines.length > 0;
    const indoor = record && record.indoor === true;
    mapContainer.hidden = !hasTrack || indoor;
    if (mapEmpty) mapEmpty.hidden = hasTrack || indoor;
    activityChart.hidden = !indoor;
    if (!hasTrack) {
        if (communityPreviewRouteLayer) {
            communityPreviewMap.removeLayer(communityPreviewRouteLayer);
            communityPreviewRouteLayer = null;
        }
        if (communityPreviewPoiLayer) {
            communityPreviewPoiLayer.dispose();
            communityPreviewPoiLayer = null;
        }
    }

    const movingTimeSec = Number(record.movingTimeSec);
    const activity = ACTIVITY_TYPES[record.activityType]?.label || record.activityType || 'No disponible';
    const sensorAverage = (key, minimum, maximum) => {
        const values = (Array.isArray(record.sensorSamples) ? record.sensorSamples : [])
            .filter(sample => sample && Number.isFinite(sample.elapsedSec) && sample.elapsedSec >= 0)
            .map(sample => sample[key])
            .filter(value => Number.isFinite(value) && value >= minimum && value <= maximum);
        return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    const measuredSpeed = sensorAverage('speedKmh', 0, 100);
    const averageSpeed = Number.isFinite(measuredSpeed)
        ? measuredSpeed
        : movingTimeSec > 0 && Number(record.distanceKm) > 0
            ? Number(record.distanceKm) / movingTimeSec * 3600
            : null;
    const measuredHeartRate = sensorAverage('heartRateBpm', 1, 250);
    const measuredCadence = sensorAverage('cadenceRpm', 1, 250);
    const measuredPower = sensorAverage('powerWatts', 0, 2500);
    const values = [...(options.values || (indoor ? [
        ['Distancia', Number(record.distanceKm) > 0 ? `${Number(record.distanceKm).toFixed(1)} km` : 'No disponible'],
        ['Tiempo', movingTimeSec > 0 ? fmtDur(movingTimeSec) : 'No disponible'],
        ['Velocidad media', Number.isFinite(averageSpeed) ? `${averageSpeed.toFixed(1)} km/h` : 'No disponible'],
        ['Pulso medio', Number.isFinite(measuredHeartRate) ? `${Math.round(measuredHeartRate)} bpm` : 'No disponible'],
        ['Cadencia media', Number.isFinite(measuredCadence) ? `${Math.round(measuredCadence)} rpm` : 'No disponible'],
        ['Potencia media', Number.isFinite(measuredPower) ? `${Math.round(measuredPower)} W` : 'No disponible']
    ] : [
        ['Autor', record.createdBy || 'Ciclista'],
        ['Distancia', `${(Number(record.distanceKm) || 0).toFixed(1)} km`],
        ['Desnivel', Number(record.elevationGain) > 0 ? `+${Math.round(Number(record.elevationGain))} m` : 'No disponible'],
        ['Tiempo en movimiento', movingTimeSec > 0 ? fmtDur(movingTimeSec) : 'No disponible'],
        ['Actividad', activity],
        ['Fecha de realización', communityPerformedDateLabel(record.performedAt)],
        ['Comunidad autónoma', communityAutonomousCommunity(record.province) || 'No disponible'],
        ['Localidad', record.locality || 'No disponible'],
        ['Dificultad', COMMUNITY_DIFFICULTIES[record.difficulty] || 'Sin especificar']
    ]))];
    if (!indoor && record.description) values.push(['Descripción', record.description]);
    if (!indoor && pois.length) values.push(['Fotos y POI', String(pois.length)]);
    const stats = $('community-detail-stats');
    stats.replaceChildren();
    values.forEach(([label, value]) => {
        const item = document.createElement('div');
        item.className = 'community-detail-stat';
        const caption = document.createElement('span');
        caption.textContent = label;
        const detail = document.createElement('strong');
        detail.textContent = value;
        item.append(caption, detail);
        stats.append(item);
    });
    renderCommunityElevationProfile(communityElevationLines(record, lines), record);
    renderCommunityActivityChart(record && record.sensorSamples, indoor, record.distanceKm, movingTimeSec);
    renderCommunityHeartRateZones(indoor ? null : options.heartRateZones || null);
    const showCommunityTools = Boolean(communityDetailRecord);
    $('community-social').hidden = !showCommunityTools;
    $('community-segments-section').hidden = !showCommunityTools;
    $('community-create-segment').hidden = !showCommunityTools || !Cloud.loggedIn() || !navigator.onLine;
    $('community-segment-list').replaceChildren();
    if (showCommunityTools) {
        communityLoadSocial(communityDetailRecord);
        communityLoadSegments(communityDetailRecord);
    }

    $('community-dialog').hidden = false;
    communityPreviewMapTimer = setTimeout(() => {
        communityPreviewMapTimer = null;
        if (!hasTrack || $('community-dialog').hidden || $('community-detail').hidden) return;
        try {
            if (!communityPreviewMap) {
                communityPreviewMap = L.map('community-detail-map', { scrollWheelZoom: false });
                const style = selectedMapStyle();
                communityPreviewBaseLayer = !navigator.onLine || style === 'ign'
                    ? createOfflineTileLayer()
                    : createMapStyleLayers()[style];
                communityPreviewBaseLayer.addTo(communityPreviewMap);
            }
            if (communityPreviewRouteLayer) communityPreviewMap.removeLayer(communityPreviewRouteLayer);
            if (communityPreviewPoiLayer) communityPreviewPoiLayer.dispose();
            communityPreviewRouteLayer = L.polyline(lines, {
                color: '#ffad69', weight: 5, opacity: 0.9
            }).addTo(communityPreviewMap);
            communityPreviewPoiLayer = createRoutePoiLayer(communityPreviewMap, pois);
            communityPreviewPoiLayer.addTo();
            communityPreviewMap.off('click', communityPickSegmentPointIfLoaded);
            communityPreviewMap.on('click', communityPickSegmentPointIfLoaded);
            communityPreviewMap.invalidateSize({ pan: false });
            const bounds = communityPreviewRouteLayer.getBounds();
            pois.forEach(poi => {
                if (routePoiCoordinatesValid(poi)) bounds.extend([poi.lat, poi.lng]);
            });
            if (bounds.isValid()) communityPreviewMap.fitBounds(bounds, { padding: [24, 24], maxZoom: 15 });
        } catch (error) {
            console.warn('No se pudo mostrar el mapa de detalle comunitario:', error);
            $('community-detail-map').textContent = 'No se pudo cargar el mapa de esta ruta.';
        }
    }, 0);
}

function openCommunitySegmentMap(segment) {
    const lines = CommunityRouteGeometry.recordLines(segment);
    if (!lines) {
        toast('No se puede mostrar este segmento porque su trazado no es válido.');
        return;
    }

    communityCancelSegmentCreationIfLoaded();
    communityDisposePreviewMap();
    communityDisposeSegmentPreviewMap();
    $('community-detail').hidden = true;
    $('community-publish').hidden = true;
    $('community-segment-map-view').hidden = false;
    $('community-title').textContent = segment.title || 'Segmento de la comunidad';
    const status = $('community-segment-map-status');
    status.textContent = 'Se muestra únicamente el trazado de este segmento.';
    status.classList.remove('error');
    $('community-dialog').hidden = false;

    communitySegmentPreviewMapTimer = setTimeout(() => {
        communitySegmentPreviewMapTimer = null;
        if ($('community-dialog').hidden || $('community-segment-map-view').hidden) return;
        try {
            if (!communitySegmentPreviewMap) {
                communitySegmentPreviewMap = L.map('community-segment-map', { scrollWheelZoom: false });
                const style = selectedMapStyle();
                communitySegmentPreviewBaseLayer = !navigator.onLine || style === 'ign'
                    ? createOfflineTileLayer()
                    : createMapStyleLayers()[style];
                communitySegmentPreviewBaseLayer.addTo(communitySegmentPreviewMap);
            }
            if (communitySegmentPreviewLayer) communitySegmentPreviewMap.removeLayer(communitySegmentPreviewLayer);
            communitySegmentPreviewLayer = L.polyline(lines, {
                color: '#ff8a00', weight: 6, opacity: 0.95
            }).addTo(communitySegmentPreviewMap);
            communitySegmentPreviewMap.invalidateSize({ pan: false });
            const bounds = communitySegmentPreviewLayer.getBounds();
            if (bounds.isValid()) {
                communitySegmentPreviewMap.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
            }
        } catch (error) {
            console.warn('No se pudo mostrar el mapa del segmento comunitario:', error);
            status.textContent = 'No se pudo cargar el mapa de este segmento.';
            status.classList.add('error');
        }
    }, 0);
}

function communityPoisFromRecord(record) {
    if (typeof record?.poisJson === 'string' && !record.poisJson.trim()) return [];
    let pois;
    try {
        pois = typeof record?.poisJson === 'string' ? JSON.parse(record.poisJson) : record?.poisJson;
    } catch (error) {
        console.warn('No se pudieron leer los POI publicados de la ruta:', error);
        return [];
    }
    if (!Array.isArray(pois)) return [];
    const files = Array.isArray(record.poiPhotos) ? record.poiPhotos : (record.poiPhotos ? [record.poiPhotos] : []);
    return pois.flatMap(poi => {
        const lat = Number(poi && poi.lat), lng = Number(poi && poi.lng);
        const photoIndex = Number(poi && poi.photoIndex);
        if (!routePoiCoordinatesValid({ lat, lng }) || !Number.isInteger(photoIndex)
            || photoIndex < 0 || photoIndex >= files.length) return [];
        const file = files[photoIndex];
        if (typeof file !== 'string' || !file) return [];
        return [{
            lat,
            lng,
            caption: String(poi.caption || 'Foto de ruta').slice(0, 100),
            photoUrl: `${Cloud.server}/api/files/community_routes/${encodeURIComponent(record.id)}/${encodeURIComponent(file)}`
        }];
    });
}

function renderCommunityElevationProfile(lines, record = null) {
    const section = $('community-detail-elevation');
    const empty = $('community-detail-elevation-empty');
    const chart = $('community-detail-elevation-chart');
    const area = $('community-detail-elevation-area');
    const profileLine = $('community-detail-elevation-line');
    const summary = $('community-detail-elevation-summary');
    if (record && record.indoor === true) {
        section.hidden = true;
        empty.hidden = true;
        chart.setAttribute('hidden', '');
        area.setAttribute('d', '');
        profileLine.setAttribute('d', '');
        summary.textContent = '';
        return;
    }
    const profile = CommunityRouteGeometry.elevationProfile(lines, { bridgeMissingElevation: true });

    section.hidden = false;
    empty.hidden = Boolean(profile);
    if (profile) chart.removeAttribute('hidden');
    else chart.setAttribute('hidden', '');
    area.setAttribute('d', '');
    profileLine.setAttribute('d', '');
    summary.textContent = '';
    if (!profile) return;

    const formatMeters = value => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 }).format(value);
    const recordedAscent = Number(record && record.elevationGain);
    const ascentM = Number.isFinite(recordedAscent) && recordedAscent > 0
        ? recordedAscent
        : profile.ascentM;
    summary.textContent = `${formatMeters(profile.minAltitude)}–${formatMeters(profile.maxAltitude)} m · +${formatMeters(ascentM)} m`;
    const altitudeRange = Math.max(profile.maxAltitude - profile.minAltitude, 1);
    let sampleIndex = 0;
    const linePaths = [], areaPaths = [];
    profile.segments.forEach(segment => {
        const points = segment.map(point => {
            const index = sampleIndex++;
            const x = profile.distanceM > 0
                ? 8 + point.distanceM / profile.distanceM * 344
                : 8 + index / Math.max(profile.sampleCount - 1, 1) * 344;
            const y = 84 - (point.altitude - profile.minAltitude) / altitudeRange * 68;
            return { x, y };
        });
        const path = points.map((point, index) =>
            `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`
        ).join(' ');
        linePaths.push(path);
        areaPaths.push(`${path} L${points[points.length - 1].x.toFixed(1)},92 L${points[0].x.toFixed(1)},92 Z`);
    });
    profileLine.setAttribute('d', linePaths.join(' '));
    area.setAttribute('d', areaPaths.join(' '));
}

function renderCommunityHeartRateZones(data) {
    const section = $('community-detail-hr-zones');
    const empty = $('community-detail-hr-zones-empty');
    const list = $('community-detail-hr-zone-list');
    const summary = $('community-detail-hr-zones-summary');
    section.hidden = !data;
    list.replaceChildren();
    empty.hidden = true;
    summary.textContent = '';
    if (!data) return;

    const measuredSeconds = Number.isFinite(data.measuredSeconds)
        ? Math.max(0, data.measuredSeconds)
        : 0;
    if (!measuredSeconds) {
        empty.textContent = 'Esta ruta no contiene datos de frecuencia cardiaca medidos.';
        empty.hidden = false;
        return;
    }

    summary.textContent = `${fmtDur(measuredSeconds)} con frecuencia cardiaca medida`;
    const heartRateMax = Number(data.heartRateMax);
    if (!Number.isFinite(heartRateMax) || heartRateMax <= 0) {
        empty.textContent = 'Configura tu frecuencia cardiaca máxima para calcular las zonas.';
        empty.hidden = false;
        return;
    }

    const zones = Array.isArray(data.zones) ? data.zones : [];
    if (!zones.length) {
        empty.textContent = 'No hay intervalos suficientes para calcular las zonas.';
        empty.hidden = false;
        return;
    }
    zones.forEach(zone => {
        const seconds = Number.isFinite(zone.seconds) ? Math.max(0, zone.seconds) : 0;
        const row = document.createElement('div');
        row.className = 'community-detail-hr-zone';
        const title = document.createElement('strong');
        title.textContent = zone.label;
        const range = document.createElement('span');
        range.textContent = `${Math.round(heartRateMax * zone.min)}–${Math.min(240, Math.round(heartRateMax * zone.max))} lpm`;
        const duration = document.createElement('span');
        duration.textContent = fmtDur(seconds);
        const progress = document.createElement('progress');
        progress.max = measuredSeconds;
        progress.value = seconds;
        progress.setAttribute('aria-label', `${zone.label}: ${fmtDur(seconds)}`);
        row.append(title, range, duration, progress);
        list.appendChild(row);
    });
}

function renderCommunityActivityChart(samples, indoor, distanceKm, movingTimeSec) {
    const section = $('community-detail-activity');
    const empty = $('community-detail-activity-empty');
    const chart = $('community-detail-activity-chart');
    const distanceLine = $('community-detail-distance-line');
    const speedLine = $('community-detail-speed-line');
    const summary = $('community-detail-activity-summary');
    section.hidden = !indoor;
    empty.hidden = true;
    chart.setAttribute('hidden', '');
    distanceLine.setAttribute('d', '');
    speedLine.setAttribute('d', '');
    summary.textContent = '';
    if (!indoor) return;

    let values = (Array.isArray(samples) ? samples : [])
        .filter(sample => sample && Number.isFinite(sample.elapsedSec) && sample.elapsedSec >= 0
            && Number.isFinite(sample.speedKmh) && sample.speedKmh >= 0 && sample.speedKmh <= 100)
        .slice()
        .sort((left, right) => left.elapsedSec - right.elapsedSec);
    let distanceSamples = [];
    let integratedDistance = 0;
    if (values.length >= 2) {
        distanceSamples = [{ elapsedSec: values[0].elapsedSec, distanceKm: 0 }];
        for (let index = 1; index < values.length; index++) {
            const previous = values[index - 1];
            const current = values[index];
            const elapsed = current.elapsedSec - previous.elapsedSec;
            if (elapsed > 0 && elapsed <= 30) {
                integratedDistance += ((previous.speedKmh + current.speedKmh) / 2) * elapsed / 3600;
            }
            distanceSamples.push({ elapsedSec: current.elapsedSec, distanceKm: integratedDistance });
        }
    }
    let estimatedSpeed = false;
    if (integratedDistance <= 0) {
        const recordedDistance = Number(distanceKm);
        const duration = Number(movingTimeSec);
        if (!Number.isFinite(recordedDistance) || recordedDistance <= 0
            || !Number.isFinite(duration) || duration <= 0) {
            empty.textContent = 'No hay datos suficientes de distancia y tiempo para mostrar el gráfico.';
            empty.hidden = false;
            return;
        }
        const averageSpeed = recordedDistance / duration * 3600;
        values = [
            { elapsedSec: 0, speedKmh: averageSpeed },
            { elapsedSec: duration, speedKmh: averageSpeed }
        ];
        distanceSamples = [
            { elapsedSec: 0, distanceKm: 0 },
            { elapsedSec: duration, distanceKm: recordedDistance }
        ];
        integratedDistance = recordedDistance;
        estimatedSpeed = true;
    }
    const minTime = values[0].elapsedSec;
    const maxTime = values[values.length - 1].elapsedSec;
    const timeRange = Math.max(maxTime - minTime, 1);
    const recordedDistance = Number(distanceKm);
    const distanceScale = Number.isFinite(recordedDistance) && recordedDistance > 0
        ? recordedDistance / integratedDistance
        : 1;
    const totalDistance = Number.isFinite(recordedDistance) && recordedDistance > 0
        ? recordedDistance
        : integratedDistance;
    const maxSpeed = Math.max(...values.map(sample => sample.speedKmh), 1);
    const format = (number, digits) => new Intl.NumberFormat('es-ES', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits
    }).format(number);
    const speedAverage = values.reduce((sum, sample) => sum + sample.speedKmh, 0) / values.length;
    summary.textContent = estimatedSpeed
        ? `${format(totalDistance, 1)} km · Velocidad media estimada ${format(speedAverage, 1)} km/h`
        : `${format(totalDistance, 1)} km · Media ${format(speedAverage, 1)} km/h · Máx. ${format(maxSpeed, 1)} km/h`;
    const xFor = elapsedSec => 8 + (elapsedSec - minTime) / timeRange * 344;
    const linePath = (samples, valueFor, range) => samples.map((sample, index) => {
        const x = xFor(sample.elapsedSec);
        const y = 86 - valueFor(sample) / range * 70;
        return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    distanceLine.setAttribute('d', linePath(
        distanceSamples,
        sample => sample.distanceKm * distanceScale,
        totalDistance
    ));
    speedLine.setAttribute('d', linePath(values, sample => sample.speedKmh, maxSpeed));
    chart.removeAttribute('hidden');
}

function communityElevationLines(record, lines) {
    if (CommunityRouteGeometry.elevationProfile(lines)
        || !record || record.owner !== Cloud.uid
        || typeof savedRoutes === 'undefined' || !Array.isArray(savedRoutes)) return lines;

    const localRoute = savedRoutes.find(route => route.communityRouteId === record.id
        && route.kind !== 'community'
        && Array.isArray(route.points)
        && route.points.some(point => Array.isArray(point)
            && Number.isFinite(point[2]) && point[2] >= -500 && point[2] <= 9000));
    if (!localRoute) return lines;

    const localLines = CommunityRouteGeometry.rawSegments(localRoute.points, true)
        .map(line => CommunityRouteGeometry.simplify(line, 8))
        .filter(line => line.length > 1);
    const publicLines = CommunityRouteGeometry.trimEnds(localLines, CommunityRouteGeometry.TRIM_METERS);
    return CommunityRouteGeometry.elevationProfile(publicLines) ? publicLines : lines;
}

function communityIsDuplicateError(error) {
    return Boolean(error && error.status === 400 && /ya está publicada/i.test(String(error.message || '')));
}

async function submitCommunityRoute() {
    if (!communityShareRoute || !Cloud.loggedIn() || communityPublishing) return;
    const autonomousCommunity = $('community-share-autonomous-community').value;
    const difficulty = $('community-share-difficulty').value;
    if (!autonomousCommunity || !Object.prototype.hasOwnProperty.call(COMMUNITY_DIFFICULTIES, difficulty)
        || !$('community-share-consent').checked) {
        if (!Object.prototype.hasOwnProperty.call(COMMUNITY_DIFFICULTIES, difficulty)) {
            $('community-share-difficulty').focus();
        }
        communitySetStatus('Elige la comunidad autónoma, indica la dificultad y confirma la publicación voluntaria.', true);
        return;
    }
    const button = $('community-submit');
    button.disabled = true;
    communityPublishing = true;
    communitySetStatus('Preparando el trazado y las fotos para publicarlos…');
    try {
        const route = communityShareRoute;
        const privateZones = communityLoadPrivateZones();
        const formData = new FormData();
        const protectedLines = CommunityRouteGeometry.excludeZones(
            CommunityRouteGeometry.prepareUpload(route),
            privateZones,
            COMMUNITY_PRIVATE_ZONE_RADIUS_M
        );
        if (!protectedLines.length) {
            throw new Error('Las zonas privadas ocultan todo el trazado publicable. Quita alguna zona o no publiques esta ruta.');
        }
        const poiData = communityPublicPoiData(route, formData, privateZones, protectedLines);
        formData.append('owner', Cloud.uid);
        formData.append('createdBy', Cloud.nickname);
        formData.append('title', String(route.name || 'Ruta MTB').trim().slice(0, 100));
        formData.append('province', autonomousCommunity);
        formData.append('description', String($('community-share-description').value || '').trim().slice(0, 500));
        formData.append('difficulty', difficulty);
        formData.append('activityType', activityTypeForRoute(route) || 'mtb');
        const performedAt = communityPerformedDate(route);
        if (performedAt) formData.append('performedAt', performedAt);
        const trackJson = JSON.stringify(protectedLines);
        if (trackJson.length > COMMUNITY_MAX_TRACK_JSON_CHARS) {
            throw new Error('El trazado supera el límite de tamaño para publicarlo.');
        }
        formData.append('trackJson', trackJson);
        formData.append('poisJson', poiData.json);
        formData.append('published', 'true');
        if (poiData.skipped) {
            communitySetStatus(`${poiData.count} foto(s) incluidas; ${poiData.skipped} POI se omiten por falta de foto válida, proximidad a los extremos o a una zona privada.`);
        } else {
            communitySetStatus(`${poiData.count} foto(s) se publicarán junto con la ruta; los puntos dentro de zonas privadas se han omitido.`);
        }
        const collectionPath = '/api/collections/community_routes/records';
        let record = null;
        if (route.communityRouteId) {
            try {
                record = await cloudApi(`${collectionPath}/${encodeURIComponent(route.communityRouteId)}`, 'PATCH', formData, { timeoutMs: 60000 });
            } catch (error) {
                if (error.status !== 404) throw error;
            }
        }
        if (!record) record = await cloudApi(collectionPath, 'POST', formData, { timeoutMs: 60000 });
        if (!record || typeof record.id !== 'string' || !record.id) {
            throw new Error('El servidor no devolvió el identificador de la ruta publicada.');
        }
        refreshCommunityPublishedCount();
        const previousCommunityRouteId = route.communityRouteId;
        const previousProvince = route.province;
        const previousPerformedAt = route.performedAt;
        route.communityRouteId = record.id;
        route.province = autonomousCommunity;
        if (performedAt) route.performedAt = performedAt;
        try {
            await DB.put(route);
        } catch (error) {
            if (previousCommunityRouteId === undefined) delete route.communityRouteId;
            else route.communityRouteId = previousCommunityRouteId;
            if (previousProvince === undefined) delete route.province;
            else route.province = previousProvince;
            if (previousPerformedAt === undefined) delete route.performedAt;
            else route.performedAt = previousPerformedAt;
            console.warn('La ruta se publicó, pero no se pudo actualizar el contador local:', error);
            communitySetStatus('Ruta publicada, pero no se pudo actualizar el contador en este dispositivo.', true);
            toast('Ruta publicada, pero no se pudo actualizar el contador local.', 6000);
            button.textContent = 'Publicada';
            setTimeout(closeCommunityDialog, 1400);
            return record;
        }
        renderSavedRoutes();
        const refreshCommunitySearch = communitySearchActive;
        const searchRefreshed = refreshCommunitySearch ? await loadCommunityRoutes() : true;
        communitySetStatus(refreshCommunitySearch && !searchRefreshed
            ? 'Ruta publicada. No se pudo actualizar la búsqueda; vuelve a buscar para refrescar el contador.'
            : 'Ruta publicada. Ya aparece en el mapa comunitario.');
        toast(`Ruta publicada${poiData.count ? ` con ${poiData.count} foto(s)` : ''} en la comunidad.`);
        button.textContent = 'Publicada';
        setTimeout(closeCommunityDialog, 1400);
        return record;
    } catch (error) {
        console.warn('No se pudo proponer la ruta a la comunidad:', error);
        if (communityIsDuplicateError(error)) {
            communitySetStatus('Esta ruta ya está publicada en la comunidad; no se admiten duplicados.', true);
            button.disabled = false;
            return null;
        }
        communitySetStatus(error.status === 404
            ? 'Falta instalar la colección community_routes en el servidor. Consulta CONFIGURAR-RUTAS-COMUNIDAD.md.'
            : error.status === 400
                ? `PocketBase rechazó la ruta: ${error.message || 'solicitud no válida'}. Revisa los límites de los campos de community_routes y aplica las migraciones; consulta CONFIGURAR-RUTAS-COMUNIDAD.md.`
                : 'No se pudo enviar la ruta: ' + (error.message || 'error de conexión'), true);
        button.disabled = false;
    } finally {
        communityPublishing = false;
    }
}

async function loadCommunityFavorites() {
    if (!requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return false;
    if (!Cloud.loggedIn()) {
        communitySetStatus('Inicia sesión para consultar tus rutas favoritas.', true);
        return;
    }
    if (!navigator.onLine) {
        communitySetStatus('Conéctate para cargar tus rutas favoritas.', true);
        return;
    }
    const button = $('community-favorites-show');
    communitySearchActive = false;
    button.disabled = true;
    communitySetStatus('Cargando tus favoritas…');
    try {
        const filter = `owner = "${Cloud.uid}"`;
        const favoriteUrl = includePerformedAt => {
            const fields = [
                'id', 'route', 'expand.route.id', 'expand.route.owner', 'expand.route.title',
                'expand.route.province', ...(includePerformedAt ? ['expand.route.performedAt'] : []),
                'expand.route.locality', 'expand.route.description', 'expand.route.difficulty',
                'expand.route.activityType', 'expand.route.distanceKm', 'expand.route.elevationGain',
                'expand.route.movingTimeSec', 'expand.route.trackJson', 'expand.route.poisJson',
                'expand.route.poiPhotos'
            ].join(',');
            return `/api/collections/community_route_favorites/records?page=1&perPage=100&expand=route&fields=${fields}&filter=${encodeURIComponent(filter)}`;
        };
        let response;
        try {
            response = await cloudApi(favoriteUrl(true));
        } catch (error) {
            if (error.status !== 400) throw error;
            response = await cloudApi(favoriteUrl(false));
        }
        if (!Cloud.loggedIn()) {
            communityHandleAccountStateChange();
            return false;
        }
        communityCatalogRoutes = (Array.isArray(response.items) ? response.items : [])
            .map(item => item.expand && item.expand.route)
            .filter(record => record && CommunityRouteGeometry.recordLines(record));
        communityCatalogRoutes.forEach(record => { record.proximityKm = null; });
        renderCommunityRoutes(communityCatalogRoutes);
        communitySetStatus(communityCatalogRoutes.length
            ? `${communityCatalogRoutes.length} ruta(s) guardadas en favoritos.`
            : 'Aún no tienes rutas comunitarias favoritas.');
    } catch (error) {
        console.warn('No se pudieron cargar las rutas favoritas:', error);
        communitySetStatus(communitySocialError(error, 'community_route_favorites'), true);
    } finally {
        button.disabled = false;
    }
}

function communityPointsForApp(lines) {
    const points = [];
    lines.forEach(line => line.forEach((coord, index) => {
        points.push([
            coord[0],
            coord[1],
            CommunityRouteGeometry.elevationValue(coord),
            null,
            null,
            index === 0 && points.length ? 1 : null
        ]);
    }));
    return points;
}

function communityLocalRoute(record, lines) {
    return {
        id: record.id,
        name: record.title,
        kind: 'community',
        description: record.description || '',
        performedAt: /^\d{4}-\d{2}-\d{2}$/.test(String(record.performedAt || '').slice(0, 10))
            ? String(record.performedAt).slice(0, 10)
            : '',
        province: communityAutonomousCommunity(record.province),
        locality: record.locality || '',
        difficulty: record.difficulty || '',
        points: communityPointsForApp(lines),
        pois: communityPoisFromRecord(record),
        startedAt: communityStartedAt(record.performedAt),
        distanceKm: Number(record.distanceKm) || 0,
        elevationGain: Number(record.elevationGain) || 0,
        activityType: record.activityType || 'mtb'
    };
}

async function saveCommunityOffline(record, lines) {
    if (!requireSignedIn('Inicia sesión o crea una cuenta para guardar rutas comunitarias.')) return false;
    const existing = savedRoutes.find(route => route.communityRouteId === record.id);
    if (existing) {
        toast('Esta ruta ya está guardada en este dispositivo.');
        return;
    }
    const id = Date.now();
    const route = communityLocalRoute(record, lines);
    route.id = id;
    route.communityRouteId = record.id;
    route.kind = 'imported';
    route.movingTimeSec = 0;
    route.dirty = true;
    if (!requireSignedIn('Inicia sesión o crea una cuenta para guardar rutas comunitarias.')) return false;
    route.accountOwnerIdentity = Cloud.localAccountIdentity;
    route.localDataScope = 'account';
    try {
        await DB.put(route);
        savedRoutes.unshift(route);
        renderSavedRoutes();
    } catch (error) {
        console.warn('No se pudo guardar la ruta comunitaria:', error);
        toast('No se pudo guardar la ruta en este dispositivo.');
        return;
    }
    let unavailablePhotos = 0, downloadedPhotos = 0;
    for (const poi of route.pois) {
        let timer = null;
        try {
            const controller = new AbortController();
            timer = setTimeout(() => controller.abort(), 10000);
            const response = await fetch(poi.photoUrl, { signal: controller.signal });
            if (!response.ok) throw new Error(`El servidor respondió ${response.status}`);
            poi.photo = await response.blob();
            delete poi.photoUrl;
            downloadedPhotos++;
            clearTimeout(timer);
        } catch (error) {
            clearTimeout(timer);
            unavailablePhotos++;
            console.warn('No se pudo guardar una foto de la ruta para uso sin conexión:', error);
        }
    }
    if (downloadedPhotos) {
        try {
            await DB.put(route);
        } catch (error) {
            console.warn('No se pudieron guardar las fotos descargadas de la ruta:', error);
            unavailablePhotos += downloadedPhotos;
        }
        renderSavedRoutes();
    }
    toast(unavailablePhotos
        ? `Ruta guardada sin conexi\u00f3n. ${unavailablePhotos} foto(s) necesitar\u00e1n internet para mostrarse.`
        : 'Ruta guardada para seguirla sin conexi\u00f3n.');
}

function communityPublicPoiData(route, formData, privateZones = communityLoadPrivateZones(), publicLines = null) {
    const sourcePois = Array.isArray(route.pois) ? route.pois : [];
    const segments = CommunityRouteGeometry.rawSegments(route.points);
    const endpoints = Array.isArray(publicLines) && publicLines.length
        ? [publicLines[0][0], publicLines[publicLines.length - 1][publicLines[publicLines.length - 1].length - 1]]
        : segments.length
        ? [segments[0][0], segments[segments.length - 1][segments[segments.length - 1].length - 1]]
        : [];
    const pois = [];
    let skipped = 0;
    sourcePois.forEach(poi => {
        if (!routePoiCoordinatesValid(poi) || !(poi.photo instanceof Blob)
            || poi.photo.size > ROUTE_POI_MAX_FILE_BYTES || poi.photo.type !== 'image/jpeg'
            || endpoints.some(endpoint => CommunityRouteGeometry.distance([poi.lat, poi.lng], endpoint)
                < CommunityRouteGeometry.TRIM_METERS)
            || privateZones.some(zone => CommunityRouteGeometry.distance([poi.lat, poi.lng], [zone.lat, zone.lng])
                <= COMMUNITY_PRIVATE_ZONE_RADIUS_M)) {
            skipped++;
            return;
        }
        const photoIndex = pois.length;
        if (photoIndex >= ROUTE_POI_MAX_PHOTOS) { skipped++; return; }
        formData.append('poiPhotos', poi.photo, `poi-${photoIndex + 1}.jpg`);
        pois.push({
            lat: poi.lat,
            lng: poi.lng,
            caption: String(poi.caption || 'Foto de ruta').slice(0, 100),
            photoIndex
        });
    });
    return { json: JSON.stringify(pois), count: pois.length, skipped };
}

function communityPopup(record, lines) {
    const box = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = record.title || 'Ruta de la comunidad';
    const info = document.createElement('p');
    const elevationGain = Number(record.elevationGain);
    const elevationLabel = elevationGain > 0
        ? `+${Math.round(elevationGain)} m`
        : 'desnivel no disponible';
    info.textContent = communityAutonomousCommunity(record.province) + ' · ' +
        ((Number(record.distanceKm) || 0).toFixed(1)) + ' km · ' + elevationLabel;
    const follow = document.createElement('button');
    follow.type = 'button';
    follow.textContent = 'Seguir ruta';
    follow.className = 'btn';
    follow.addEventListener('click', () => {
        if (requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) {
            followRoute(communityLocalRoute(record, lines));
        }
    });
    const save = document.createElement('button');
    save.type = 'button';
    save.textContent = 'Guardar sin conexión';
    save.className = 'btn secondary';
    save.addEventListener('click', () => saveCommunityOffline(record, lines));
    box.append(title, info, follow, save);
    return box;
}

function toggleCommunityRoute(record, lines, button) {
    if (!requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return;
    if (!map) return;
    const oldLayer = communityVisibleLayers.get(record.id);
    if (oldLayer) {
        map.removeLayer(oldLayer);
        communityVisibleLayers.delete(record.id);
        button.textContent = 'Mostrar en mapa';
        return;
    }
    const layer = L.polyline(lines, { color: '#e040fb', weight: 5, opacity: 0.85 });
    layer.on('click', event => {
        L.popup().setLatLng(event.latlng).setContent(communityPopup(record, lines)).openOn(map);
    });
    layer.addTo(map);
    communityVisibleLayers.set(record.id, layer);
    button.textContent = 'Quitar del mapa';
    const bounds = layer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    goToPage(0);
    closeCommunityDialog();
}

function renderCommunityRoutes(records) {
    const list = $('community-route-list');
    if (typeof clearRouteCardMaps === 'function') clearRouteCardMaps(list);
    list.replaceChildren();
    if (!records.length) {
        const empty = document.createElement('p');
        empty.className = 'community-empty';
        empty.textContent = 'No hay rutas publicadas con estos filtros.';
        list.append(empty);
        updateCommunityRoutesCount();
        return;
    }
    const sortedRecords = records.slice().sort((a, b) => {
        const aDistance = Number(a.proximityKm), bDistance = Number(b.proximityKm);
        const aHasDistance = a.proximityKm != null && Number.isFinite(aDistance);
        const bHasDistance = b.proximityKm != null && Number.isFinite(bDistance);
        if (aHasDistance && bHasDistance) return aDistance - bDistance;
        if (aHasDistance) return -1;
        if (bHasDistance) return 1;
        return 0;
    });
    sortedRecords.forEach(record => {
        const lines = CommunityRouteGeometry.recordLines(record);
        if (!lines) return;
        const card = document.createElement('article');
        card.className = 'community-route-card route-card-designed';
        const activity = ACTIVITY_TYPES[record.activityType || 'mtb'];
        const cover = document.createElement('div');
        cover.className = 'route-card-cover';
        if (typeof createRouteCardMap === 'function') {
            const route = communityLocalRoute(record, lines);
            const mapPreview = createRouteCardMap(route);
            if (mapPreview) {
                cover.appendChild(mapPreview);
                if (typeof observeRouteCardMap === 'function') observeRouteCardMap(mapPreview, route);
            }
        }
        if (!cover.children.length) {
            const coverIcon = document.createElement('span');
            coverIcon.className = 'route-cover-icon';
            coverIcon.setAttribute('aria-hidden', 'true');
            coverIcon.textContent = activity ? activity.icon : '📍';
            cover.appendChild(coverIcon);
        }
        const meta = document.createElement('div');
        meta.className = 'community-route-meta';
        const metaTop = document.createElement('div');
        metaTop.className = 'community-route-meta-top';
        const dateBadge = document.createElement('span');
        dateBadge.className = 'route-card-date';
        const performedAt = String(record.performedAt || '').slice(0, 10);
        dateBadge.textContent = /^\d{4}-\d{2}-\d{2}$/.test(performedAt)
            ? (typeof fmtDate === 'function' ? fmtDate(performedAt) : performedAt)
            : 'Comunidad';
        const statusBadge = document.createElement('span');
        statusBadge.className = 'route-card-completed is-community';
        statusBadge.textContent = COMMUNITY_DIFFICULTIES[record.difficulty] || 'Publicada';
        metaTop.append(dateBadge, statusBadge);
        const overlayActivity = document.createElement('span');
        overlayActivity.className = 'route-card-activity';
        overlayActivity.textContent = activity ? activity.label : 'Ruta';
        const heading = document.createElement('button');
        heading.type = 'button';
        heading.className = 'community-route-title route-detail-trigger';
        heading.textContent = record.title || 'Ruta de la comunidad';
        heading.addEventListener('click', () => openCommunityDetail(record, lines));
        const titleRow = document.createElement('div');
        titleRow.className = 'route-card-title-row';
        titleRow.append(heading);
        meta.append(metaTop, overlayActivity, titleRow);

        const facts = document.createElement('p');
        facts.className = 'community-route-facts';
        const poiCount = communityPoisFromRecord(record).length;
        const difficulty = COMMUNITY_DIFFICULTIES[record.difficulty];
        const location = [record.locality, communityAutonomousCommunity(record.province)]
            .filter(Boolean).join(', ');
        facts.textContent = [
            record.createdBy ? `Por ${record.createdBy}` : '',
            record.proximityKm != null ? `A ${record.proximityKm.toFixed(1)} km` : '',
            location,
            poiCount ? `📷 ${poiCount} POI` : ''
        ].filter(Boolean).join(' · ');
        facts.hidden = !facts.textContent;

        const metrics = document.createElement('div');
        metrics.className = 'route-card-metrics route-card-metrics-three community-route-metrics';
        const distanceKm = Number(record.distanceKm);
        const elevationGain = Number(record.elevationGain);
        [
            [Number.isFinite(distanceKm) ? distanceKm.toFixed(1) : '—', 'Distancia (km)', 'pin'],
            [elevationGain > 0 ? `+${Math.round(elevationGain)}` : '—', 'Desnivel (m)', 'mountain'],
            [difficulty || '—', 'Dificultad', 'speed']
        ].forEach(([value, label, icon]) => {
            const metric = document.createElement('div');
            metric.className = `route-card-metric route-card-metric-${icon}`;
            const marker = document.createElement('span');
            marker.className = 'route-card-metric-icon';
            marker.setAttribute('aria-hidden', 'true');
            marker.textContent = icon === 'pin' ? '⌁' : icon === 'mountain' ? '▲' : '◔';
            const strong = document.createElement('strong');
            strong.textContent = value;
            const caption = document.createElement('span');
            caption.textContent = label;
            metric.append(marker, strong, caption);
            metrics.appendChild(metric);
        });

        const actions = document.createElement('div');
        actions.className = 'community-route-actions';
        const show = document.createElement('button');
        show.type = 'button';
        show.className = 'btn secondary';
        show.textContent = communityVisibleLayers.has(record.id) ? 'Quitar del mapa' : 'Mostrar en mapa';
        show.addEventListener('click', () => toggleCommunityRoute(record, lines, show));
        const follow = document.createElement('button');
        follow.type = 'button';
        follow.className = 'btn';
        follow.textContent = 'Seguir';
        follow.addEventListener('click', () => {
            if (!requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) return;
            followRoute(communityLocalRoute(record, lines));
            closeCommunityDialog();
        });
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'btn secondary';
        save.textContent = 'Guardar';
        save.addEventListener('click', () => saveCommunityOffline(record, lines));
        const gpx = document.createElement('button');
        gpx.type = 'button';
        gpx.className = 'btn secondary';
        gpx.textContent = 'Descargar GPX';
        gpx.addEventListener('click', () => {
            if (!requireSignedIn('Inicia sesión o crea una cuenta para descargar rutas comunitarias.')) return;
            const route = communityLocalRoute(record, lines);
            const filename = String(record.title || 'ruta-comunitaria')
                .replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]+/g, '_').trim() || 'ruta-comunitaria';
            download(`${filename}.gpx`, routeToGpx(route), 'application/gpx+xml');
        });
        actions.append(show, follow, save, gpx);
        const body = document.createElement('div');
        body.className = 'route-card-body community-route-body';
        body.append(meta, metrics, facts);
        card.append(cover, body, actions);
        list.append(card);
    });
    updateCommunityRoutesCount();
}

function escapeCommunityFilterValue(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function readCommunitySearchCache(
    activity, radiusKm, searchPosition, community, author, difficulty, minAscent, server
) {
    try {
        const cache = await DB.kvGet(COMMUNITY_SEARCH_CACHE_KEY);
        if (!cache || cache.server !== server || cache.activity !== activity || cache.radiusKm !== radiusKm
            || (cache.community || '') !== community
            || (cache.author || '') !== author
            || cache.difficulty !== difficulty || cache.minAscent !== minAscent
            || Date.now() - cache.savedAt > COMMUNITY_SEARCH_CACHE_MAX_AGE_MS
            || !Array.isArray(cache.routes)) return null;
        if (searchPosition && (!Array.isArray(cache.position) || CommunityRouteGeometry.distanceToBounds(searchPosition, {
            minLat: cache.position[0], maxLat: cache.position[0],
            minLng: cache.position[1], maxLng: cache.position[1]
        }) > 5)) return null;
        if (!searchPosition) return { routes: cache.routes.slice(0, COMMUNITY_MAX_RESULTS), savedAt: cache.savedAt };
        const routes = cache.routes.map(route => {
            const lines = CommunityRouteGeometry.recordLines(route);
            if (!lines) return null;
            const proximityKm = CommunityRouteGeometry.distanceToRoute(searchPosition, lines) / 1000;
            return proximityKm <= radiusKm ? { ...route, proximityKm } : null;
        }).filter(Boolean).sort((a, b) => a.proximityKm - b.proximityKm).slice(0, COMMUNITY_MAX_RESULTS);
        return { routes, savedAt: cache.savedAt };
    } catch (error) {
        console.warn('No se pudo leer la búsqueda comunitaria guardada:', error);
        return null;
    }
}

async function communityFetchRouteMetadata(page, filter, includeBounds, isCurrentSearch) {
    const baseFields = ['id', 'owner', 'title', 'province', 'locality', 'difficulty', 'activityType',
        'distanceKm', 'elevationGain', 'movingTimeSec'];
    const fields = includeBounds ? [...baseFields, 'minLat', 'maxLat', 'minLng', 'maxLng'] : baseFields;
    const url = requestedFields => '/api/collections/community_routes/records?page=' + page +
        '&perPage=' + COMMUNITY_PAGE_SIZE + '&sort=-id&fields=' + requestedFields.join(',')
        + '&filter=' + encodeURIComponent(filter);
    try {
        return await cloudApi(url(['id', 'owner', 'createdBy', 'title', 'province', 'performedAt', 'locality', 'difficulty',
            'activityType', 'distanceKm', 'elevationGain', 'movingTimeSec',
            ...(includeBounds ? ['minLat', 'maxLat', 'minLng', 'maxLng'] : [])]));
    } catch (error) {
        if (error.status !== 400 || !isCurrentSearch()) throw error;
        return cloudApi(url(fields));
    }
}

async function loadCommunityRoutes() {
    if (!requireSignedIn('Inicia sesión o crea una cuenta para ver rutas comunitarias.')) {
        $('community-search').disabled = false;
        communityHandleAccountStateChange();
        return false;
    }
    const requestId = ++communitySearchRequest;
    const button = $('community-search');
    const server = Cloud.server;
    const uid = Cloud.uid;
    const authGeneration = Cloud.authGeneration;
    const isCurrentSearch = () => requestId === communitySearchRequest
        && Cloud.loggedIn()
        && Cloud.server === server
        && Cloud.uid === uid
        && Cloud.authGeneration === authGeneration;
    refreshCommunityPublishedCount();
    const searchPosition = lastLat === null || lastLon === null ? null : [lastLat, lastLon];
    const autonomousCommunity = $('community-autonomous-community-search').value;
    const authorInput = $('community-author-search').value.trim().slice(0, 32);
    const author = communityNicknameKey(authorInput);
    const difficulty = $('community-difficulty').value;
    const minAscent = Number($('community-ascent').value) || 0;
    if (!searchPosition && !autonomousCommunity && !author) {
        button.disabled = false;
        communitySearchActive = false;
        communityCatalogRoutes = [];
        renderCommunityRoutes(communityCatalogRoutes);
        communitySetStatus('Activa el GPS, elige una comunidad autónoma o busca por usuario para encontrar rutas.', true);
        if (typeof requestCurrentGpsFix === 'function') requestCurrentGpsFix();
        return false;
    }
    communitySearchActive = true;
    const activity = $('community-activity').value;
    const radiusKm = Number($('community-radius').value) || 25;
    const cached = await readCommunitySearchCache(
        activity, radiusKm, searchPosition, autonomousCommunity, author, difficulty, minAscent, server
    );
    if (!Cloud.loggedIn()) {
        if (requestId === communitySearchRequest) button.disabled = false;
        communityHandleAccountStateChange();
        return false;
    }
    if (!isCurrentSearch()) {
        if (requestId === communitySearchRequest) button.disabled = false;
        return false;
    }
    let displayedCache = false;
    if (cached) {
        communityCatalogRoutes = cached.routes;
        renderCommunityRoutes(communityCatalogRoutes);
        displayedCache = true;
    }
    if (!navigator.onLine) {
        communitySetStatus(cached
            ? `Mostrando ${cached.routes.length} rutas guardadas sin conexión (búsqueda del ${new Date(cached.savedAt).toLocaleDateString('es-ES')}).`
            : 'El catálogo necesita conexión. Las rutas guardadas sí están disponibles sin conexión.', !cached);
        if (!cached) {
            communityCatalogRoutes = [];
            renderCommunityRoutes(communityCatalogRoutes);
        }
        if (isCurrentSearch()) button.disabled = false;
        return false;
    }
    button.disabled = true;
    communitySetStatus(displayedCache ? 'Mostrando resultados guardados mientras se actualiza la búsqueda…' : 'Buscando rutas cercanas…');
    try {
        const filters = ['published = true'];
        if (searchPosition) {
            const latDelta = radiusKm / 110.574;
            const lonDelta = Math.min(180, radiusKm / (111.32 * Math.max(0.05, Math.cos(searchPosition[0] * Math.PI / 180))));
            const south = Math.max(-90, searchPosition[0] - latDelta);
            const north = Math.min(90, searchPosition[0] + latDelta);
            const west = Math.max(-180, searchPosition[1] - lonDelta);
            const east = Math.min(180, searchPosition[1] + lonDelta);
            filters.push(`minLat <= ${north.toFixed(6)}`, `maxLat >= ${south.toFixed(6)}`,
                `minLng <= ${east.toFixed(6)}`, `maxLng >= ${west.toFixed(6)}`);
        }
        if (activity) filters.push('activityType = "' + activity.replace(/"/g, '\\"') + '"');
        if (autonomousCommunity) filters.push(communityAutonomousCommunityFilter(autonomousCommunity));
        if (author) filters.push(`owner.nicknameKey ~ "${escapeCommunityFilterValue(author)}"`);
        if (difficulty) filters.push(`difficulty = "${difficulty}"`);
        if (minAscent) filters.push(`elevationGain >= ${minAscent}`);
        const filter = filters.join(' && ');
        const metadata = [];
        let page = 1, totalPages = 1;
        let metadataWithoutBounds = false;
        try {
            do {
                const result = await communityFetchRouteMetadata(page, filter, true, isCurrentSearch);
                if (!isCurrentSearch()) return false;
                if (Array.isArray(result.items)) {
                    metadata.push(...result.items.slice(0, COMMUNITY_MAX_METADATA_CANDIDATES - metadata.length));
                }
                totalPages = Number(result.totalPages) || 1;
                page++;
            } while (page <= totalPages && metadata.length < COMMUNITY_MAX_METADATA_CANDIDATES);
        } catch (error) {
            // Esquemas de PocketBase antiguos pueden no tener los campos de índice geográfico.
            // Reintenta sin esos campos; la distancia exacta se valida luego contra el GPX.
            if (error.status !== 400 || !searchPosition || !isCurrentSearch()) throw error;
            metadata.length = 0;
            page = 1;
            totalPages = 1;
            metadataWithoutBounds = true;
            const compatibleFilters = filters.filter(item => !/^(minLat|maxLat|minLng|maxLng)\s*[<>=]/.test(item));
            const compatibleFilter = compatibleFilters.join(' && ');
            do {
                const result = await communityFetchRouteMetadata(page, compatibleFilter, false, isCurrentSearch);
                if (!isCurrentSearch()) return false;
                if (Array.isArray(result.items)) {
                    metadata.push(...result.items.slice(0, COMMUNITY_MAX_METADATA_CANDIDATES - metadata.length));
                }
                totalPages = Number(result.totalPages) || 1;
                page++;
            } while (page <= totalPages && metadata.length < COMMUNITY_MAX_METADATA_CANDIDATES);
            console.warn('El catálogo no tiene índices geográficos; se comprobará el radio leyendo los trazados.');
        }

        // Incluye un conjunto acotado de rutas anteriores a los campos espaciales nuevos.
        const indexedIds = new Set(metadata.map(record => record.id));
        const legacyFilter = ['published = true'];
        if (searchPosition && !metadataWithoutBounds) {
            // Las rutas ya publicadas antes de instalar el hook pueden tener la caja a 0,0,0,0.
            // Trátalas como antiguas sin índice y decide por distancia leyendo su trazado.
            legacyFilter.push('(minLat = null || maxLat = null || minLng = null || maxLng = null || (minLat = 0 && maxLat = 0 && minLng = 0 && maxLng = 0))');
        }
        if (activity) legacyFilter.push('activityType = "' + activity.replace(/"/g, '\\"') + '"');
        if (autonomousCommunity) legacyFilter.push(communityAutonomousCommunityFilter(autonomousCommunity));
        if (author) legacyFilter.push(`owner.nicknameKey ~ "${escapeCommunityFilterValue(author)}"`);
        if (difficulty) legacyFilter.push(`difficulty = "${difficulty}"`);
        if (minAscent) legacyFilter.push(`elevationGain >= ${minAscent}`);
        const legacyResult = !searchPosition || metadataWithoutBounds
            ? { items: [], totalItems: 0 }
            : await cloudApi('/api/collections/community_routes/records?page=1&perPage=100&sort=-id&fields=id,owner,createdBy,title,province,locality,difficulty,activityType,distanceKm,elevationGain,movingTimeSec&filter=' + encodeURIComponent(legacyFilter.join(' && ')));
        if (!isCurrentSearch()) return false;
        const legacyRoutes = (legacyResult.items || []).filter(record => !indexedIds.has(record.id));
        const legacyTruncated = Number(legacyResult.totalItems) > legacyRoutes.length;

        const candidates = metadata.map(record => ({
            ...record,
            boundsDistanceKm: searchPosition ? CommunityRouteGeometry.distanceToBounds(searchPosition, record) : 0,
            indexed: true
        })).filter(record => !searchPosition || record.boundsDistanceKm <= radiusKm)
            .concat(legacyRoutes.map(record => ({ ...record, boundsDistanceKm: 0, indexed: false })))
            .sort((a, b) => a.boundsDistanceKm - b.boundsDistanceKm);

        const nearbyRoutes = [];
        let checked = 0, tracksComplete = false;
        while (checked < candidates.length && checked < COMMUNITY_MAX_TRACKS_TO_CHECK) {
            const batch = candidates.slice(checked, Math.min(checked + COMMUNITY_TRACK_BATCH_SIZE, COMMUNITY_MAX_TRACKS_TO_CHECK));
            const results = await Promise.allSettled(batch.map(async record => {
                const detail = await cloudApi(`/api/collections/community_routes/records/${encodeURIComponent(record.id)}?fields=trackJson`);
                const fullRecord = { ...record, trackJson: detail.trackJson };
                const lines = CommunityRouteGeometry.recordLines(fullRecord);
                if (!lines) return null;
                if (!searchPosition) return fullRecord;
                const proximityKm = CommunityRouteGeometry.distanceToRoute(searchPosition, lines) / 1000;
                return proximityKm <= radiusKm ? { ...fullRecord, proximityKm } : null;
            }));
            if (!isCurrentSearch()) return false;
            checked += batch.length;
            results.forEach(result => {
                if (result.status === 'fulfilled' && result.value) nearbyRoutes.push(result.value);
                else if (result.status === 'rejected') console.warn('No se pudo cargar un trazado candidato:', result.reason);
            });
            nearbyRoutes.sort((a, b) => searchPosition
                ? a.proximityKm - b.proximityKm
                : String(a.title || '').localeCompare(String(b.title || ''), 'es'));
            const nextCandidate = candidates[checked];
            if (nearbyRoutes.length >= COMMUNITY_MAX_RESULTS
                && (!nextCandidate || nextCandidate.boundsDistanceKm > nearbyRoutes[COMMUNITY_MAX_RESULTS - 1].proximityKm)) {
                tracksComplete = true;
                break;
            }
        }
        if (checked >= candidates.length) tracksComplete = true;
        const metadataTruncated = metadata.length >= COMMUNITY_MAX_METADATA_CANDIDATES && page <= totalPages;
        const searchLimited = metadataTruncated || legacyTruncated || (!tracksComplete && checked < candidates.length);
        if (!Cloud.loggedIn()) {
            communityHandleAccountStateChange();
            return false;
        }
        if (!isCurrentSearch()) return false;
        communityCatalogRoutes = nearbyRoutes.slice(0, COMMUNITY_MAX_RESULTS);
        renderCommunityRoutes(communityCatalogRoutes);
        DB.kvSet(COMMUNITY_SEARCH_CACHE_KEY, {
            server, activity, radiusKm, position: searchPosition, community: autonomousCommunity,
            author, difficulty, minAscent, savedAt: Date.now(),
            routes: communityCatalogRoutes
        }).catch(error => console.warn('No se pudo guardar la búsqueda comunitaria:', error));
        const searchContext = [
            autonomousCommunity ? `en ${autonomousCommunity}` : '',
            author ? `por «${authorInput}»` : ''
        ].filter(Boolean).join(' y ');
        communitySetStatus(searchLimited
            ? `${communityCatalogRoutes.length} rutas encontradas en una búsqueda limitada a ${checked} trazados. Reduce los filtros para afinar los resultados.`
            : nearbyRoutes.length >= COMMUNITY_MAX_RESULTS
                ? searchPosition
                    ? `Mostrando las ${COMMUNITY_MAX_RESULTS} rutas más cercanas dentro de ${radiusKm} km${searchContext ? `, ${searchContext}` : ''}.`
                    : `Mostrando ${COMMUNITY_MAX_RESULTS} rutas${searchContext ? ` ${searchContext}` : ''}.`
                : nearbyRoutes.length
                ? searchPosition
                    ? `${nearbyRoutes.length} rutas cercanas${searchContext ? ` ${searchContext}` : ''}. Puedes abrir el detalle, mostrarlas en el mapa, seguirlas o guardarlas.`
                    : `${nearbyRoutes.length} rutas encontradas${searchContext ? ` ${searchContext}` : ''}.`
                : searchPosition
                    ? `No hay rutas publicadas dentro de ${radiusKm} km${searchContext ? ` ${searchContext}` : ''} con estos filtros.`
                    : `No hay rutas publicadas${searchContext ? ` ${searchContext}` : ''} con estos filtros.`);
        return true;
    } catch (error) {
        if (!Cloud.loggedIn()) {
            communityHandleAccountStateChange();
            return false;
        }
        if (!isCurrentSearch()) return false;
        console.warn('No se pudo cargar el catálogo comunitario:', error);
        communitySetStatus(error.status === 404
            ? 'El servidor aún no tiene la colección community_routes instalada.'
            : 'No se pudo cargar el catálogo: ' + (error.message || 'error de conexión'), true);
        if (!displayedCache) {
            communityCatalogRoutes = [];
            renderCommunityRoutes(communityCatalogRoutes);
        }
        return false;
    } finally {
        if (requestId === communitySearchRequest) button.disabled = false;
    }
}
function initCommunityRoutes() {
    communityFillActivities($('community-activity'));
    communityFillAutonomousCommunities($('community-share-autonomous-community'));
    communityFillAutonomousCommunities($('community-autonomous-community-search'), 'Todas las comunidades');
    $('community-close').addEventListener('click', closeCommunityDialog);
    $('community-dialog').addEventListener('click', communityHandleDetailTap, true);
    $('community-dialog').addEventListener('click', event => {
        if (event.target === $('community-dialog')) closeCommunityDialog();
    });
    $('community-search').addEventListener('click', loadCommunityRoutes);
    $('community-favorites-show').addEventListener('click', loadCommunityFavorites);
    $('community-submit').addEventListener('click', submitCommunityRoute);
    $('community-private-zone-add').addEventListener('click', communityAddPrivateZone);
    $('community-back').addEventListener('click', openCommunityCatalog);
    $('community-detail-back').addEventListener('click', () => communityDetailBackAction());
    $('community-detail-follow').addEventListener('click', () => {
        if (communityDetailFollowAction) communityDetailFollowAction();
    });
    $('community-segment-map-back').addEventListener('click', closeCommunityDialog);
    $('community-create-segment').addEventListener('click', communityBeginSegmentCreationIfLoaded);
    $('community-segment-cancel').addEventListener('click', communityCancelSegmentCreationIfLoaded);
    $('community-segment-submit').addEventListener('click', communitySubmitSegmentIfLoaded);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !$('community-dialog').hidden) closeCommunityDialog();
    });
}

initCommunityRoutes();
