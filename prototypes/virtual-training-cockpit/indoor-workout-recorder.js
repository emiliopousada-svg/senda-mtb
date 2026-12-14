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
        constructor(store, onChange = () => {}, clock = () => Date.now()) {
            if (!store || typeof store.saveSession !== 'function') {
                throw new TypeError('Se necesita el almacenamiento independiente de entrenamientos indoor.');
            }
            this.store = store;
            this.onChange = typeof onChange === 'function' ? onChange : () => {};
            this.clock = clock;
            this.interval = null;
            this.snapshotValue = null;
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
            this.routeProgress = null;
            this.routeGradePercent = null;
            this.ascentM = 0;
            this.descentM = 0;
        }

        snapshot() {
            return {
                status: this.status,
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
            this.routeProgress = null;
            this.routeGradePercent = null;
            this.ascentM = 0;
            this.descentM = 0;
            this.startedAt = new Date(this.clock());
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
            return this.emit();
        }

        pause() {
            if (this.status !== 'running') throw new Error('El entrenamiento no está en marcha.');
            this.tick();
            if (this.interval !== null) clearInterval(this.interval);
            this.interval = null;
            this.status = 'paused';
            this.pausedAt = this.clock();
            return this.emit();
        }

        resume() {
            if (this.status !== 'paused') throw new Error('El entrenamiento no está en pausa.');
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
            const input = {
                type: 'indoor',
                startedAt: this.startedAt.toISOString(),
                endedAt: endedAt.toISOString(),
                durationSec: this.elapsedSec,
                distanceKm: this.distanceKm,
                distanceSource: this.distanceKm > 0 ? 'virtual' : 'unavailable',
                ascentM: this.route && this.route.hasElevation ? this.ascentM : 0,
                descentM: this.route && this.route.hasElevation ? this.descentM : 0,
                elevationSource: this.route && this.route.hasElevation ? 'virtual-route' : 'unavailable',
                caloriesKcal: null,
                routeId: this.route ? this.route.id : null,
                routeName: this.route ? this.route.name : 'Rodaje libre',
                metrics,
                sensorSources,
                sensorDevices: this.sensorDevices
            };
            try {
                this.saveResult = await this.store.saveSession(input, this.samples);
                this.status = 'saved';
                this.error = null;
                return this.emit();
            } catch (error) {
                this.status = 'save-error';
                this.error = error && error.message ? error.message : 'No se pudo guardar el entrenamiento indoor.';
                this.emit();
                throw error;
            }
        }

        dispose() {
            if (this.interval !== null) clearInterval(this.interval);
            this.interval = null;
        }
    }

    return Object.freeze({ IndoorWorkoutRecorder, METRICS });
});
