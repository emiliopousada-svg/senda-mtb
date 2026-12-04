'use strict';

//  FUENTES DE AGUA Y PARADAS EN BARES
// ============================================================
let savedFountains = [];
try { savedFountains = JSON.parse(localStorage.getItem('mtb_pro_saved_fountains') || '[]'); }
catch (error) {
    if (typeof console !== 'undefined') console.warn('No se pudieron leer los puntos guardados en el dispositivo:', error);
}
// Elimina los puntos importados (archivo/OSM) de versiones anteriores; la función ya no existe.
if (savedFountains.some(p => p && p.type === 'imported')) {
    savedFountains = savedFountains.filter(p => !(p && p.type === 'imported'));
    try { localStorage.setItem('mtb_pro_saved_fountains', JSON.stringify(savedFountains)); } catch (e) {}
}
let poiMarkerGroup = null;
const poiVisibleCategories = new Set();
let offlineOsmPois = [];
let poiOsmAttributionVisible = false;
const POI_OSM_ATTRIBUTION = 'POI: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

function persistFountains() {
    try {
        localStorage.setItem('mtb_pro_saved_fountains', JSON.stringify(savedFountains));
        return true;
    } catch (e) {
        toast('No se pudo guardar el punto en el dispositivo');
        return false;
    }
}

let poiSyncRunning = false, poiSyncRetryAfter = 0, poiSyncLastError = '';
const POI_FULL_AUDIT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const POI_SYNC_CURSOR_OVERLAP_MS = 5000;

function pendingSharedPoiCount() {
    return savedFountains.filter(poi => poi && !poi.localOnly && !poi.remoteId).length;
}

function poiSyncPendingMessage() {
    if (!Cloud.server) return 'Configura el servidor para compartirlo.';
    if (!Cloud.loggedIn()) return 'Inicia sesión para compartirlo.';
    if (!navigator.onLine) return 'Se compartirá al recuperar la conexión.';
    if (!Cloud.nickname) return 'Añade un apodo a tu cuenta para compartirlo.';
    if (poiSyncRunning) return 'La sincronización sigue en curso.';
    if (poiSyncLastError) return `No se pudo guardar en PocketBase (${poiSyncLastError}); se reintentará.`;
    return 'Pulsa «Sincronizar» en Perfil y ajustes para reintentarlo.';
}

