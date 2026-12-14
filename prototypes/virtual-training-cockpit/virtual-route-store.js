'use strict';

/*
 * SENDA MTB · Virtual route library.
 * GPX route geometry lives in its own IndexedDB database, outside outdoor route storage.
 */
(function (root, factory) {
    const api = factory();
    root.SendaVirtualRouteStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const DB_NAME = 'senda_virtual_route_library';
    const DB_VERSION = 1;
    let databasePromise = null;

    function validateRoute(route) {
        if (!route || typeof route !== 'object' || Array.isArray(route)) {
            throw new TypeError('La ruta virtual no es válida.');
        }
        if (route.source !== 'gpx' || !Array.isArray(route.points) || route.points.length < 2) {
            throw new TypeError('Solo se pueden guardar recorridos GPX válidos.');
        }
        if (typeof route.id !== 'string' || !route.id.trim()) {
            throw new TypeError('La ruta necesita un identificador.');
        }
        if (typeof route.name !== 'string' || !route.name.trim()) {
            throw new TypeError('La ruta necesita un nombre.');
        }
        if (!Number.isFinite(route.totalDistanceM) || route.totalDistanceM <= 0) {
            throw new TypeError('La distancia de la ruta no es válida.');
        }
        if (route.points.length > 50000) throw new RangeError('La ruta supera 50000 puntos.');
        return {
            schemaVersion: 1,
            id: route.id.trim(),
            name: route.name.trim().slice(0, 120),
            source: 'gpx',
            pointCount: route.points.length,
            totalDistanceM: route.totalDistanceM,
            totalAscentM: Number.isFinite(route.totalAscentM) ? route.totalAscentM : 0,
            totalDescentM: Number.isFinite(route.totalDescentM) ? route.totalDescentM : 0,
            hasElevation: route.hasElevation === true,
            points: route.points.map(point => ({
                lat: point.lat,
                lon: point.lon,
                elevationM: point.elevationM,
                distanceM: point.distanceM,
                ascentM: point.ascentM,
                descentM: point.descentM
            })),
            createdAt: typeof route.createdAt === 'string' ? route.createdAt : new Date().toISOString()
        };
    }

    function open() {
        if (databasePromise) return databasePromise;
        if (typeof indexedDB === 'undefined') {
            return Promise.reject(new Error('IndexedDB no está disponible en este dispositivo.'));
        }
        databasePromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains('routes')) {
                    const routes = db.createObjectStore('routes', { keyPath: 'id' });
                    routes.createIndex('name', 'name', { unique: false });
                    routes.createIndex('createdAt', 'createdAt', { unique: false });
                }
            };
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => {
                    db.close();
                    databasePromise = null;
                };
                resolve(db);
            };
            request.onerror = () => {
                databasePromise = null;
                reject(request.error || new Error('No se pudo abrir la biblioteca de rutas virtuales.'));
            };
            request.onblocked = () => {
                databasePromise = null;
                reject(new Error('Cierra otras pestañas de SENDA antes de actualizar la biblioteca indoor.'));
            };
        });
        return databasePromise;
    }

    async function saveRoute(input) {
        const route = validateRoute(input);
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction('routes', 'readwrite');
            transaction.objectStore('routes').put(route);
            transaction.oncomplete = () => resolve(route);
            transaction.onerror = () => reject(transaction.error || new Error('No se pudo guardar la ruta virtual.'));
            transaction.onabort = () => reject(transaction.error || new Error('Guardado de ruta virtual cancelado.'));
        });
    }

    async function listRoutes() {
        const db = await open();
        return new Promise((resolve, reject) => {
            const request = db.transaction('routes', 'readonly').objectStore('routes').getAll();
            request.onsuccess = () => resolve((request.result || [])
                .map(route => ({
                    id: route.id,
                    name: route.name,
                    totalDistanceM: route.totalDistanceM,
                    totalAscentM: route.totalAscentM,
                    totalDescentM: route.totalDescentM,
                    hasElevation: route.hasElevation,
                    pointCount: route.pointCount,
                    createdAt: route.createdAt
                }))
                .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
            request.onerror = () => reject(request.error || new Error('No se pudo leer la biblioteca indoor.'));
        });
    }

    async function getRoute(id) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const request = db.transaction('routes', 'readonly').objectStore('routes').get(id);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error || new Error('No se pudo leer la ruta virtual.'));
        });
    }

    async function deleteRoute(id) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction('routes', 'readwrite');
            transaction.objectStore('routes').delete(id);
            transaction.oncomplete = () => resolve(true);
            transaction.onerror = () => reject(transaction.error || new Error('No se pudo eliminar la ruta virtual.'));
            transaction.onabort = () => reject(transaction.error || new Error('Eliminación de ruta virtual cancelada.'));
        });
    }

    return Object.freeze({ databaseName: DB_NAME, validateRoute, open, saveRoute, listRoutes, getRoute, deleteRoute });
});
