'use strict';

function createNativeGpsBridge(dependencies = {}) {
    const {
        getPlugin,
        getSession,
        onPosition,
        onCheckpoint,
        onInterrupted = () => {},
        onError = () => {},
        isRecording = () => false,
        isVisible = () => true,
        isAppVisible = isVisible,
        setTimeout: scheduleTimeout = setTimeout,
        clearTimeout: cancelTimeout = clearTimeout,
        pollIntervalMs = 1000,
        lowPowerPollIntervalMs = 5000,
        batchSize = 250,
        autoPoll = true
    } = dependencies;

    let activeSessionId = null;
    let activeMode = 'recording';
    let activeLowPower = false;
    let serviceActive = false;
    let servicePaused = true;
    let pauseTransition = false;
    let pollTimer = null;
    let drainPromise = null;
    let drainSessionId = null;
    let startPromise = null;
    let appliedSessionId = null;
    let appliedSequence = 0;
    let durableSessionId = null;
    let durableSequence = 0;
    let lastError = null;
    let recoveryAttempt = 0;
    let interruptionRequiresManualResume = false;
    let manualResumeRequested = false;
    let lifecycleGeneration = 0;
    const backgroundRestartBlockedMessage =
        'Android detuvo el servicio GPS mientras la app estaba en segundo plano. Las posiciones pendientes se conservan; abre SENDA para reanudar.';

    function plugin() {
        try {
            return typeof getPlugin === 'function' ? getPlugin() : null;
        } catch (error) {
            reportError(error);
            return null;
        }
    }

    function isAvailable() {
        const api = plugin();
        return Boolean(api
            && typeof api.start === 'function'
            && typeof api.setMode === 'function'
            && typeof api.stop === 'function'
            && typeof api.getStatus === 'function'
            && typeof api.getPendingEvents === 'function'
            && typeof api.acknowledgeEvents === 'function'
            && typeof api.discardSession === 'function');
    }

    function currentSession() {
        const value = typeof getSession === 'function' ? getSession() : null;
        if (!value || typeof value.sessionId !== 'string' || !value.sessionId.trim()) return null;
        const sequence = Number(value.lastSequence);
        return {
            sessionId: value.sessionId.trim(),
            lastSequence: Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : 0,
            lowPower: value.lowPower === true
        };
    }

    function normalizePosition(event) {
        const coords = event && event.coords && typeof event.coords === 'object'
            ? event.coords : {};
        const finiteOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
        return {
            coords: {
                latitude: finiteOrNull(coords.latitude),
                longitude: finiteOrNull(coords.longitude),
                accuracy: finiteOrNull(coords.accuracy),
                altitude: finiteOrNull(coords.altitude),
                altitudeAccuracy: finiteOrNull(coords.altitudeAccuracy),
                speed: finiteOrNull(coords.speed),
                heading: finiteOrNull(coords.heading)
            },
            timestamp: Number.isFinite(event && event.timestamp) ? event.timestamp : Date.now()
        };
    }

    function reportError(error) {
        lastError = error instanceof Error ? error : new Error(String(error || 'Error del GPS nativo.'));
        try { onError(lastError); } catch (_) {}
    }

    function isRecordingSession() {
        return typeof isRecording === 'function' && isRecording();
    }

    function notifyInterruption(reason, status) {
        if (isRecordingSession()) {
            interruptionRequiresManualResume = true;
            manualResumeRequested = false;
        }
        onInterrupted({ reason, status: status || null });
    }

    function guardStartForInterruption(status, sessionId) {
        if (!isRecordingSession() || manualResumeRequested || !status
            || status.sessionId !== sessionId
            || activeSessionId !== sessionId || !serviceActive) return false;
        const stoppedByUser = status.stoppedByUser === true;
        const serviceWasPaused = status.active === true && status.paused === true;
        const stopped = status.active === false || status.serviceRunning === false;
        if (!stoppedByUser && !serviceWasPaused && !stopped) return false;
        interruptionRequiresManualResume = true;
        serviceActive = status.active === true;
        servicePaused = true;
        clearPoll();
        const reason = stoppedByUser
            ? 'user-stopped'
            : serviceWasPaused
                ? 'heartbeat-timeout'
                : status.lastError ? 'service-error' : 'service-stopped';
        notifyInterruption(reason, status);
        return true;
    }

    function canStartService() {
        if (isAppVisible()) return true;
        if (!lastError || lastError.message !== backgroundRestartBlockedMessage) {
            reportError(new Error(backgroundRestartBlockedMessage));
        }
        return false;
    }

    function clearPoll() {
        if (pollTimer === null) return;
        cancelTimeout(pollTimer);
        pollTimer = null;
    }

    async function withPauseTransition(operation) {
        pauseTransition = true;
        clearPoll();
        try {
            return await operation();
        } finally {
            endPauseTransition();
        }
    }

    function endPauseTransition() {
        pauseTransition = false;
        if (serviceActive && !servicePaused) schedulePoll();
    }

    function schedulePoll(delay) {
        if (!autoPoll || pollTimer !== null || !serviceActive || servicePaused || pauseTransition
            || !isVisible()) return;
        const session = currentSession();
        const interval = delay === undefined
            ? session && session.sessionId === activeSessionId && session.lowPower
                ? Math.max(pollIntervalMs, lowPowerPollIntervalMs)
                : pollIntervalMs
            : delay;
        pollTimer = scheduleTimeout(async () => {
            pollTimer = null;
            try {
                await monitorService();
                if (serviceActive && !servicePaused && !pauseTransition) {
                    await drain();
                }
            } catch (error) {
                reportError(error);
            } finally {
                schedulePoll();
            }
        }, Math.max(100, interval));
    }

    async function acknowledge(api, sessionId, sequence) {
        if (!Number.isSafeInteger(sequence) || sequence < 0) {
            throw new Error('La secuencia GPS confirmada no es válida.');
        }
        if (sequence > 0) {
            await api.acknowledgeEvents({ sessionId, throughSequence: sequence });
        }
    }

    async function drain(options = {}) {
        const session = currentSession();
        const sessionId = options.sessionId || (session && session.sessionId) || activeSessionId;
        if (!sessionId) return { processed: 0, pending: false };
        if (drainPromise) {
            if (drainSessionId !== sessionId) {
                throw new Error('Hay otra sesión GPS procesándose.');
            }
            return drainPromise;
        }

        const operation = (async () => {
            const api = plugin();
            if (!api) throw new Error('El servicio GPS nativo de Android no está disponible.');

            let checkpoint = session && session.sessionId === sessionId ? session.lastSequence : 0;
            if (durableSessionId !== sessionId) {
                durableSessionId = sessionId;
                durableSequence = checkpoint;
                appliedSessionId = sessionId;
                appliedSequence = checkpoint;
            } else {
                checkpoint = Math.max(checkpoint, durableSequence);
                durableSequence = checkpoint;
                if (appliedSessionId !== sessionId) {
                    appliedSessionId = sessionId;
                    appliedSequence = checkpoint;
                } else {
                    appliedSequence = Math.max(appliedSequence, checkpoint);
                }
            }

            // Recover the crash window: IndexedDB checkpoint committed, SQLite ACK not yet sent.
            await acknowledge(api, sessionId, checkpoint);

            let processed = 0;
            let pending = false;
            let batches = 0;
            let firstPositionHandled = false;
            do {
                const response = await api.getPendingEvents({
                    sessionId,
                    afterSequence: checkpoint,
                    limit: Math.max(1, Math.min(1000, batchSize))
                });
                if (!response || response.sessionId !== sessionId || !Array.isArray(response.events)) {
                    throw new Error('El servicio GPS devolvió un lote de posiciones no válido.');
                }

                const events = response.events;
                pending = Boolean(response.hasMore);
                if (!events.length) break;
                let batchCheckpoint = checkpoint;
                let batchProcessed = 0;

                for (const event of events) {
                    const sequence = Number(event && event.sequence);
                    if (!Number.isSafeInteger(sequence) || sequence < 1) {
                        throw new Error('El servicio GPS devolvió una secuencia no válida.');
                    }
                    if (!event || event.sessionId !== sessionId) {
                        throw new Error('Se recibió una posición de otra sesión GPS.');
                    }
                    if (sequence <= batchCheckpoint) continue;

                    // A point already applied in this WebView but not yet checkpointed
                    // must not be added to the in-memory track a second time.
                    if (appliedSessionId !== sessionId || sequence > appliedSequence) {
                        const position = normalizePosition(event);
                        if (options.recordWhilePaused === true) position.nativeReplayDuringPause = true;
                        await onPosition(position, event);
                        appliedSessionId = sessionId;
                        appliedSequence = sequence;
                    }
                    if (!firstPositionHandled && typeof options.onFirstPosition === 'function') {
                        firstPositionHandled = true;
                        await options.onFirstPosition(event.timestamp);
                    }

                    batchCheckpoint = sequence;
                    batchProcessed++;
                }

                if (batchCheckpoint > checkpoint) {
                    if (typeof onCheckpoint !== 'function') {
                        throw new Error('No hay un guardado duradero configurado para las posiciones GPS.');
                    }
                    const committed = await onCheckpoint(sessionId, batchCheckpoint);
                    if (committed === false) {
                        throw new Error('No se pudo guardar el punto GPS antes de confirmarlo.');
                    }

                    checkpoint = batchCheckpoint;
                    durableSessionId = sessionId;
                    durableSequence = batchCheckpoint;
                    await acknowledge(api, sessionId, batchCheckpoint);
                    processed += batchProcessed;
                }

                batches++;
                pending = Boolean(response.hasMore);
                if (!options.all || !pending) break;
                if (batches >= 2000) throw new Error('La cola GPS supera el límite de recuperación de seguridad.');
            } while (pending);

            return { processed, pending };
        })();

        drainPromise = operation;
        drainSessionId = sessionId;
        try {
            return await operation;
        } finally {
            if (drainPromise === operation) {
                drainPromise = null;
                drainSessionId = null;
            }
        }
    }

    async function monitorService() {
        const api = plugin();
        if (!api || !activeSessionId || servicePaused || pauseTransition) return;
        const generation = lifecycleGeneration;
        const status = await api.getStatus();
        if (generation !== lifecycleGeneration) return;
        if (status && status.sessionId && status.sessionId !== activeSessionId) {
            throw new Error('La sesión GPS activa ha cambiado inesperadamente.');
        }
        if (status && status.stoppedByUser === true) {
            if (serviceActive) {
                reportError(new Error(
                    'El GPS se detuvo desde la notificación; las posiciones pendientes se conservan.'
                ));
            }
            serviceActive = false;
            servicePaused = true;
            clearPoll();
            notifyInterruption('user-stopped', status);
            return;
        }
        if (status && status.active === true && status.paused === true && !servicePaused) {
            servicePaused = true;
            reportError(new Error(
                'El GPS se pausó tras 15 minutos sin confirmación de SENDA; reanuda la sesión desde la app.'
            ));
            clearPoll();
            notifyInterruption('heartbeat-timeout', status);
            return;
        }
        if (status && status.lastError) {
            const message = String(status.lastError);
            if (!lastError || message !== lastError.message) reportError(new Error(message));
        }
        if (status && (status.active === false || status.serviceRunning === false)) {
            if (isRecordingSession()) {
                serviceActive = false;
                servicePaused = true;
                clearPoll();
                const permissionRevoked = status.lastError
                    && /permiso.*ubicaci[oó]n/i.test(String(status.lastError));
                const locationDisabled = status.lastError
                    && /ubicaci[oó]n.*desactivad/i.test(String(status.lastError));
                notifyInterruption(permissionRevoked
                    ? 'permission-revoked'
                    : locationDisabled ? 'location-disabled'
                    : status.lastError ? 'service-error' : 'service-stopped', status);
                return;
            }
            if (!canStartService()) return;
            const delays = [2000, 5000, 15000];
            const delay = delays[Math.min(recoveryAttempt, delays.length - 1)];
            recoveryAttempt++;
            try {
                const session = currentSession();
                const lowPower = Boolean(session && session.sessionId === activeSessionId
                    && session.lowPower);
                await api.start({ sessionId: activeSessionId, mode: activeMode, lowPower });
                activeLowPower = lowPower;
                lastError = null;
            } catch (error) {
                reportError(error);
            }
            schedulePoll(delay);
        } else if (status && status.active === true) {
            recoveryAttempt = 0;
            if (lastError && lastError.message === backgroundRestartBlockedMessage) lastError = null;
        }
    }

    async function start(options = {}) {
        const requestedSession = currentSession();
        if (activeSessionId && requestedSession
            && activeSessionId !== requestedSession.sessionId) {
            interruptionRequiresManualResume = false;
            manualResumeRequested = false;
        }
        if (interruptionRequiresManualResume && !manualResumeRequested) return false;
        if (startPromise) {
            // Automatic resume can be requested by onPos() while the first start()
            // is awaiting the drain that is currently invoking onPos(). Reusing
            // startPromise here would make each wait for the other forever.
            if (drainPromise && requestedSession
                && requestedSession.sessionId === drainSessionId) {
                const api = plugin();
                if (!api) return false;
                const mode = options.mode === 'following' ? 'following' : 'recording';
                const paused = options.paused === true;
                const lowPower = options.lowPower === true;
                if (activeLowPower !== lowPower) clearPoll();
                const status = await api.getStatus();
                if (status && status.active && status.sessionId !== requestedSession.sessionId) {
                    throw new Error('Android mantiene otra sesión GPS activa.');
                }
                if (guardStartForInterruption(status, requestedSession.sessionId)) return false;
                if (status && status.active) {
                    await api.setMode({
                        sessionId: requestedSession.sessionId,
                        mode,
                        paused,
                        lowPower
                    });
                } else {
                    if (!canStartService()) return false;
                    await api.start({ sessionId: requestedSession.sessionId, mode, lowPower });
                    if (paused) {
                        await api.setMode({
                            sessionId: requestedSession.sessionId,
                            mode,
                            paused: true,
                            lowPower
                        });
                    }
                }
                activeSessionId = requestedSession.sessionId;
                activeMode = mode;
                activeLowPower = lowPower;
                serviceActive = true;
                servicePaused = paused;
                interruptionRequiresManualResume = false;
                manualResumeRequested = false;
                pauseTransition = false;
                return true;
            }
            return startPromise;
        }
        const operation = (async () => {
            const api = plugin();
            if (!api) return false;
            const session = requestedSession || currentSession();
            if (!session) throw new Error('No existe una sesión de grabación para iniciar el GPS nativo.');
            const sessionId = session.sessionId;
            // onPos() may trigger automatic resume while this bridge is draining
            // the very fix that detected movement. Do not await that same drain.
            const drainAlreadyRunning = Boolean(drainPromise && drainSessionId === sessionId);
            const mode = options.mode === 'following' ? 'following' : 'recording';
            const paused = options.paused === true;
            const lowPower = options.lowPower === true;
            const replayTransition = options.recordWhilePaused === true;
            if (activeLowPower !== lowPower) clearPoll();

            if (activeSessionId && activeSessionId !== sessionId && serviceActive) {
                throw new Error('Hay otra sesión GPS nativa activa. Finalízala antes de iniciar una nueva.');
            }
            if (typeof onCheckpoint !== 'function') {
                throw new Error('No está disponible el guardado duradero de la sesión GPS.');
            }

            lifecycleGeneration++;
            const startGeneration = lifecycleGeneration;
            if (replayTransition) {
                pauseTransition = true;
                clearPoll();
            }

            try {
                if (replayTransition && drainPromise) await drainPromise;
                const initialSaved = await onCheckpoint(sessionId, session.lastSequence);
                if (initialSaved === false) throw new Error('No se pudo guardar el inicio de la sesión GPS.');

                const status = await api.getStatus();
                if (status && status.active && status.sessionId !== sessionId) {
                    throw new Error('Android mantiene otra sesión GPS activa.');
                }
                if (guardStartForInterruption(status, sessionId)) return false;
                if (lifecycleGeneration !== startGeneration) {
                    throw new Error('El inicio GPS fue invalidado por una operación posterior.');
                }

                if (status && status.active && status.sessionId === sessionId) {
                    await api.setMode({
                        sessionId, mode, paused: paused || replayTransition, lowPower
                    });
                } else {
                    if (!canStartService()) return false;
                    await api.start({ sessionId, mode, lowPower });
                    if (paused || replayTransition) {
                        await api.setMode({ sessionId, mode, paused: true, lowPower });
                    }
                }

                if (replayTransition) {
                    serviceActive = true;
                    servicePaused = true;
                    activeSessionId = sessionId;
                    activeMode = mode;
                    await drain({ all: true, sessionId, recordWhilePaused: true });
                    if (lifecycleGeneration !== startGeneration) {
                        await api.setMode({ sessionId, mode, paused: true, lowPower }).catch(() => {});
                        throw new Error('La transición GPS fue invalidada por una pausa posterior.');
                    }
                    if (!paused) {
                        await api.setMode({ sessionId, mode, paused: false, lowPower });
                        try {
                            const resumed = await api.getStatus();
                            if (!resumed || resumed.sessionId !== sessionId
                                || resumed.active !== true || resumed.paused === true
                                || resumed.lastError) {
                                throw new Error(resumed && resumed.lastError
                                    ? String(resumed.lastError)
                                    : 'Android no confirmó la reanudación del GPS.');
                            }
                            servicePaused = false;
                        } catch (error) {
                            try {
                                await api.setMode({ sessionId, mode, paused: true, lowPower });
                                serviceActive = true;
                                servicePaused = true;
                            } catch (_) {
                                const reconciled = await api.getStatus().catch(() => null);
                                serviceActive = Boolean(
                                    reconciled && reconciled.sessionId === sessionId
                                    && reconciled.active === true
                                );
                                servicePaused = Boolean(
                                    serviceActive && reconciled.paused === true
                                );
                            }
                            throw error;
                        }
                    }
                }

                const confirmed = await api.getStatus();
                if (!confirmed || confirmed.sessionId !== sessionId || confirmed.active !== true
                    || confirmed.lastError
                    || (paused && confirmed.paused !== true)
                    || (!paused && confirmed.paused === true)) {
                    throw new Error(confirmed && confirmed.lastError
                        ? String(confirmed.lastError)
                        : 'Android no confirmó que el servicio GPS esté activo.');
                }
                if (lifecycleGeneration !== startGeneration) {
                    throw new Error('El inicio GPS fue invalidado por una operación posterior.');
                }

                activeSessionId = sessionId;
                activeMode = mode;
                activeLowPower = lowPower;
                serviceActive = true;
                servicePaused = paused;
                interruptionRequiresManualResume = false;
                manualResumeRequested = false;
                pauseTransition = false;
                lifecycleGeneration++;
                if (durableSessionId !== sessionId) {
                    durableSessionId = sessionId;
                    durableSequence = session.lastSequence;
                } else {
                    durableSequence = Math.max(durableSequence, session.lastSequence);
                }
                if (appliedSessionId !== sessionId) {
                    appliedSessionId = sessionId;
                    appliedSequence = durableSequence;
                } else {
                    appliedSequence = Math.max(appliedSequence, durableSequence);
                }

                lastError = null;
                recoveryAttempt = 0;
                if (!drainAlreadyRunning) await drain({ all: true, sessionId });
                if (paused) clearPoll();
                else schedulePoll();
                return true;
            } finally {
                if (replayTransition) endPauseTransition();
            }
        })();

        startPromise = operation;
        try {
            return await operation;
        } finally {
            if (startPromise === operation) startPromise = null;
        }
    }

    async function pause(options = {}) {
        const api = plugin();
        if (!api) return false;
        lifecycleGeneration++;
        const pauseGeneration = lifecycleGeneration;
        const session = currentSession();
        const sessionId = options.sessionId || (session && session.sessionId) || activeSessionId;
        if (!sessionId) return false;

        return withPauseTransition(async () => {
            if (drainPromise) await drainPromise;

            const status = await api.getStatus();
            if (status && status.active && status.sessionId !== sessionId) {
                throw new Error('No se puede pausar otra sesión GPS.');
            }
            if (status && status.active) {
                // Stop native inserts first, then persist the final fixes queued before pause.
                await api.setMode({
                    sessionId,
                    mode: options.mode || 'recording',
                    paused: true,
                    lowPower: false
                });
                servicePaused = true;
                await drain({
                    all: true,
                    sessionId,
                    recordWhilePaused: options.recordWhilePaused !== false
                });
            } else {
                await drain({
                    all: true,
                    sessionId,
                    recordWhilePaused: options.recordWhilePaused !== false
                });
            }

            if (lifecycleGeneration !== pauseGeneration) {
                const confirmed = await api.getStatus();
                if (confirmed && confirmed.sessionId === sessionId && confirmed.active === true) {
                    activeSessionId = sessionId;
                    activeMode = options.mode || 'recording';
                    activeLowPower = false;
                    serviceActive = true;
                    servicePaused = confirmed.paused === true;
                    if (!servicePaused) schedulePoll();
                    return serviceActive;
                }
            }
            activeSessionId = sessionId;
            activeMode = options.mode || 'recording';
            activeLowPower = false;
            serviceActive = Boolean(status && status.active);
            servicePaused = true;
            clearPoll();
            return serviceActive;
        });
    }

    async function stop(options = {}) {
        const api = plugin();
        if (!api) return false;
        lifecycleGeneration++;
        const session = currentSession();
        const sessionId = options.sessionId || (session && session.sessionId) || activeSessionId;
        if (!sessionId) return false;

        return withPauseTransition(async () => {
            if (options.drain !== false) await drain({ all: true, sessionId });
            const status = await api.getStatus();
            if (status && status.active && status.sessionId !== sessionId) {
                throw new Error('No se puede detener otra sesión GPS.');
            }
            await api.stop({ sessionId });
            if (activeSessionId === sessionId) {
                activeSessionId = null;
                activeMode = 'recording';
                activeLowPower = false;
            }
            serviceActive = false;
            servicePaused = true;
            interruptionRequiresManualResume = false;
            manualResumeRequested = false;
            return true;
        });
    }

    async function discardSession(sessionId) {
        if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
        const api = plugin();
        if (!api) return false;
        lifecycleGeneration++;
        return withPauseTransition(async () => {
            if (drainPromise && drainSessionId === sessionId) await drainPromise;

            const status = await api.getStatus();
            if (status && status.active && status.sessionId !== sessionId) {
                throw new Error('No se puede descartar otra sesión GPS.');
            }
            if (status && status.active) {
                await api.setMode({
                    sessionId,
                    mode: status.mode === 'following' ? 'following' : 'recording',
                    paused: true,
                    lowPower: false
                });
                servicePaused = true;
                await api.stop({ sessionId });
                serviceActive = false;
                servicePaused = true;
            }
            await api.discardSession({ sessionId });

            if (durableSessionId === sessionId) {
                durableSessionId = null;
                durableSequence = 0;
            }
            if (appliedSessionId === sessionId) {
                appliedSessionId = null;
                appliedSequence = 0;
            }
            if (activeSessionId === sessionId) activeSessionId = null;
            serviceActive = false;
            servicePaused = true;
            activeMode = 'recording';
            activeLowPower = false;
            interruptionRequiresManualResume = false;
            manualResumeRequested = false;
            return true;
        });
    }

    async function pauseExisting() {
        const api = plugin();
        if (!api) return null;
        lifecycleGeneration++;
        const status = await api.getStatus();
        if (!status || status.active !== true || typeof status.sessionId !== 'string') return status || null;
        return withPauseTransition(async () => {
            await api.setMode({
                sessionId: status.sessionId,
                mode: status.mode === 'following' ? 'following' : 'recording',
                paused: true,
                lowPower: false
            });
            activeSessionId = status.sessionId;
            activeMode = status.mode === 'following' ? 'following' : 'recording';
            activeLowPower = false;
            serviceActive = true;
            servicePaused = true;
            return status;
        });
    }

    async function pauseSession(sessionId) {
        if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
        const api = plugin();
        if (!api) return false;
        lifecycleGeneration++;
        const status = await api.getStatus();
        if (!status || status.active !== true || status.sessionId !== sessionId) return false;
        return withPauseTransition(async () => {
            await api.setMode({
                sessionId,
                mode: status.mode === 'following' ? 'following' : 'recording',
                paused: true,
                lowPower: false
            });
            activeSessionId = sessionId;
            activeMode = status.mode === 'following' ? 'following' : 'recording';
            activeLowPower = false;
            serviceActive = true;
            servicePaused = true;
            return true;
        });
    }

    async function flush(options = {}) {
        return drain({
            all: true,
            sessionId: options.sessionId,
            recordWhilePaused: options.recordWhilePaused === true,
            onFirstPosition: options.onFirstPosition
        });
    }

    async function getStatus() {
        const api = plugin();
        return api ? api.getStatus() : null;
    }

    function beginPauseTransition() {
        pauseTransition = true;
        clearPoll();
    }

    function allowManualResume() {
        manualResumeRequested = true;
    }

    function requireManualResume() {
        if (!isRecordingSession()) return;
        interruptionRequiresManualResume = true;
        manualResumeRequested = false;
        servicePaused = true;
        clearPoll();
    }

    function handleInterruption(reason, status) {
        serviceActive = Boolean(status && status.active === true);
        servicePaused = true;
        clearPoll();
        notifyInterruption(reason, status);
    }

    return {
        isAvailable,
        isActive: () => serviceActive,
        isPaused: () => servicePaused,
        isPauseTransition: () => pauseTransition,
        beginPauseTransition,
        endPauseTransition,
        getSessionId: () => activeSessionId,
        getLastError: () => lastError,
        isInterrupted: () => interruptionRequiresManualResume,
        allowManualResume,
        requireManualResume,
        handleInterruption,
        start,
        pause,
        stop,
        discardSession,
        pauseExisting,
        pauseSession,
        flush,
        getStatus
    };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createNativeGpsBridge };
}
