'use strict';

/*
 * SENDA MTB · FTMS indoor session controller.
 * Keeps virtual training state separate from outdoor recording and GPS.
 * Call prepare() while opening the screen; connect() must be invoked directly
 * by a user action so browser BLE permission prompts keep their user gesture.
 */
(function (root, factory) {
    const api = factory();
    root.SendaIndoorTrainer = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const METRIC_LIMITS = Object.freeze({
        speedKmh: [0, 120],
        cadenceRpm: [0, 250],
        heartRateBpm: [0, 250],
        powerWatts: [0, 3000],
        resistanceLevel: [0, 255],
        averageSpeedKmh: [0, 120],
        averageCadenceRpm: [0, 250],
        averagePowerWatts: [0, 3000],
        totalDistanceM: [0, 0xffffff],
        elapsedTimeSec: [0, 0xffff],
        remainingTimeSec: [0, 0xffff],
        metabolicEquivalent: [0, 25]
    });

    function emptyMetrics() {
        return Object.fromEntries(Object.keys(METRIC_LIMITS).map(key => [key, null]));
    }

    class IndoorTrainerSession {
        constructor(adapter, onChange = () => {}) {
            if (!adapter || typeof adapter !== 'object') {
                throw new TypeError('Se necesita el adaptador BLE de SENDA.');
            }
            this.adapter = adapter;
            this.onChange = typeof onChange === 'function' ? onChange : () => {};
            this.preparation = null;
            this.prepared = false;
            this.generation = 0;
            this.deviceId = null;
            this.connectionOperation = null;
            this.controlOperation = Promise.resolve();
            this.state = {
                status: 'idle',
                bluetoothEnabled: null,
                bluetoothBusy: false,
                deviceName: null,
                metrics: emptyMetrics(),
                metricSources: {},
                metricUpdatedAt: {},
                lastReadingAt: null,
                controlAvailable: false,
                simulationAvailable: false,
                controlGranted: false,
                controlBusy: false,
                resistanceRange: null,
                inclinationRange: null,
                inclinationRangeSource: null,
                disconnectPending: false,
                disconnecting: false,
                controlReason: 'Conecta un rodillo FTMS para consultar sus capacidades.',
                error: null
            };
        }

        snapshot() {
            const metrics = { ...this.state.metrics };
            const metricSources = { ...this.state.metricSources };
            const metricUpdatedAt = { ...this.state.metricUpdatedAt };
            const now = Date.now();
            for (const key of Object.keys(metrics)) {
                const updatedAt = metricUpdatedAt[key];
                if (typeof updatedAt !== 'number' || now < updatedAt || now - updatedAt > 5000) {
                    metrics[key] = null;
                    metricSources[key] = 'unavailable';
                }
            }
            return {
                ...this.state,
                metrics,
                metricSources,
                metricUpdatedAt,
                resistanceRange: this.state.resistanceRange ? { ...this.state.resistanceRange } : null,
                inclinationRange: this.state.inclinationRange ? { ...this.state.inclinationRange } : null
            };
        }

        emit(patch = {}) {
            this.state = { ...this.state, ...patch };
            this.onChange(this.snapshot());
            return this.snapshot();
        }

        async prepare() {
            if (this.preparation) return this.preparation;
            if (typeof this.adapter.init !== 'function') {
                throw new Error('El adaptador Bluetooth no está disponible.');
            }
            this.preparation = Promise.resolve()
                .then(() => this.adapter.init())
                .then(async () => {
                    const bluetoothEnabled = typeof this.adapter.isEnabled === 'function'
                        ? await this.adapter.isEnabled() : null;
                    this.prepared = true;
                    this.emit({ bluetoothEnabled });
                    return true;
                })
                .catch(error => {
                    this.preparation = null;
                    this.prepared = false;
                    this.emit({ error: error && error.message ? error.message : 'No se pudo preparar Bluetooth.' });
                    throw error;
                });
            return this.preparation;
        }

        async enableBluetooth() {
            if (!this.prepared) await this.prepare();
            if (typeof this.adapter.requestEnable !== 'function') {
                throw new Error('Este adaptador no permite solicitar la activación de Bluetooth desde SENDA.');
            }
            this.emit({ bluetoothBusy: true, error: null });
            try {
                await this.adapter.requestEnable();
                const enabled = typeof this.adapter.isEnabled === 'function'
                    ? await this.adapter.isEnabled() : true;
                if (!enabled) throw new Error('Bluetooth continúa apagado. Actívalo desde los ajustes del teléfono.');
                this.emit({ bluetoothEnabled: true, bluetoothBusy: false, error: null });
                return true;
            } catch (error) {
                this.emit({
                    bluetoothEnabled: false,
                    bluetoothBusy: false,
                    error: error && error.message ? error.message : 'No se pudo activar Bluetooth.'
                });
                throw error;
            }
        }

        acceptReading(reading, generation) {
            if (generation !== this.generation || this.state.status === 'disconnected') return;
            if (!reading || typeof reading !== 'object') return;
            const metrics = { ...this.state.metrics };
            const metricSources = { ...this.state.metricSources };
            const metricUpdatedAt = { ...this.state.metricUpdatedAt };
            let changed = false;
            const now = Date.now();
            for (const [key, range] of Object.entries(METRIC_LIMITS)) {
                if (!Object.prototype.hasOwnProperty.call(reading, key)) continue;
                const value = reading[key];
                if (typeof value !== 'number' || !Number.isFinite(value)
                    || value < range[0] || value > range[1]) continue;
                metrics[key] = value;
                metricSources[key] = ['measured', 'estimated'].includes(reading.source)
                    ? reading.source : 'unavailable';
                metricUpdatedAt[key] = now;
                changed = true;
            }
            if (!changed) return;
            this.emit({
                metrics,
                metricSources,
                metricUpdatedAt,
                lastReadingAt: now,
                deviceName: reading.deviceName || this.state.deviceName
            });
        }

        async connect() {
            if (this.state.status === 'connecting') {
                throw new Error('Ya hay una conexión de rodillo en curso.');
            }
            if (this.state.disconnectPending || this.deviceId) {
                throw new Error('Hay una desconexión del rodillo pendiente. Reinténtala antes de conectar otro equipo.');
            }
            if (this.state.status === 'connected') {
                throw new Error('Ya hay un rodillo conectado.');
            }
            const operation = this.performConnect();
            this.connectionOperation = operation;
            try {
                return await operation;
            } finally {
                if (this.connectionOperation === operation) this.connectionOperation = null;
            }
        }

        async performConnect() {
            const generation = ++this.generation;
            this.deviceId = null;
            this.emit({
                status: 'connecting',
                deviceName: null,
                error: null,
                controlAvailable: false,
                simulationAvailable: false,
                controlGranted: false,
                disconnectPending: false,
                controlBusy: false,
                resistanceRange: null,
                inclinationRange: null,
                controlReason: 'Consultando las capacidades del rodillo.',
                metrics: emptyMetrics(),
                metricSources: {},
                metricUpdatedAt: {},
                lastReadingAt: null
            });

            try {
                if (!this.prepared) {
                    if (this.preparation) await this.preparation;
                    else await this.prepare();
                }
                if (generation !== this.generation) return this.snapshot();
                if (typeof this.adapter.isEnabled === 'function') {
                    const enabled = await this.adapter.isEnabled();
                    if (generation !== this.generation) return this.snapshot();
                    this.emit({ bluetoothEnabled: enabled });
                    if (!enabled) throw new Error('Bluetooth está apagado. Actívalo para buscar un rodillo o sensores.');
                }
                // Keep this call directly in the user-triggered connect flow.
                const device = await this.adapter.pickFitnessMachine();
                if (generation !== this.generation) return this.snapshot();
                const deviceId = device && (device.deviceId || device.id);
                if (!deviceId) throw new Error('El selector no ha devuelto un identificador de dispositivo.');
                this.deviceId = deviceId;

                const info = await this.adapter.connectFitnessMachine(
                    device,
                    reading => this.acceptReading(reading, generation),
                    () => this.handleDisconnect(generation),
                    {
                        onControlPermissionLost: () => {
                            if (generation !== this.generation) return;
                            this.emit({
                                controlGranted: false,
                                controlReason: 'El rodillo ha retirado el permiso. Solicítalo de nuevo.'
                            });
                        },
                        onProtocolError: error => {
                            if (generation === this.generation) {
                                this.emit({ error: error && error.message ? error.message : 'Trama BLE no válida.' });
                            }
                        }
                    }
                );

                if (generation !== this.generation || this.deviceId !== deviceId
                    || this.state.status === 'disconnected') {
                    await this.adapter.disconnectFitnessMachine(deviceId);
                    if (this.deviceId === deviceId) this.deviceId = null;
                    return this.snapshot();
                }
                return this.emit({
                    status: 'connected',
                    deviceName: info.deviceName || device.name || 'Rodillo indoor',
                    controlAvailable: Boolean(info.controlAvailable),
                    simulationAvailable: Boolean(info.simulationAvailable),
                    controlGranted: false,
                    resistanceRange: info.resistanceRange || null,
                    inclinationRange: info.inclinationRange || null,
                    inclinationRangeSource: info.inclinationRangeSource || null,
                    controlReason: info.controlAvailable && info.simulationAvailable
                        ? 'El rodillo permite control de resistencia y simulación de pendiente.'
                        : info.controlAvailable
                            ? 'El rodillo permite control de resistencia.'
                            : (info.controlReason || 'El rodillo permite transmitir datos, pero no controlar la resistencia.'),
                    error: null
                });
            } catch (error) {
                if (generation !== this.generation) return this.snapshot();
                this.deviceId = null;
                if (error && error.message === 'Bluetooth está apagado. Actívalo para buscar un rodillo o sensores.') {
                    this.emit({
                        status: 'idle',
                        controlAvailable: false,
                        controlGranted: false,
                        controlBusy: false,
                        error: error.message
                    });
                    throw error;
                }
                return this.emit({
                    status: 'error',
                    controlAvailable: false,
                    controlGranted: false,
                    controlBusy: false,
                    error: error && error.message ? error.message : 'No se pudo conectar el rodillo.'
                });
            }
        }

        handleDisconnect(generation) {
            if (generation !== this.generation) return;
            this.deviceId = null;
            this.emit({
                status: 'disconnected',
                disconnectPending: false,
                controlGranted: false,
                controlBusy: false,
                metrics: emptyMetrics(),
                metricSources: {},
                metricUpdatedAt: {},
                lastReadingAt: null,
                controlReason: 'Rodillo desconectado. Vuelve a conectarlo para continuar.',
                error: null
            });
        }

        async requestControl() {
            if (this.state.status !== 'connected' || !this.deviceId) {
                throw new Error('No hay un rodillo conectado.');
            }
            if (!this.state.controlAvailable && !this.state.simulationAvailable) {
                throw new Error(this.state.controlReason || 'El control del rodillo no está disponible.');
            }
            if (this.state.controlGranted) return this.snapshot();
            if (this.state.controlBusy) throw new Error('Ya se está solicitando el control del rodillo.');
            const deviceId = this.deviceId;
            const generation = this.generation;
            this.emit({ controlBusy: true });
            const operation = Promise.resolve().then(() =>
                this.adapter.requestFitnessMachineControl(deviceId)
            );
            this.controlOperation = operation;
            try {
                await operation;
                if (generation !== this.generation || deviceId !== this.deviceId) return this.snapshot();
                return this.emit({
                    controlGranted: true,
                    controlBusy: false,
                    controlReason: 'Control del rodillo autorizado.'
                });
            } catch (error) {
                if (generation === this.generation) {
                    this.emit({
                        controlGranted: false,
                        controlBusy: false,
                        controlReason: error && error.message ? error.message : 'El rodillo ha rechazado el control.'
                    });
                }
                throw error;
            } finally {
                if (this.controlOperation === operation) this.controlOperation = Promise.resolve();
            }
        }

        async setSimulationGrade(gradePercent, options = {}) {
            if (this.state.status !== 'connected' || !this.deviceId) {
                throw new Error('No hay un rodillo conectado.');
            }
            if (!this.state.simulationAvailable) {
                throw new Error('El rodillo no admite simulación de pendiente FTMS.');
            }
            if (!this.state.controlGranted) {
                throw new Error('Solicita primero el control del rodillo.');
            }
            if (this.state.controlBusy) throw new Error('El rodillo está procesando otra operación.');
            const deviceId = this.deviceId;
            const generation = this.generation;
            this.emit({ controlBusy: true });
            const operation = Promise.resolve().then(() =>
                this.adapter.setFitnessMachineSimulation(deviceId, {
                    ...options,
                    gradePercent
                })
            );
            this.controlOperation = operation;
            try {
                const result = await operation;
                if (generation !== this.generation || deviceId !== this.deviceId) return result;
                this.emit({ controlBusy: false });
                return result;
            } catch (error) {
                if (generation === this.generation) {
                    this.emit({
                        controlBusy: false,
                        error: error && error.message ? error.message : 'No se pudo aplicar la pendiente virtual.'
                    });
                }
                throw error;
            } finally {
                if (this.controlOperation === operation) this.controlOperation = Promise.resolve();
            }
        }

        async setResistance(level) {
            if (this.state.status !== 'connected' || !this.deviceId) {
                throw new Error('No hay un rodillo conectado.');
            }
            if (!this.state.controlGranted) {
                throw new Error('Solicita primero el control del rodillo.');
            }
            if (this.state.controlBusy) throw new Error('El rodillo está procesando otra operación.');
            const deviceId = this.deviceId;
            const generation = this.generation;
            this.emit({ controlBusy: true });
            const operation = Promise.resolve().then(() =>
                this.adapter.setFitnessMachineResistance(deviceId, level)
            );
            this.controlOperation = operation;
            try {
                const result = await operation;
                if (generation !== this.generation || deviceId !== this.deviceId) return result;
                this.emit({ controlBusy: false });
                return result;
            } catch (error) {
                if (generation === this.generation) {
                    this.emit({
                        controlBusy: false,
                        error: error && error.message ? error.message : 'No se pudo cambiar la resistencia.'
                    });
                }
                throw error;
            } finally {
                if (this.controlOperation === operation) this.controlOperation = Promise.resolve();
            }
        }

        async disconnect() {
            if (this.state.disconnecting) {
                throw new Error('Ya se está cerrando la conexión del rodillo.');
            }
            const wasConnecting = this.state.status === 'connecting';
            const connectionOperation = wasConnecting ? this.connectionOperation : null;
            const deviceId = this.deviceId;
            ++this.generation;
            this.emit({
                status: 'idle',
                deviceName: null,
                controlAvailable: false,
                simulationAvailable: false,
                controlGranted: false,
                controlBusy: false,
                resistanceRange: null,
                inclinationRange: null,
                inclinationRangeSource: null,
                disconnectPending: Boolean(deviceId),
                disconnecting: true,
                controlReason: 'Rodillo desconectado.',
                error: null,
                metrics: emptyMetrics(),
                metricSources: {},
                metricUpdatedAt: {},
                lastReadingAt: null
            });
            try {
                if (connectionOperation) await connectionOperation.catch(() => {});
                else await this.controlOperation.catch(() => {});
                const pendingDeviceId = wasConnecting ? this.deviceId : (this.deviceId || deviceId);
                if (pendingDeviceId && typeof this.adapter.disconnectFitnessMachine === 'function') {
                    await this.adapter.disconnectFitnessMachine(pendingDeviceId);
                }
                this.deviceId = null;
                this.emit({ disconnectPending: false, disconnecting: false, error: null });
                return true;
            } catch (error) {
                this.emit({
                    disconnectPending: Boolean(this.deviceId || deviceId),
                    disconnecting: false,
                    error: error && error.message ? error.message : 'No se pudo desconectar el rodillo.'
                });
                throw error;
            }
        }
    }

    return Object.freeze({ IndoorTrainerSession, METRIC_LIMITS });
});
