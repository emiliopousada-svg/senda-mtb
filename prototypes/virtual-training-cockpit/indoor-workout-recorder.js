'use strict';

/*
 * SENDA MTB · Indoor workout recorder.
 * Stores only indoor telemetry in SendaIndoorStore; it never reads GPS or savedRoutes.
 */
(function (root, factory) {
    const api = factory();
    root.SendaIndoorWorkout = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const METRICS = ['speedKmh', 'cadenceRpm', 'heartRateBpm', 'powerWatts'];

    function rootRouteEngine() {
        return typeof globalThis !== 'undefined' ? globalThis.SendaVirtualRouteEngine : null;
    }

    function blankAggregate() {
        return Object.fromEntries(METRICS.map(key => [key, {
            total: 0, count: 0, maximum: null, sources: new Set()
        }]));
    }

    class IndoorWorkoutRecorder {
        constructor(store, onChange = () => {}, clock = () => Date.now(), autosaveIntervalMs = 10000) {
            if (!store || typeof store.saveSession !== 'function') {
                throw new TypeError('Se necesita el almacenamiento independiente de entrenamientos indoor.');
            }
            this.store = store;
            this.onChange = typeof onChange === 'function' ? onChange : () => {};
            this.clock = clock;
            this.interval = null;
            this.autosaveIntervalMs = Number.isFinite(autosaveIntervalMs) && autosaveIntervalMs >= 1000
                ? autosaveIntervalMs : 10000;
            this.draftSavePromise = Promise.resolve();
            this.draftSaveInFlight = false;
            this.persistedSampleCount = 0;
            this.lastAutosaveAt = 0;
            this.autosaveError = null;
            this.snapshotValue = null;
            this.sessionId = null;
            this.startedAt = null;
            this.lastTickAt = null;
            this.elapsedSec = 0;
            this.distanceKm = 0;
            this.samples = [];
            this.aggregates = blankAggregate();
            this.status = 'idle';
            this.pausedAt = null;
            this.sensorDevices = [];
            this.saveResult = null;
            this.error = null;
            this.route = null;
            this.recoveredRoute = null;
            this.routeProgress = null;
            this.routeGradePercent = null;
            this.ascentM = 0;
            this.descentM = 0;
        }

        snapshot() {
            return {
                status: this.status,
                canResume: this.status === 'paused'
                    && Boolean(this.snapshotValue && this.snapshotValue.status === 'connected'),
                elapsedSec: this.elapsedSec,
                distanceKm: this.distanceKm,
                metrics: this.currentMetrics(),
                sampleCount: this.samples.length,
                routeId: this.route ? this.route.id : null,
                routeName: this.route ? this.route.name : 'Rodaje libre',
                routeProgressM: this.routeProgress ? this.routeProgress.distanceM : 0,
                routeTotalDistanceM: this.route ? this.route.totalDistanceM : null,
                routeGradePercent: this.routeGradePercent,
                routeCompleted: Boolean(this.routeProgress && this.routeProgress.completed),
                ascentM: this.ascentM,
                descentM: this.descentM,
                error: this.error,
                autosaveError: this.autosaveError,
                saveResult: this.saveResult
            };
        }

        emit() {
            const state = this.snapshot();
            this.onChange(state);
            return state;
        }

        updateReadings(snapshot) {
            if (snapshot && typeof snapshot === 'object') this.snapshotValue = snapshot;
        }

        currentMetrics() {
            const current = {};
            const sourceState = this.snapshotValue || {};
            const values = sourceState.metrics || {};
            const sources = sourceState.metricSources || {};
            const timestamps = sourceState.metricUpdatedAt || {};
            const now = this.clock();
            for (const key of METRICS) {
                const value = values[key];
                const timestamp = timestamps[key];
                const fresh = typeof timestamp === 'number' && Number.isFinite(timestamp)
                    && now >= timestamp && now - timestamp <= 5000;
                current[key] = fresh && typeof value === 'number' && Number.isFinite(value)
                    ? value : null;
                current[key + 'Source'] = current[key] == null
                    ? 'unavailable'
                    : (sources[key] === 'estimated' ? 'estimated' : 'measured');
            }
            return current;
        }

        start(snapshot, sensorDevices = [], route = null) {
            if (!snapshot || snapshot.status !== 'connected') {
                throw new Error('Conecta un rodillo o sensor antes de iniciar el entrenamiento.');
            }
            if (this.status === 'running' || this.status === 'paused') {
                throw new Error('Ya hay un entrenamiento indoor activo.');
            }
            this.snapshotValue = snapshot;
            if (route !== null) {
                if (!route || route.source !== 'gpx' || !Array.isArray(route.points)
                    || !Number.isFinite(route.totalDistanceM) || route.totalDistanceM <= 0
                    || !rootRouteEngine()) {
                    throw new Error('El recorrido virtual seleccionado no es válido.');
                }
                this.route = route;
            } else {
                this.route = null;
            }
            this.recoveredRoute = null;
            this.routeProgress = null;
            this.routeGradePercent = null;
            this.ascentM = 0;
            this.descentM = 0;
            this.startedAt = new Date(this.clock());
            this.sessionId = typeof this.store.createId === 'function'
                ? this.store.createId()
                : 'indoor-' + this.clock().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
            this.lastTickAt = this.clock();
            this.elapsedSec = 0;
            this.distanceKm = 0;
            this.samples = [];
            this.aggregates = blankAggregate();
            this.sensorDevices = Array.isArray(sensorDevices) ? sensorDevices.slice() : [];
            if (snapshot.deviceName) {
                this.sensorDevices.unshift({
                    name: snapshot.deviceName,
                    transport: 'bluetooth-le',
                    profiles: ['fitness-machine-service'],
                    services: ['00001826-0000-1000-8000-00805f9b34fb'],
                    capabilities: METRICS.filter(key => snapshot.metrics && Number.isFinite(snapshot.metrics[key]))
                });
            }
            this.saveResult = null;
            this.error = null;
            this.status = 'running';
            this.startTimer();
            void this.persistDraft();
            return this.emit();
        }

        startTimer() {
            if (this.interval !== null) clearInterval(this.interval);
            this.lastTickAt = this.clock();
            this.interval = setInterval(() => {
                try { this.tick(); }
                catch (error) {
                    this.error = error && error.message ? error.message : 'Error al registrar la sesión indoor.';
                    this.emit();
                }
            }, 1000);
        }

        tick(now = this.clock()) {
            if (this.status !== 'running') return this.snapshot();
            const elapsedMs = Math.max(0, now - this.lastTickAt);
            this.lastTickAt = now;
            if (elapsedMs < 250) return this.snapshot();
            const deltaSec = elapsedMs / 1000;
            this.elapsedSec += deltaSec;
            const metrics = this.currentMetrics();
            const speed = metrics.speedKmh;
            if (speed !== null && speed > 0) this.distanceKm += speed * deltaSec / 3600;
            if (this.route) {
                const engine = rootRouteEngine();
                this.routeProgress = engine.progressAtDistance(this.route, this.distanceKm * 1000);
                this.routeGradePercent = this.routeProgress.gradePercent;
                this.ascentM = this.routeProgress.ascentM;
                this.descentM = this.routeProgress.descentM;
            }

            for (const key of METRICS) {
                const value = metrics[key];
                if (value === null) continue;
                const aggregate = this.aggregates[key];
                aggregate.total += value * deltaSec;
                aggregate.count += deltaSec;
                aggregate.maximum = aggregate.maximum === null ? value : Math.max(aggregate.maximum, value);
                aggregate.sources.add(metrics[key + 'Source']);
            }

            const elapsedSec = Math.floor(this.elapsedSec);
            const lastSample = this.samples.length ? this.samples[this.samples.length - 1].elapsedSec : -1;
            if (elapsedSec > lastSample) {
                const sample = { elapsedSec };
                METRICS.forEach(key => { sample[key] = metrics[key]; });
                this.samples.push(sample);
            }
            if (now - this.lastAutosaveAt >= this.autosaveIntervalMs) void this.persistDraft();
            return this.emit();
        }

        pause() {
            if (this.status !== 'running') throw new Error('El entrenamiento no está en marcha.');
            this.tick();
            if (this.interval !== null) clearInterval(this.interval);
            this.interval = null;
            this.status = 'paused';
            this.pausedAt = this.clock();
            void this.persistDraft();
            return this.emit();
        }

        resume() {
            if (this.status !== 'paused') throw new Error('El entrenamiento no está en pausa.');
            if (!this.snapshotValue || this.snapshotValue.status !== 'connected') {
                throw new Error('Reconecta un rodillo o sensor antes de reanudar el entrenamiento.');
            }
            this.status = 'running';
            this.pausedAt = null;
            this.startTimer();
            return this.emit();
        }

        async finish() {
            if (!['running', 'paused', 'save-error'].includes(this.status)) {
                throw new Error('No hay un entrenamiento indoor que finalizar.');
            }
            if (this.status === 'running') this.tick();
            if (this.interval !== null) clearInterval(this.interval);
            this.interval = null;
            this.status = 'saving';
            this.emit();

            const endedAt = new Date(this.clock());
            await this.draftSavePromise.catch(() => {});
            const input = this.sessionInput(endedAt);
            try {
                this.saveResult = await this.store.saveSession(input, this.samples);
                this.status = 'saved';
                this.error = null;
                this.autosaveError = null;
                return this.emit();
            } catch (error) {
                this.status = 'save-error';
                this.error = error && error.message ? error.message : 'No se pudo guardar el entrenamiento indoor.';
                this.emit();
                throw error;
            }
        }

        sessionInput(endedAt) {
            const metrics = {};
            const sensorSources = {};
            for (const key of METRICS) {
                const aggregate = this.aggregates[key];
                const source = aggregate.count === 0 ? 'unavailable'
                    : (aggregate.sources.size === 1 ? [...aggregate.sources][0] : 'estimated');
                metrics[key] = {
                    average: aggregate.count ? aggregate.total / aggregate.count : null,
                    maximum: aggregate.maximum,
                    source
                };
                sensorSources[key] = source;
            }
            const hasRouteElevation = this.route && this.route.hasElevation;
            const hasRecoveredElevation = !this.route && this.recoveredRoute
                && this.recoveredRoute.elevationSource === 'virtual-route';
            return {
                id: this.sessionId,
                type: 'indoor',
                startedAt: this.startedAt.toISOString(),
                endedAt: endedAt ? endedAt.toISOString() : null,
                durationSec: this.elapsedSec,
                distanceKm: this.distanceKm,
                distanceSource: this.distanceKm > 0 ? 'virtual' : 'unavailable',
                ascentM: hasRouteElevation || hasRecoveredElevation ? this.ascentM : 0,
                descentM: hasRouteElevation || hasRecoveredElevation ? this.descentM : 0,
                elevationSource: hasRouteElevation || hasRecoveredElevation ? 'virtual-route' : 'unavailable',
                caloriesKcal: null,
                routeId: this.route ? this.route.id : (this.recoveredRoute && this.recoveredRoute.id) || null,
                routeName: this.route ? this.route.name
                    : (this.recoveredRoute && this.recoveredRoute.name) || 'Rodaje libre',
                metrics,
                sensorSources,
                sensorDevices: this.sensorDevices
            };
        }

        recorderState() {
            return {
                aggregates: Object.fromEntries(METRICS.map(key => {
                    const aggregate = this.aggregates[key];
                    return [key, {
                        total: aggregate.total,
                        count: aggregate.count,
                        maximum: aggregate.maximum,
                        sources: [...aggregate.sources]
                    }];
                }))
            };
        }

        persistDraft() {
            if (typeof this.store.saveDraft !== 'function'
                || !['running', 'paused'].includes(this.status)) return Promise.resolve(null);
            if (this.draftSaveInFlight) return this.draftSavePromise;
            this.draftSaveInFlight = true;
            const sampleCount = this.samples.length;
            const input = this.sessionInput(null);
            const state = this.recorderState();
            const pending = this.draftSavePromise.catch(() => {}).then(() =>
                this.store.saveDraft(input, this.samples.slice(this.persistedSampleCount, sampleCount), state)
            );
            this.draftSavePromise = pending.then(result => {
                this.persistedSampleCount = Math.max(this.persistedSampleCount, sampleCount);
                this.lastAutosaveAt = this.clock();
                this.autosaveError = null;
                this.draftSaveInFlight = false;
                this.emit();
                return result;
            }, error => {
                this.autosaveError = error && error.message
                    ? error.message : 'No se pudo guardar el borrador indoor.';
                this.draftSaveInFlight = false;
                this.emit();
                throw error;
            });
            this.draftSavePromise.catch(() => {});
            return this.draftSavePromise;
        }

        restore(draft, samples = [], route = null) {
            if (this.status !== 'idle') throw new Error('No se puede restaurar una sesión sobre otro entrenamiento.');
            if (!draft || draft.type !== 'indoor' || draft.endedAt != null) {
                throw new TypeError('El borrador de entrenamiento indoor no es válido.');
            }
            const session = typeof this.store.validateSession === 'function'
                ? this.store.validateSession(draft) : draft;
            const restoredSamples = typeof this.store.validateSamples === 'function'
                ? this.store.validateSamples(session.id, samples) : samples;
            if (!Array.isArray(restoredSamples)) throw new TypeError('Las muestras del borrador no son válidas.');
            this.sessionId = session.id;
            this.startedAt = new Date(session.startedAt);
            this.lastTickAt = this.clock();
            this.elapsedSec = session.durationSec;
            this.distanceKm = session.distanceKm;
            this.samples = restoredSamples;
            this.persistedSampleCount = restoredSamples.length;
            this.sensorDevices = session.sensorDevices || [];
            this.route = route && route.id === session.routeId ? route : null;
            this.recoveredRoute = !this.route && session.routeId ? {
                id: session.routeId,
                name: session.routeName,
                elevationSource: session.elevationSource
            } : null;
            this.routeProgress = this.route && rootRouteEngine()
                ? rootRouteEngine().progressAtDistance(this.route, this.distanceKm * 1000) : null;
            this.routeGradePercent = this.routeProgress ? this.routeProgress.gradePercent : null;
            this.ascentM = this.routeProgress ? this.routeProgress.ascentM : session.ascentM;
            this.descentM = this.routeProgress ? this.routeProgress.descentM : session.descentM;
            this.saveResult = null;
            this.error = null;
            this.autosaveError = null;
            this.lastAutosaveAt = this.clock();
            const storedAggregates = draft.recorderState && draft.recorderState.aggregates;
            this.aggregates = blankAggregate();
            for (const key of METRICS) {
                const stored = storedAggregates && storedAggregates[key];
                if (!stored || !Number.isFinite(stored.total) || !Number.isFinite(stored.count)
                    || stored.count < 0 || (stored.maximum !== null && !Number.isFinite(stored.maximum))) continue;
                this.aggregates[key] = {
                    total: stored.total,
                    count: stored.count,
                    maximum: stored.maximum,
                    sources: new Set(Array.isArray(stored.sources)
                        ? stored.sources.filter(source => ['measured', 'estimated'].includes(source))
                        : [])
                };
            }
            this.snapshotValue = { status: 'disconnected', metrics: {}, metricSources: {}, metricUpdatedAt: {} };
            this.status = 'paused';
            this.pausedAt = this.clock();
            return this.emit();
        }

        dispose() {
            if (this.interval !== null) clearInterval(this.interval);
            this.interval = null;
        }
    }

    return Object.freeze({ IndoorWorkoutRecorder, METRICS });
});
