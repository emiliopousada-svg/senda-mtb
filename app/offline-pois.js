'use strict';

const OFFLINE_POI_PREFIX = 'osm-pois:';
const OFFLINE_POI_TIMEOUT_MS = 120000;
const OFFLINE_POI_MAX_PACKAGE_BYTES = 16 * 1024 * 1024;
const OFFLINE_POI_MAX_POINTS = 100000;
const OFFLINE_POI_CATEGORIES = new Set([
    'fountain', 'bar', 'food', 'hospital', 'pharmacy', 'church', 'repair', 'viewpoint', 'shelter'
]);
let offlinePoiDownloadController = null;

function offlinePoiCategory(tags) {
    if (!tags) return '';
    if (tags.shop === 'bicycle') return 'repair';
    if (tags.tourism === 'viewpoint') return 'viewpoint';
    if (['alpine_hut', 'hostel', 'guest_house'].includes(tags.tourism) || tags.amenity === 'shelter') return 'shelter';
    return ({ drinking_water: 'fountain', fountain: 'fountain', bar: 'bar', cafe: 'bar',
        restaurant: 'food', fast_food: 'food', hospital: 'hospital', clinic: 'hospital',
        pharmacy: 'pharmacy', place_of_worship: 'church' })[tags.amenity] || '';
}

function offlinePoiPackageError(message, code) {
    return Object.assign(new Error(message), { code });
}

function offlinePoiCanonicalId(id) {
    const areaMatch = typeof id === 'string' && /^osm:a(-?\d+)$/.exec(id);
    if (!areaMatch) return id;
    const areaId = Number(areaMatch[1]);
    if (!Number.isSafeInteger(areaId)) throw new Error('El identificador de área OSM no es válido.');
    const isRelation = Math.abs(areaId % 2) === 1;
    const sourceId = isRelation ? (areaId - 1) / 2 : areaId / 2;
    return `osm:${isRelation ? 'r' : 'w'}${sourceId}`;
}

function offlinePoiValidCoverage(coverage) {
    return Array.isArray(coverage) && coverage.length === 4 && coverage.every(Number.isFinite)
        && coverage[0] >= -180 && coverage[2] <= 180
        && coverage[1] >= -90 && coverage[3] <= 90
        && coverage[0] < coverage[2] && coverage[1] < coverage[3];
}

function offlinePoiNormalizePackage(data, expected) {
    const coverage = expected.coverage;
    if (!data || data.schema !== 1 || data.region !== expected.region
        || data.release !== expected.release || !Array.isArray(data.points)
        || data.points.length > OFFLINE_POI_MAX_POINTS
        || data.count !== data.points.length
        || !offlinePoiValidCoverage(data.coverage)
        || !offlinePoiValidCoverage(coverage)
        || data.coverage.some((value, index) => value !== coverage[index])
        || !data.source || data.source.kind !== 'openstreetmap'
        || data.source.license !== 'ODbL 1.0'
        || data.source.attribution !== '© OpenStreetMap contributors, ODbL 1.0.'
        || typeof data.source.sha256 !== 'string'
        || !/^[a-f0-9]{64}$/i.test(data.source.sha256)
        || data.source.sha256.toLowerCase() !== expected.sourceSha256.toLowerCase()
        || !Number.isSafeInteger(data.source.sourceDateEpoch)
        || data.source.sourceDateEpoch < 0
        || data.source.sourceDateEpoch !== expected.sourceDateEpoch) {
        throw new Error('El paquete offline de POI no coincide con la versión publicada.');
    }

    const regionAreas = expected.areas
        || (typeof REGION_BOUNDS !== 'undefined' ? REGION_BOUNDS[expected.region] : null);
    if (!Array.isArray(regionAreas) || !regionAreas.length) {
        throw new Error('La región del paquete de POI no está admitida por esta versión de la app.');
    }

    const seenSourceIds = new Set();
    const normalizedPoints = new Map();
    for (const point of data.points) {
        if (!point || typeof point.id !== 'string' || !/^osm:[nwar]-?\d+$/.test(point.id)
            || seenSourceIds.has(point.id) || !OFFLINE_POI_CATEGORIES.has(point.category)
            || typeof point.name !== 'string' || point.name.length > 100
            || !Number.isFinite(point.lat) || Math.abs(point.lat) > 90
            || !Number.isFinite(point.lng) || Math.abs(point.lng) > 180
            || !['', 'Agua no potable.', 'Potabilidad no verificada.'].includes(point.waterNote || '')) {
            throw new Error('El paquete offline de POI contiene un punto no válido.');
        }
        const insideRegion = regionAreas.some(area => point.lat >= area.south && point.lat <= area.north
            && point.lng >= area.west && point.lng <= area.east);
        const insideCoverage = point.lng >= coverage[0] && point.lat >= coverage[1]
            && point.lng <= coverage[2] && point.lat <= coverage[3];
        if (!insideRegion || !insideCoverage) {
            throw new Error('El paquete offline de POI contiene puntos fuera de su región.');
        }
        seenSourceIds.add(point.id);
        const id = offlinePoiCanonicalId(point.id);
        normalizedPoints.set(id, {
            id,
            source: 'osm',
            category: point.category,
            name: point.name,
            lat: point.lat,
            lng: point.lng,
            waterNote: point.waterNote || ''
        });
    }
    return [...normalizedPoints.values()];
}