function newPoiClientId(id) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(4));
    const suffix = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${id}-${suffix}`;
}

function poiSyncStorageKey(name) {
    return `mtb_pro_${name}_${encodeURIComponent(Cloud.server)}_${Cloud.uid}`;
}

const POI_TYPES = {
    fountain: { emoji: '🚰', defaultName: 'Fuente de Agua', ask: false, confirm: '¿Eliminar esta fuente guardada?' },
    bar:      { emoji: '🍺', defaultName: 'Bar', ask: true, prompt: 'Nombre del bar donde paras:', confirm: '¿Eliminar esta parada?' },
    food:     { emoji: '🍽️', defaultName: 'Sitio de comida', ask: true, prompt: 'Nombre del sitio de comida:', confirm: '¿Eliminar este sitio de comida?' },
    repair:   { emoji: '🔧', defaultName: 'Taller de bicicletas', ask: true, prompt: 'Nombre del taller:', confirm: '¿Eliminar este taller?' },
    viewpoint: { emoji: '🏔️', defaultName: 'Mirador', ask: true, prompt: 'Nombre del mirador:', confirm: '¿Eliminar este mirador?' },
    hospital: { emoji: '🏥', defaultName: 'Centro sanitario', ask: true, prompt: 'Nombre del centro sanitario:', confirm: '¿Eliminar este centro sanitario?' },
    pharmacy: { emoji: '💊', defaultName: 'Farmacia', ask: true, prompt: 'Nombre de la farmacia:', confirm: '¿Eliminar esta farmacia?' },
    church: { emoji: '⛪', defaultName: 'Iglesia o lugar de culto', ask: true, prompt: 'Nombre del lugar:', confirm: '¿Eliminar este lugar?' },
    shelter: { emoji: '🏠', defaultName: 'Refugio o albergue', ask: true, prompt: 'Nombre del refugio o albergue:', confirm: '¿Eliminar este lugar?' }
};
const IMPORTED_POI_CATEGORIES = {
    point: { emoji: '📍', label: 'Punto de interés' },
    drinking_water: { emoji: '🚰', label: 'Agua potable' },
    fountain: { emoji: '⛲', label: 'Fuente' },
    toilets: { emoji: '🚻', label: 'Baños' },
    bicycle_repair_station: { emoji: '🔧', label: 'Reparación de bicicletas' },
    bicycle: { emoji: '🚲', label: 'Bicicletas' },
    cafe: { emoji: '☕', label: 'Cafetería' },
    restaurant: { emoji: '🍽️', label: 'Restaurante' },
    fast_food: { emoji: '🥪', label: 'Comida rápida' },
    bar: { emoji: '🍺', label: 'Bar' },
    shelter: { emoji: '🏠', label: 'Refugio' },
    parking: { emoji: '🅿️', label: 'Aparcamiento' },
    camp_site: { emoji: '⛺', label: 'Camping' },
    convenience: { emoji: '🛒', label: 'Tienda' }
};
const poiType = f => (POI_TYPES[f.type] ? f.type : 'fountain'); // las fuentes antiguas no tienen tipo

function poiDisplayCategory(poi) {
    if (poi.source === 'osm') return poi.category;
    if (!poi.localOnly) return poiType(poi);
    if (poi.category === 'drinking_water' || poi.category === 'fountain') return 'fountain';
    if (poi.category === 'bar' || poi.category === 'cafe') return 'bar';
    if (poi.category === 'restaurant' || poi.category === 'fast_food') return 'food';
    if (poi.category === 'bicycle_repair_station' || poi.category === 'bicycle') return 'repair';
    return 'other';
}

try {
    const savedCategories = JSON.parse(localStorage.getItem('mtb_pro_visible_poi_categories') || '[]');
    if (Array.isArray(savedCategories)) savedCategories.forEach(category => {
        if (POI_TYPES[category] || category === 'other') poiVisibleCategories.add(category);
    });
} catch (error) {
    console.warn('No se pudieron leer las categorías de puntos:', error);
}

function savePoiCategories() {
    try { localStorage.setItem('mtb_pro_visible_poi_categories', JSON.stringify([...poiVisibleCategories])); }
    catch (error) { console.warn('No se pudieron guardar las categorías de puntos:', error); }
}

async function syncSharedPois(manual = false) {
    if (!Cloud.server || !Cloud.loggedIn() || !navigator.onLine || poiSyncRunning
        || (!manual && Date.now() < poiSyncRetryAfter)) return false;
    if (manual) poiSyncRetryAfter = 0;
    if (!Cloud.nickname && pendingSharedPoiCount()) {
        poiSyncLastError = 'Falta un apodo en la cuenta.';
        return false;
    }
    poiSyncRunning = true;
    poiSyncLastError = '';
    try {
        const cursorKey = poiSyncStorageKey('shared_pois_cursor');
        const auditKey = poiSyncStorageKey('shared_pois_full_audit_at');
        const cursor = localStorage.getItem(cursorKey) || '';
        const lastFullAudit = Number(localStorage.getItem(auditKey) || 0);
        let fullAudit = !cursor || !lastFullAudit || Date.now() - lastFullAudit >= POI_FULL_AUDIT_INTERVAL_MS;
        const incrementalUnsupportedKey = poiSyncStorageKey('incremental_unsupported');
        if (localStorage.getItem(incrementalUnsupportedKey) === '1') fullAudit = true;
        const syncStartedAt = Date.now();
        const rejectedPoints = [];
        if (Cloud.loggedIn()) {
            let migrated = false;
            for (const f of savedFountains) {
                if (f.localOnly) continue;
                if (!f.remoteId && !f.pendingShare) {
                    f.clientId = f.clientId || newPoiClientId(f.id);
                    f.pendingShare = true;
                    migrated = true;
                }
            }
            if (migrated) persistFountains();

            for (const f of savedFountains.filter(x => !x.localOnly && x.pendingShare && !x.remoteId)) {
                const payload = {
                    owner: Cloud.uid,
                    clientId: String(f.clientId || newPoiClientId(f.id)),
                    type: poiType(f),
                    name: f.name || POI_TYPES[poiType(f)].defaultName,
                    createdBy: Cloud.nickname,
                    lat: Number(f.lat),
                    lng: Number(f.lng)
                };
                f.clientId = payload.clientId;
                try {
                    const rec = await cloudApi('/api/collections/map_pois/records', 'POST', payload);
                    f.remoteId = rec.id;
                    f.owner = rec.owner || Cloud.uid;
                    f.pendingShare = false;
                    persistFountains();
                } catch (e) {
                    if (e.status === 400 || e.status === 409) {
                        const filter = encodeURIComponent(`owner = "${Cloud.uid}" && clientId = "${payload.clientId}"`);
                        const existing = await cloudApi(`/api/collections/map_pois/records?filter=${filter}&perPage=1`);
                        if (existing.items && existing.items[0]) {
                            f.remoteId = existing.items[0].id;
                            f.owner = existing.items[0].owner || Cloud.uid;
                            f.pendingShare = false;
                            persistFountains();
                            continue;
                        }
                        rejectedPoints.push({ type: payload.type, message: String(e.message || 'Error de validación') });
                        continue;
                    }
                    throw e;
                }
            }
        }

        let remote = [];
        let since = '';
        const cursorMs = Date.parse(cursor);
        if (!fullAudit && Number.isFinite(cursorMs)) {
            since = new Date(Math.max(0, cursorMs - POI_SYNC_CURSOR_OVERLAP_MS)).toISOString();
        }
        const fetchPages = async incremental => {
            const records = [];
            const filter = incremental && since ? `&filter=${encodeURIComponent(`updated >= "${since}"`)}` : '';
            for (let page = 1; ; page++) {
                const sort = incremental ? 'updated,created' : '-id';
                const result = await cloudApi(`/api/collections/map_pois/records?page=${page}&perPage=200&sort=${sort}${filter}`);
                records.push(...result.items);
                if (page >= result.totalPages) break;
            }
            return records;
        };
        if (fullAudit) remote = await fetchPages(false);
        else {
            try { remote = await fetchPages(true); }
            catch (error) {
                if (error.status !== 400) throw error;
                remote = await fetchPages(false);
                localStorage.setItem(incrementalUnsupportedKey, '1');
                fullAudit = true;
                console.warn('La colección map_pois no admite sincronización incremental; se usará reconciliación completa.', error);
            }
        }

        if (Cloud.nickname) {
            for (const record of remote) {
                if (record.owner !== Cloud.uid || record.createdBy === Cloud.nickname) continue;
                await cloudApi(`/api/collections/map_pois/records/${encodeURIComponent(record.id)}`,
                    'PATCH', { createdBy: Cloud.nickname });
                record.createdBy = Cloud.nickname;
            }
        }

        const localOnly = savedFountains.filter(f => !f.remoteId);
        const sharedById = new Map();
        if (!fullAudit) {
            savedFountains.filter(f => f.remoteId).forEach(f => sharedById.set(f.remoteId, f));
        }
        remote.filter(f => Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng))).forEach(f => {
            sharedById.set(f.id, {
                id: f.id,
                remoteId: f.id,
                clientId: String(f.clientId || ''),
                owner: String(f.owner || ''),
                createdBy: String(f.createdBy || ''),
                type: POI_TYPES[f.type] ? f.type : 'fountain',
                name: f.name || POI_TYPES[POI_TYPES[f.type] ? f.type : 'fountain'].defaultName,
                lat: Number(f.lat),
                lng: Number(f.lng),
                date: f.created ? new Date(f.created).toLocaleDateString('es-ES') : '',
                updated: f.updated || ''
            });
        });
        savedFountains = localOnly.concat([...sharedById.values()]);
        if (!persistFountains()) throw new Error('No se pudieron guardar localmente los puntos compartidos.');
        loadSavedFountains();
        if (remote.length || fullAudit) {
            const latest = remote.reduce((value, record) => {
                const updated = Date.parse(record.updated || record.created || '');
                return Number.isFinite(updated) ? Math.max(value, updated) : value;
            }, 0);
            const cursorBase = latest || (fullAudit ? 0 : syncStartedAt);
            localStorage.setItem(cursorKey, new Date(Math.max(0, cursorBase - POI_SYNC_CURSOR_OVERLAP_MS)).toISOString());
        }
        if (fullAudit) localStorage.setItem(auditKey, String(Date.now()));
        if (rejectedPoints.length) {
            poiSyncLastError = `El servidor rechazó ${rejectedPoints.length} punto(s), incluidos ${rejectedPoints[0].type}: ${rejectedPoints[0].message}`.slice(0, 180);
            poiSyncRetryAfter = Date.now() + 60000;
            return false;
        }
        poiSyncRetryAfter = 0;
        poiSyncLastError = '';
        return true;
    } catch (e) {
        console.warn('No se pudieron sincronizar las fuentes y bares:', e);
        poiSyncLastError = String(e.message || (e.status ? `HTTP ${e.status}` : 'error de conexión')).slice(0, 180);
        poiSyncRetryAfter = Date.now() + (e.status === 404 ? 300000 : 30000);
        return false;
    } finally {
        poiSyncRunning = false;
    }
}

function poiIcon(type) {
    if (type === 'bar') {
        return L.divIcon({
            html: '<img src="estrella-galicia.svg" class="poi-bar-img" alt="">',
            className: 'poi-icon', iconSize: [40, 30], iconAnchor: [20, 15]
        });
    }
    const meta = POI_TYPES[type] || POI_TYPES.fountain;
    return L.divIcon({ html: meta.emoji, className: 'poi-icon', iconSize: [30, 30], iconAnchor: [15, 15] });
}

function importedPoiIcon(category) {
    const meta = IMPORTED_POI_CATEGORIES[category] || IMPORTED_POI_CATEGORIES.point;
    return L.divIcon({ html: meta.emoji, className: 'poi-icon', iconSize: [30, 30], iconAnchor: [15, 15] });
}

function loadSavedFountains() {
    if (!map) return;
    if (!poiMarkerGroup) {
        poiMarkerGroup = L.markerClusterGroup({ maxClusterRadius: 45, showCoverageOnHover: false, disableClusteringAtZoom: 17 }).addTo(map);
    }
    poiMarkerGroup.clearLayers();
    const markers = [];
    const showOsmAttribution = offlineOsmPois.some(poi => poiVisibleCategories.has(poiDisplayCategory(poi)));
    if (typeof routeDirectionsAttributionControl !== 'undefined' && routeDirectionsAttributionControl
        && showOsmAttribution !== poiOsmAttributionVisible) {
        if (showOsmAttribution) routeDirectionsAttributionControl.addAttribution(POI_OSM_ATTRIBUTION);
        else routeDirectionsAttributionControl.removeAttribution(POI_OSM_ATTRIBUTION);
        poiOsmAttributionVisible = showOsmAttribution;
    }

    savedFountains.concat(offlineOsmPois).forEach(f => {
        if (!poiVisibleCategories.has(poiDisplayCategory(f))) return;
        if (f.source === 'osm') {
            const meta = POI_TYPES[f.category];
            if (!meta) return;
            const wrap = document.createElement('div');
            const strong = document.createElement('strong');
            strong.textContent = `${meta.emoji} ${f.name || meta.defaultName}`;
            const source = document.createElement('small');
            source.textContent = 'OpenStreetMap · © OpenStreetMap contributors (ODbL)';
            wrap.append(strong, document.createElement('br'), source);
            if (f.waterNote) {
                const note = document.createElement('small');
                note.textContent = f.waterNote;
                wrap.append(document.createElement('br'), note);
            }
            const marker = L.marker([f.lat, f.lng], { icon: poiIcon(f.category) }).bindPopup(wrap);
            markers.push(marker);
            return;
        }
        if (f.localOnly) {
            const category = IMPORTED_POI_CATEGORIES[f.category] ? f.category : 'point';
            const wrap = document.createElement('div');
            wrap.style.cssText = 'text-align:center; color:#121212;';
            const strong = document.createElement('strong');
            strong.textContent = `${IMPORTED_POI_CATEGORIES[category].emoji} ${f.name || IMPORTED_POI_CATEGORIES[category].label}`;
            wrap.append(strong);
            if (f.description) {
                const description = document.createElement('p');
                description.textContent = f.description;
                wrap.append(description);
            }
            const source = document.createElement('small');
            source.textContent = f.source === 'osm'
                ? 'OpenStreetMap · © OpenStreetMap contributors (ODbL)'
                : 'Importado en este dispositivo';
            wrap.append(document.createElement('br'), source);
            const btn = document.createElement('button');
            btn.textContent = 'Eliminar';
            btn.style.cssText = 'background:#d32f2f; color:white; border:none; padding:4px 8px; border-radius:4px; margin-top:5px; cursor:pointer; font-size:0.75rem;';
            btn.addEventListener('click', () => removeFountain(f.id));
            wrap.append(document.createElement('br'), btn);
            const marker = L.marker([f.lat, f.lng], { icon: importedPoiIcon(category) }).bindPopup(wrap);
            markers.push(marker);
            return;
        }
        const type = poiType(f);
        const meta = POI_TYPES[type];
        const wrap = document.createElement('div');
        wrap.style.cssText = 'text-align:center; color:#121212;';
        const strong = document.createElement('strong');
        strong.textContent = meta.emoji + ' ' + (f.name || meta.defaultName);
        const small = document.createElement('small');
        small.textContent = 'Guardada: ' + f.date;
        wrap.append(strong, document.createElement('br'), small);
        if (f.createdBy) {
            const author = document.createElement('small');
            author.textContent = `Añadida por ${f.createdBy}`;
            wrap.append(document.createElement('br'), author);
        }
        if (!f.remoteId || (Cloud.loggedIn() && f.owner === Cloud.uid)) {
            const btn = document.createElement('button');
            btn.textContent = 'Eliminar';
            btn.style.cssText = 'background:#d32f2f; color:white; border:none; padding:4px 8px; border-radius:4px; margin-top:5px; cursor:pointer; font-size:0.75rem;';
            btn.addEventListener('click', () => removeFountain(f.id));
            wrap.append(document.createElement('br'), btn);
        }

        const marker = L.marker([f.lat, f.lng], { icon: poiIcon(type) }).bindPopup(wrap);
        markers.push(marker);
    });
    poiMarkerGroup.addLayers(markers);
}

async function removeFountain(id) {
    const f = savedFountains.find(x => x.id === id);
    if (!f) return;
    const message = f.localOnly ? `¿Eliminar «${f.name || 'este punto'}» del mapa?` : POI_TYPES[poiType(f)].confirm;
    const ok = await modal({ message, ok: 'Eliminar' });
    if (!ok) return;
    if (f.remoteId) {
        if (!Cloud.loggedIn() || f.owner !== Cloud.uid) {
            toast('Solo quien añadió este punto puede eliminarlo.');
            return;
        }
        if (!navigator.onLine) {
            toast('Conéctate a internet para eliminar un punto compartido.');
            return;
        }
        try {
            await cloudApi(`/api/collections/map_pois/records/${encodeURIComponent(f.remoteId)}`, 'DELETE');
        } catch (e) {
            console.warn('No se pudo eliminar el punto compartido:', e);
            toast('No se pudo eliminar del mapa compartido.');
            return;
        }
    }
    savedFountains = savedFountains.filter(x => x.id !== id);
    persistFountains();
    loadSavedFountains();
}

let lastPoiAt = 0;
async function addPoi(type) {
    const meta = POI_TYPES[type];
    if (!meta) return;
    if (!Number.isFinite(lastLat) || !Number.isFinite(lastLon)
        || !lastPositionAt || Date.now() - lastPositionAt > 60000) {
        toast('Buscando una posición GPS actual para marcar el punto...');
        return;
    }
    if (Date.now() - lastPoiAt < 1500) return; // evita duplicados por doble toque
    lastPoiAt = Date.now();
    const lat = lastLat, lng = lastLon; // la posición del momento del toque

    let name = meta.defaultName;
    if (meta.ask) { // el bar pide nombre; la fuente se guarda al instante
        const n = await modal({ message: meta.prompt, input: meta.defaultName, ok: 'Guardar' });
        if (n === null) return;
        name = n.trim() || meta.defaultName;
    }

    const id = Date.now();
    const point = {
        id, clientId: newPoiClientId(id), type, name, createdBy: Cloud.nickname || '', lat, lng,
        date: new Date().toLocaleDateString('es-ES'), pendingShare: true
    };
    savedFountains.push(point);
    if (!persistFountains()) {
        savedFountains.pop();
        return;
    }
    if (typeof syncOutboxEnqueue === 'function') {
        syncOutboxEnqueue({ type: 'shared-pois', key: 'pending', priority: 60 });
    }
    poiVisibleCategories.add(poiDisplayCategory(point));
    savePoiCategories();
    updatePoiControls();
    loadSavedFountains();
    const shared = await syncSharedPois();
    if (navigator.vibrate) navigator.vibrate(60);
    if (currentPage !== 0) { goToPage(0); if (map) map.setView([lat, lng], 17); }
    toast(point.remoteId
        ? `${meta.emoji} «${name}» compartido en el mapa para todos.`
        : `${meta.emoji} «${name}» guardado en este móvil. ${shared
            ? 'El servidor no confirmó el punto; vuelve a sincronizar.'
            : poiSyncPendingMessage()}`);
}

function updatePoiControls() {
    document.querySelectorAll('[data-poi-category]').forEach(input => {
        input.checked = poiVisibleCategories.has(input.dataset.poiCategory);
    });
}

async function refreshOfflinePois() {
    offlineOsmPois = await loadOfflinePoiRegions();
    loadSavedFountains();
}

const poiPanel = $('map-poi-panel');
const poiButton = $('btn-map-pois');
poiButton.addEventListener('click', () => {
    poiPanel.hidden = !poiPanel.hidden;
    poiButton.setAttribute('aria-expanded', String(!poiPanel.hidden));
    poiButton.classList.toggle('active', !poiPanel.hidden);
});
poiPanel.addEventListener('click', event => {
    const button = event.target.closest('button[data-poi-add]');
    if (!button) return;
    poiPanel.hidden = true;
    poiButton.setAttribute('aria-expanded', 'false');
    poiButton.classList.remove('active');
    addPoi(button.dataset.poiAdd).catch(error => {
        console.warn('No se pudo guardar el punto:', error);
        toast('No se pudo guardar el punto de interés.');
    });
});
document.addEventListener('change', event => {
    const input = event.target;
    if (!input.matches?.('input[data-poi-category]')) return;
    if (input.checked) poiVisibleCategories.add(input.dataset.poiCategory);
    else poiVisibleCategories.delete(input.dataset.poiCategory);
    savePoiCategories();
    updatePoiControls();
    loadSavedFountains();
});
document.addEventListener('click', event => {
    if (poiPanel.hidden || poiPanel.contains(event.target) || poiButton.contains(event.target)) return;
    poiPanel.hidden = true;
    poiButton.setAttribute('aria-expanded', 'false');
    poiButton.classList.remove('active');
});
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || poiPanel.hidden) return;
    poiPanel.hidden = true;
    poiButton.setAttribute('aria-expanded', 'false');
    poiButton.classList.remove('active');
    poiButton.focus();
});

updatePoiControls();

window.addEventListener('online', syncSharedPois);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncSharedPois();
});
setInterval(() => {
    if (document.visibilityState === 'visible' && currentPage === 0) syncSharedPois();
}, 5 * 60 * 1000);

