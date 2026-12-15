'use strict';

/*
 * SENDA MTB · Indoor training store
 * Independent IndexedDB database. Outdoor routes and GPS tracks are never read
 * or written by this module.
 */
(function (root, factory) {
    const api = factory();
    root.SendaIndoorStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const DB_NAME = 'senda_indoor_training_db';
    const DB_VERSION = 2;
    const SOURCE_VALUES = new Set(['measured', 'estimated', 'unavailable']);
    const METRIC_LIMITS = {
        speedKmh: { min: 0, max: 120 },
        cadenceRpm: { min: 0, max: 250 },
        heartRateBpm: { min: 0, max: 250 },
        powerWatts: { min: 0, max: 3000 }
    };
    let databasePromise = null;

    function isFiniteOrNull(value) {
        return value === null || (typeof value === 'number' && Number.isFinite(value));
    }

    function nonNegative(value, field) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
            throw new TypeError(field + ' debe ser un número finito igual o mayor que cero.');
        }
        return value;
    }

    function optionalMetric(metric, field) {
        if (metric == null) return null;
        if (typeof metric !== 'object' || Array.isArray(metric)) {
            throw new TypeError(field + ' debe incluir average, maximum y source.');
        }
        const limits = METRIC_LIMITS[field];
        const average = metric.average == null ? null : nonNegative(metric.average, field + '.average');
        const maximum = metric.maximum == null ? null : nonNegative(metric.maximum, field + '.maximum');
        if (average !== null && (average < limits.min || average > limits.max)) {
            throw new RangeError(field + '.average está fuera de rango.');
        }
        if (maximum !== null && (maximum < limits.min || maximum > limits.max)) {
            throw new RangeError(field + '.maximum está fuera de rango.');
        }
        const source = metric.source || 'unavailable';
        if (!SOURCE_VALUES.has(source)) throw new TypeError(field + '.source no es válido.');
        if (source === 'unavailable' && (average !== null || maximum !== null)) {
            throw new TypeError(field + ' no puede tener valores cuando source es unavailable.');
        }
        return { average, maximum, source };
    }

    function normalizeSensorDevices(input) {
        if (input == null) return [];
        if (!Array.isArray(input)) throw new TypeError('sensorDevices debe ser una lista.');
        return input.map((device, index) => {
            if (!device || typeof device !== 'object' || Array.isArray(device)) {
                throw new TypeError('El dispositivo indoor ' + index + ' no es válido.');
            }
            const cleanText = (value, limit) => typeof value === 'string' && value.trim()
                ? value.trim().slice(0, limit)
                : null;
            const profiles = Array.isArray(device.profiles)
                ? [...new Set(device.profiles
                    .filter(value => typeof value === 'string' && value.trim())
                    .map(value => value.trim().toLowerCase().slice(0, 80)))]
                : [];
            const services = Array.isArray(device.services)
                ? [...new Set(device.services
                    .filter(value => typeof value === 'string' && value.trim())
                    .map(value => value.trim().toLowerCase().slice(0, 80)))]
                : [];
            const capabilities = Array.isArray(device.capabilities)
                ? [...new Set(device.capabilities.filter(value =>
                    typeof value === 'string' && Object.prototype.hasOwnProperty.call(METRIC_LIMITS, value)))]
                : [];
            const transport = cleanText(device.transport, 40) || 'bluetooth-le';
            return {
                name: cleanText(device.name, 100),
                manufacturer: cleanText(device.manufacturer, 100),
                model: cleanText(device.model, 100),
                transport,
                profiles,
                services,
                capabilities
            };
        });
    }

    function validateSession(input) {
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
            throw new TypeError('Se requiere una sesión indoor.');
        }
        if (input.type !== 'indoor') throw new TypeError('Solo se pueden guardar sesiones de tipo indoor.');
        for (const key of ['points', 'track', 'gps', 'gpsPoints', 'coordinates', 'latitude', 'longitude']) {
            if (Object.prototype.hasOwnProperty.call(input, key)) {
                throw new TypeError('El almacenamiento indoor no admite datos GPS: ' + key + '.');
            }
        }
        const startedAt = new Date(input.startedAt);
        const endedAt = input.endedAt == null ? null : new Date(input.endedAt);
        if (!Number.isFinite(startedAt.getTime())) throw new TypeError('startedAt no es una fecha válida.');
        if (endedAt && (!Number.isFinite(endedAt.getTime()) || endedAt < startedAt)) {
            throw new TypeError('endedAt no es válido.');
        }
        const durationSec = nonNegative(input.durationSec, 'durationSec');
        const distanceKm = nonNegative(input.distanceKm, 'distanceKm');
        const ascentM = nonNegative(input.ascentM == null ? 0 : input.ascentM, 'ascentM');
        const descentM = nonNegative(input.descentM == null ? 0 : input.descentM, 'descentM');
        const caloriesKcal = input.caloriesKcal == null ? null : nonNegative(input.caloriesKcal, 'caloriesKcal');
        const metrics = input.metrics || {};
        const sensorDevices = normalizeSensorDevices(input.sensorDevices);
        const sensorSources = {};
        for (const key of Object.keys(METRIC_LIMITS)) {
            const source = input.sensorSources && input.sensorSources[key];
            sensorSources[key] = typeof source === 'string' && source.trim()
                ? source.trim().slice(0, 60)
                : 'not-connected';
        }
        const distanceSource = input.distanceSource == null ? 'virtual' : input.distanceSource;
        const elevationSource = input.elevationSource == null ? 'virtual-route' : input.elevationSource;
        if (!['virtual', 'unavailable'].includes(distanceSource)) {
            throw new TypeError('distanceSource no es válido.');
        }
        if (!['virtual-route', 'unavailable'].includes(elevationSource)) {
            throw new TypeError('elevationSource no es válido.');
        }
        const session = {
            schemaVersion: 1,
            id: typeof input.id === 'string' && input.id.trim()
                ? input.id.trim()
                : createId(),
            type: 'indoor',
            startedAt: startedAt.toISOString(),
            endedAt: endedAt ? endedAt.toISOString() : null,
            durationSec,
            distanceKm,
            distanceSource,
            ascentM,
            descentM,
            elevationSource,
            caloriesKcal,
            routeId: typeof input.routeId === 'string' ? input.routeId.slice(0, 120) : null,
            routeName: typeof input.routeName === 'string' ? input.routeName.slice(0, 120) : 'Rodaje libre',
            metrics: {},
            sensorSources,
            sensorDevices,
            createdAt: new Date().toISOString()
        };
        for (const key of Object.keys(METRIC_LIMITS)) {
            session.metrics[key] = optionalMetric(metrics[key], key);
        }
        return session;
    }

    function validateSamples(sessionId, input) {
        if (!Array.isArray(input)) throw new TypeError('samples debe ser una lista.');
        let previousElapsed = -1;
        return input.map((sample, index) => {
            if (!sample || typeof sample !== 'object' || Array.isArray(sample)) {
                throw new TypeError('La muestra ' + index + ' no es válida.');
            }
            const elapsedSec = nonNegative(sample.elapsedSec, 'samples[' + index + '].elapsedSec');
            if (elapsedSec <= previousElapsed) {
                throw new TypeError('Las muestras deben estar ordenadas por elapsedSec y no repetir tiempos.');
            }
            previousElapsed = elapsedSec;
            const result = { sessionId, elapsedSec };
            for (const key of Object.keys(METRIC_LIMITS)) {
                const value = sample[key] == null ? null : nonNegative(sample[key], key);
                const limits = METRIC_LIMITS[key];
                if (value !== null && (value < limits.min || value > limits.max)) {
                    throw new RangeError(key + ' está fuera de rango en la muestra ' + index + '.');
                }
                result[key] = value;
            }
            return result;
        });
    }

    function createId() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return 'indoor-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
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
                if (!db.objectStoreNames.contains('sessions')) {
                    const sessions = db.createObjectStore('sessions', { keyPath: 'id' });
                    sessions.createIndex('startedAt', 'startedAt', { unique: false });
                }
                if (!db.objectStoreNames.contains('samples')) {
                    const samples = db.createObjectStore('samples', {
                        keyPath: ['sessionId', 'elapsedSec']
                    });
                    samples.createIndex('sessionId', 'sessionId', { unique: false });
                }
                if (!db.objectStoreNames.contains('drafts')) {
                    db.createObjectStore('drafts', { keyPath: 'id' });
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
                reject(request.error || new Error('No se pudo abrir el historial indoor.'));
            };
            request.onblocked = () => {
                databasePromise = null;
                reject(new Error('Cierra otras pestañas de SENDA antes de actualizar el almacenamiento indoor.'));
            };
        });
        return databasePromise;
    }

    async function saveSession(input, sampleInput = []) {
        const session = validateSession(input);
        const samples = validateSamples(session.id, sampleInput);
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(['sessions', 'samples', 'drafts'], 'readwrite');
            transaction.objectStore('sessions').put(session);
            const sampleStore = transaction.objectStore('samples');
            samples.forEach(sample => sampleStore.put(sample));
            transaction.objectStore('drafts').delete(session.id);
            transaction.oncomplete = () => resolve({
                session,
                sampleCount: samples.length
            });
            transaction.onerror = () => reject(transaction.error || new Error('No se pudo guardar la sesión indoor.'));
            transaction.onabort = () => reject(transaction.error || new Error('Guardado indoor cancelado.'));
        });
    }

    async function saveDraft(input, sampleInput = [], recorderState = {}) {
        const draft = validateSession(input);
        if (draft.endedAt !== null) throw new TypeError('Un borrador indoor no puede estar finalizado.');
        if (!recorderState || typeof recorderState !== 'object' || Array.isArray(recorderState)) {
            throw new TypeError('El estado del borrador indoor no es válido.');
        }
        const samples = validateSamples(draft.id, sampleInput);
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(['drafts', 'samples'], 'readwrite');
            transaction.objectStore('drafts').put({ ...draft, recorderState });
            const sampleStore = transaction.objectStore('samples');
            samples.forEach(sample => sampleStore.put(sample));
            transaction.oncomplete = () => resolve({ id: draft.id, sampleCount: samples.length });
            transaction.onerror = () => reject(transaction.error || new Error('No se pudo guardar el borrador indoor.'));
            transaction.onabort = () => reject(transaction.error || new Error('Guardado del borrador indoor cancelado.'));
        });
    }

    async function getDraft() {
        const db = await open();
        const drafts = await new Promise((resolve, reject) => {
            const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error || new Error('No se pudo leer el borrador indoor.'));
        });
        if (!drafts.length) return null;
        drafts.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
        const session = drafts[0];
        return { session, samples: await getSamples(session.id) };
    }

    async function deleteDraft(id) {
        if (typeof id !== 'string' || !id) throw new TypeError('El identificador del borrador indoor no es válido.');
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(['drafts', 'samples'], 'readwrite');
            transaction.objectStore('drafts').delete(id);
            const sampleStore = transaction.objectStore('samples');
            const cursorRequest = sampleStore.index('sessionId').openCursor(IDBKeyRange.only(id));
            cursorRequest.onsuccess = () => {
                const cursor = cursorRequest.result;
                if (!cursor) return;
                cursor.delete();
                cursor.continue();
            };
            transaction.oncomplete = () => resolve(true);
            transaction.onerror = () => reject(transaction.error || new Error('No se pudo descartar el borrador indoor.'));
            transaction.onabort = () => reject(transaction.error || new Error('Descarte del borrador indoor cancelado.'));
        });
    }

    async function listSessions(options = {}) {
        const db = await open();
        const all = await new Promise((resolve, reject) => {
            const request = db.transaction('sessions', 'readonly').objectStore('sessions').getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error || new Error('No se pudo leer el historial indoor.'));
        });
        const from = options.from ? new Date(options.from).getTime() : -Infinity;
        const to = options.to ? new Date(options.to).getTime() : Infinity;
        const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : Infinity;
        return all
            .filter(session => {
                const time = new Date(session.startedAt).getTime();
                return time >= from && time <= to;
            })
            .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
            .slice(0, limit);
    }

    async function getSession(id) {
        const db = await open();
        const transaction = db.transaction('sessions', 'readonly');
        return new Promise((resolve, reject) => {
            const request = transaction.objectStore('sessions').get(id);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error || new Error('No se pudo leer la sesión indoor.'));
        });
    }

    async function getSamples(sessionId) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const request = db.transaction('samples', 'readonly')
                .objectStore('samples').index('sessionId').getAll(sessionId);
            request.onsuccess = () => resolve((request.result || []).sort((a, b) => a.elapsedSec - b.elapsedSec));
            request.onerror = () => reject(request.error || new Error('No se pudieron leer las muestras indoor.'));
        });
    }

    async function deleteSession(id) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(['sessions', 'samples'], 'readwrite');
            transaction.objectStore('sessions').delete(id);
            const sampleStore = transaction.objectStore('samples');
            const cursorRequest = sampleStore.index('sessionId').openCursor(IDBKeyRange.only(id));
            cursorRequest.onsuccess = () => {
                const cursor = cursorRequest.result;
                if (!cursor) return;
                cursor.delete();
                cursor.continue();
            };
            transaction.oncomplete = () => resolve(true);
            transaction.onerror = () => reject(transaction.error || new Error('No se pudo eliminar la sesión indoor.'));
            transaction.onabort = () => reject(transaction.error || new Error('Eliminación indoor cancelada.'));
        });
    }

    async function clearAll() {
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(['sessions', 'samples', 'drafts'], 'readwrite');
            transaction.objectStore('sessions').clear();
            transaction.objectStore('samples').clear();
            transaction.objectStore('drafts').clear();
            transaction.oncomplete = () => resolve(true);
            transaction.onerror = () => reject(transaction.error || new Error('No se pudo vaciar el historial indoor.'));
            transaction.onabort = () => reject(transaction.error || new Error('Vaciado indoor cancelado.'));
        });
    }

    return Object.freeze({
        databaseName: DB_NAME,
        createId,
        open,
        validateSession,
        validateSamples,
        normalizeSensorDevices,
        saveSession,
        saveDraft,
        getDraft,
        deleteDraft,
        listSessions,
        getSession,
        getSamples,
        deleteSession,
        clearAll
    });
});