async function loadOfflinePoiPackage(region, signal) {
    if (typeof loadRoutingGraphCatalog !== 'function') {
        throw offlinePoiPackageError('No está disponible el catálogo de paquetes offline.', 'OFFLINE_POI_PACKAGE_MISSING');
    }
    const catalog = await loadRoutingGraphCatalog(signal);
    const graph = catalog.regions[region];
    if (!graph) {
        throw offlinePoiPackageError('No hay un paquete de POI publicado para esta región.', 'OFFLINE_POI_PACKAGE_MISSING');
    }

    const manifestResponse = await fetch(graph.manifestUrl, { signal, cache: 'no-cache' });
    if (!manifestResponse.ok) {
        throw new Error(`No se pudo consultar la versión offline de ${region}.`);
    }
    const manifest = await manifestResponse.json();
    const descriptor = manifest && manifest.pois;
    if (!manifest || manifest.release !== graph.release || manifest.schema !== 1
        || !manifest.source || !/^[a-f0-9]{64}$/i.test(manifest.source.sha256 || '')
        || !offlinePoiValidCoverage(manifest.coverage)
        || !descriptor || descriptor.schema !== 1 || descriptor.file !== 'pois.json'
        || !/^[a-f0-9]{64}$/i.test(descriptor.sha256 || '')
        || typeof descriptor.sourceSha256 !== 'string'
        || descriptor.sourceSha256.toLowerCase() !== manifest.source.sha256.toLowerCase()
        || !manifest.build || !Number.isSafeInteger(manifest.build.sourceDateEpoch)
        || manifest.build.sourceDateEpoch < 0
        || !Number.isSafeInteger(descriptor.sourceDateEpoch)
        || descriptor.sourceDateEpoch !== manifest.build.sourceDateEpoch
        || !Number.isSafeInteger(Number(descriptor.size))
        || Number(descriptor.size) <= 0 || Number(descriptor.size) > OFFLINE_POI_MAX_PACKAGE_BYTES
        || !Number.isSafeInteger(Number(descriptor.count))
        || Number(descriptor.count) < 0 || Number(descriptor.count) > OFFLINE_POI_MAX_POINTS) {
        throw offlinePoiPackageError('La versión publicada no incluye un paquete de POI válido.', 'OFFLINE_POI_PACKAGE_MISSING');
    }

    const packageUrl = new URL('pois.json', graph.manifestUrl);
    const graphRoot = new URL('api/mtb/navigation/graphs/', document.baseURI);
    if (packageUrl.origin !== graphRoot.origin || !packageUrl.pathname.startsWith(graphRoot.pathname)) {
        throw new Error('La URL del paquete de POI no es válida.');
    }

    return {
        packageUrl,
        descriptor,
        expected: {
            region,
            release: graph.release,
            coverage: manifest.coverage,
            sourceSha256: manifest.source.sha256.toLowerCase(),
            sourceDateEpoch: manifest.build.sourceDateEpoch,
            areas: REGION_BOUNDS[region]
        }
    };
}

async function downloadOfflinePoiRegion(region) {
    if (offlinePoiDownloadController) {
        throw new Error('Ya hay una descarga de POI en curso.');
    }
    const controller = new AbortController();
    offlinePoiDownloadController = controller;
    const timer = setTimeout(() => controller.abort(), OFFLINE_POI_TIMEOUT_MS);
    try {
        const { packageUrl, descriptor, expected } = await loadOfflinePoiPackage(region, controller.signal);
        const response = await fetch(packageUrl.href, { signal: controller.signal });
        if (!response.ok) throw new Error(`El servidor de POI respondió HTTP ${response.status}.`);
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength !== Number(descriptor.size)
            || bytes.byteLength > OFFLINE_POI_MAX_PACKAGE_BYTES) {
            throw new Error('El tamaño del paquete offline de POI no coincide con el manifiesto.');
        }
        if (!globalThis.crypto || !crypto.subtle) {
            throw new Error('Este dispositivo no permite verificar la integridad del paquete offline de POI.');
        }
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const actualHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (actualHash !== descriptor.sha256.toLowerCase()) {
            throw new Error('El paquete offline de POI no superó la comprobación de integridad.');
        }

        let packageData;
        try {
            packageData = JSON.parse(new TextDecoder().decode(bytes));
        } catch (error) {
            throw new Error('El paquete offline de POI no contiene JSON válido.');
        }
        if (packageData.count !== Number(descriptor.count)) {
            throw new Error('El número de POI no coincide con el manifiesto.');
        }
        const points = offlinePoiNormalizePackage(packageData, expected);
        if (controller.signal.aborted) throw new Error('Descarga de puntos cancelada.');

        const db = await openOfflineDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(OFFLINE_META_STORE, 'readwrite');
            tx.objectStore(OFFLINE_META_STORE).put({
                points,
                release: expected.release,
                sourceDateEpoch: packageData.source.sourceDateEpoch,
                attribution: packageData.source.attribution,
                updatedAt: Date.now()
            }, OFFLINE_POI_PREFIX + region);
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
    module.exports = {
        offlinePoiCategory,
        offlinePoiCanonicalId,
        offlinePoiNormalizePackage,
        loadOfflinePoiPackage,
        offlinePoiValidCoverage
    };
}
