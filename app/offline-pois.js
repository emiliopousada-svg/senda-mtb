'use strict';

const OFFLINE_POI_PREFIX = 'osm-pois:';
const OFFLINE_POI_TIMEOUT_MS = 120000;
let offlinePoiDownloadController = null;

function offlinePoiQuery(areas) {
    if (!Array.isArray(areas) || !areas.length) throw new Error('No hay una zona de POI válida.');
    const queries = [];
    for (const area of areas) {
        const values = [area.south, area.west, area.north, area.east];
        if (!values.every(Number.isFinite) || area.south >= area.north || area.west >= area.east
            || area.south < -90 || area.north > 90 || area.west < -180 || area.east > 180) {
            throw new Error('Los límites de la zona de POI no son válidos.');
        }
        const bounds = values.join(',');
        queries.push(
            `nwr["amenity"~"^(drinking_water|fountain|bar|cafe|restaurant|fast_food|hospital|clinic|pharmacy|place_of_worship|shelter)$"](${bounds});`,
            `nwr["tourism"~"^(viewpoint|alpine_hut|hostel|guest_house)$"](${bounds});`,
            `nwr["shop"="bicycle"](${bounds});`
        );
    }
    return `[out:json][timeout:100];(${queries.join('')});out center tags;`;
}

function offlinePoiCategory(tags) {
    if (!tags) return '';
    if (tags.shop === 'bicycle') return 'repair';
    if (tags.tourism === 'viewpoint') return 'viewpoint';
    if (['alpine_hut', 'hostel', 'guest_house'].includes(tags.tourism) || tags.amenity === 'shelter') return 'shelter';
    return ({ drinking_water: 'fountain', fountain: 'fountain', bar: 'bar', cafe: 'bar',
        restaurant: 'food', fast_food: 'food', hospital: 'hospital', clinic: 'hospital',
        pharmacy: 'pharmacy', place_of_worship: 'church' })[tags.amenity] || '';
}

function offlinePoiNormalize(data) {
    if (!data || !Array.isArray(data.elements) || data.remark) throw new Error('OpenStreetMap devolvió una descarga incompleta.');
    const points = new Map();
    for (const item of data.elements) {
        const category = offlinePoiCategory(item.tags);
        const lat = item.type === 'node' ? item.lat : item.center?.lat;
        const lng = item.type === 'node' ? item.lon : item.center?.lon;
        if (!category || !['node', 'way', 'relation'].includes(item.type) || !Number.isSafeInteger(item.id)
            || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
        const id = `osm:${item.type}:${item.id}`;
        let waterNote = '';
        if (item.tags.drinking_water === 'no') waterNote = 'Agua no potable.';
        else if (item.tags.amenity === 'fountain' && item.tags.drinking_water !== 'yes') waterNote = 'Potabilidad no verificada.';
        points.set(id, { id, source: 'osm', category, name: String(item.tags.name || '').slice(0, 100), lat, lng, waterNote });
    }
    return [...points.values()];
}

async function downloadOfflinePoiRegion(key, areas) {
    if (typeof APP_POI_OVERPASS_URL === 'undefined' || !APP_POI_OVERPASS_URL) {
        throw new Error('No hay una instancia Overpass configurada para los puntos de interés.');
    }
    const endpoint = new URL(APP_POI_OVERPASS_URL);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        throw new Error('La instancia Overpass debe usar una URL HTTPS válida.');
    }
    const controller = new AbortController();
    offlinePoiDownloadController = controller;
    const timer = setTimeout(() => controller.abort(), OFFLINE_POI_TIMEOUT_MS);
    try {
        const response = await fetch(endpoint.href, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: new URLSearchParams({ data: offlinePoiQuery(areas) }),
            signal: controller.signal
        });
        if (!response.ok) throw new Error(`OpenStreetMap respondió HTTP ${response.status}.`);
        const points = offlinePoiNormalize(await response.json());
        if (controller.signal.aborted) throw new Error('Descarga de puntos cancelada.');
        const db = await openOfflineDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(OFFLINE_META_STORE, 'readwrite');
            tx.objectStore(OFFLINE_META_STORE).put({ points, updatedAt: Date.now() }, OFFLINE_POI_PREFIX + key);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error || new Error('No se pudieron guardar los POI.'));
            tx.onabort = () => reject(tx.error || new Error('No se pudieron guardar los POI.'));
        });
        return points.length;
    } finally {
        clearTimeout(timer);
        if (offlinePoiDownloadController === controller) offlinePoiDownloadController = null;
    }
}

function cancelOfflinePoiDownload() {
    if (offlinePoiDownloadController) offlinePoiDownloadController.abort();
}

async function loadOfflinePoiRegions() {
    const db = await openOfflineDb();
    return new Promise((resolve, reject) => {
        const points = new Map();
        const tx = db.transaction(OFFLINE_META_STORE, 'readonly');
        const request = tx.objectStore(OFFLINE_META_STORE).openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            if (typeof cursor.key === 'string' && cursor.key.startsWith(OFFLINE_POI_PREFIX)
                && Array.isArray(cursor.value?.points)) {
                cursor.value.points.forEach(point => points.set(point.id, point));
            }
            cursor.continue();
        };
        tx.oncomplete = () => resolve([...points.values()]);
        tx.onerror = () => reject(tx.error || new Error('No se pudieron cargar los POI sin conexión.'));
        tx.onabort = () => reject(tx.error || new Error('No se pudieron cargar los POI sin conexión.'));
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { offlinePoiQuery, offlinePoiCategory, offlinePoiNormalize };
}