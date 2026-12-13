'use strict';

function createGpsBackgroundService(dependencies) {
    const {
        getPlugin,
        getNotificationsPlugin,
        isAppExiting,
        isRecording,
        isPaused,
        isAutoPaused = () => false,
        isIndoor,
        isFollowingRoute = () => false,
        maxAccuracy = 30,
        isVisible,
        isHidden,
        ensureNotificationPermission,
        confirmLocationSettings,
        clearForegroundGps,
        startForegroundGps,
        onPosition,
        toast,
        warn,
        setTimeout: scheduleTimeout = setTimeout,
        clearTimeout: cancelTimeout = clearTimeout,
        scheduleWatchdogTimeout,
        cancelWatchdogTimeout,
        now = Date.now
    } = dependencies;

    const recoveryDelaysMs = [2000, 5000, 15000];
    const watcherSilenceTimeoutMs = 45000;
    const setWatchdogTimeout = scheduleWatchdogTimeout || scheduleTimeout;
    const clearWatchdogTimeout = cancelWatchdogTimeout || cancelTimeout;
    let watcherId = null;
    let token = 0;
    let deniedShown = false;
    let starting = false;
    let startPromise = null;
    let active = false;
    let watcherRecordingMode = null;
    let modeTransitionPromise = null;
    let failureNotificationToken = null;
    let recoveryTimer = null;
    let recoveryAttempts = 0;
    let watchdogTimer = null;
    let watcherLastPositionAt = null;
    const startPromises = new Set();
    const watcherRemovals = new Set();
    const watcherCleanupIds = new Set();

    function currentRecordingMode() {
        return Boolean(isRecording() && !isIndoor() && (!isPaused() || isAutoPaused()));
    }

    function trackingNeedsGps() {
        return Boolean(isFollowingRoute()
            || (isRecording() && !isIndoor() && (!isPaused() || isAutoPaused())));
    }

    function removeWatcher(plugin, id) {
        const removal = Promise.resolve().then(() => plugin.removeWatcher({ id }));
        watcherRemovals.add(removal);
        removal.then(
            () => {
                watcherRemovals.delete(removal);
                watcherCleanupIds.delete(id);
            },
            () => {
                watcherRemovals.delete(removal);
                watcherCleanupIds.add(id);
            }
        );
        return removal;
    }

    async function showLocationPermissionPrompt(plugin) {
        if (deniedShown) return;
        deniedShown = true;
        try {
            const recording = isRecording();
            const shouldOpenSettings = await confirmLocationSettings(recording
                ? 'Para grabar con la pantalla bloqueada la app necesita el permiso de ubicación. ¿Abrir los ajustes?'
                : 'Para seguir una ruta con la pantalla bloqueada la app necesita el permiso de ubicación. ¿Abrir los ajustes?');
            if (shouldOpenSettings) await plugin.openSettings();
        } catch (error) {
            warn('No se pudieron abrir los ajustes del permiso de ubicación:', error);
        } finally {
            deniedShown = false;
        }
    }

    function cancelRecoveryTimer() {
        if (recoveryTimer !== null) cancelTimeout(recoveryTimer);
        recoveryTimer = null;
    }

    function clearRecovery() {
        cancelRecoveryTimer();
        recoveryAttempts = 0;
    }

    function cancelWatchdog() {
        if (watchdogTimer !== null) clearWatchdogTimeout(watchdogTimer);
        watchdogTimer = null;
    }

    function scheduleWatchdog(myToken, plugin) {
        cancelWatchdog();
        if (!active || !trackingNeedsGps() || watcherLastPositionAt === null) return;
        const remainingMs = watcherSilenceTimeoutMs - (now() - watcherLastPositionAt);
        watchdogTimer = setWatchdogTimeout(() => {
            watchdogTimer = null;
            if (myToken !== token || !active || !trackingNeedsGps()) return;
            if (now() - watcherLastPositionAt < watcherSilenceTimeoutMs) {
                scheduleWatchdog(myToken, plugin);
                return;
            }
            handleWatcherSilence(myToken, plugin);
        }, Math.max(0, remainingMs));
    }

    function handleWatcherSilence(myToken, plugin) {
        if (myToken !== token || !active || !trackingNeedsGps()) return;
        warn('El watcher GPS en segundo plano no entrega coordenadas válidas; intentando recuperarlo.');
        const failedWatcherId = watcherId;
        token++;
        starting = false;
        active = false;
        watcherId = null;
        watcherRecordingMode = null;
        watcherLastPositionAt = null;
        cancelWatchdog();
        if (failedWatcherId !== null) {
            removeWatcher(plugin, failedWatcherId).catch(error => {
                warn('No se pudo detener el watcher GPS sin respuesta:', error);
            });
        }
        if (isVisible()) {
            startForegroundGps();
            toast('El GPS en segundo plano dejó de enviar posiciones; intentando recuperarlo.', 5000);
        }
        scheduleRecovery();
    }

    function notifyInterrupted() {
        if (!isHidden() || !trackingNeedsGps()) return;
        const notificationToken = token;
        if (failureNotificationToken === notificationToken) return;
        failureNotificationToken = notificationToken;
        const notifications = getNotificationsPlugin();
        if (!notifications) {
            failureNotificationToken = null;
            return;
        }
        Promise.resolve()
            .then(() => notifications.checkPermissions())
            .then(permission => {
                if (notificationToken !== token || !trackingNeedsGps() || !isHidden()) {
                    if (failureNotificationToken === notificationToken) failureNotificationToken = null;
                    return null;
                }
                if (!permission || permission.display !== 'granted') {
                    if (failureNotificationToken === notificationToken) failureNotificationToken = null;
                    return null;
                }
                return notifications.schedule({
                    notifications: [{
                        id: 2147483000,
                        title: 'senda-mtb · GPS interrumpido',
                        body: 'El GPS en segundo plano ha fallado. Abre la app y comprueba el seguimiento de la ruta.',
                        schedule: { at: new Date(Date.now() + 1000) }
                    }]
                });
            })
            .catch(error => {
                if (failureNotificationToken === notificationToken) failureNotificationToken = null;
                warn('No se pudo avisar de la interrupción del GPS:', error);
            });
    }

    function scheduleRecovery() {
        if (isAppExiting() || !trackingNeedsGps() || !getPlugin()
            || active || starting || recoveryTimer !== null) return;
        if (recoveryAttempts >= recoveryDelaysMs.length) {
            if (isHidden()) notifyInterrupted();
            else {
                startForegroundGps();
                toast('No se pudo recuperar el GPS en segundo plano. Mantén la app abierta para continuar con el seguimiento.', 7000);
            }
            return;
        }

        const delay = recoveryDelaysMs[recoveryAttempts++];
        recoveryTimer = scheduleTimeout(async () => {
            recoveryTimer = null;
            if (isAppExiting() || !trackingNeedsGps()) {
                clearRecovery();
                return;
            }
            if (active) return;
            try {
                if (await start({ retrying: true })) return;
            } catch (error) {
                warn('No se pudo recuperar el GPS en segundo plano:', error);
            }
            scheduleRecovery();
        }, delay);
    }

    function handleWatcherError(myToken, plugin, error) {
        if (myToken !== token) return;
        warn('GPS en segundo plano:', error);
        const failedWatcherId = watcherId;
        token++;
        starting = false;
        active = false;
        watcherId = null;
        watcherLastPositionAt = null;
        cancelWatchdog();
        if (failedWatcherId != null) {
            removeWatcher(plugin, failedWatcherId).catch(removeError => {
                warn('No se pudo detener el watcher GPS en segundo plano:', removeError);
            });
        }
        const needsTrackingRecovery = trackingNeedsGps();
        if (error && error.code === 'NOT_AUTHORIZED') {
            if (isVisible()) showLocationPermissionPrompt(plugin);
            else if (isHidden()) notifyInterrupted();
        } else if (needsTrackingRecovery) {
            if (isHidden()) notifyInterrupted();
            else if (isVisible()) {
                startForegroundGps();
                toast('Se interrumpió el GPS en segundo plano; intentando recuperarlo.', 5000);
            }
            scheduleRecovery();
        } else if (failedWatcherId != null) {
            toast('No se pudo mantener el GPS en segundo plano. Mantén la app abierta para seguir la ruta.', 7000);
        }
    }

    async function start({ retrying = false } = {}) {
        if (isAppExiting() || !trackingNeedsGps()) return false;
        const plugin = getPlugin();
        if (!plugin) return false;
        const recordingMode = currentRecordingMode();
        if (modeTransitionPromise) {
            const transitioned = await modeTransitionPromise;
            return transitioned && watcherRecordingMode !== currentRecordingMode()
                ? start({ retrying })
                : transitioned;
        }
        if (active && watcherRecordingMode === recordingMode) return true;
        if (active) {
            const transition = (async () => {
                await stop({ resumeForegroundGps: false });
                modeTransitionPromise = null;
                return start({ retrying });
            })();
            modeTransitionPromise = transition;
            try { return await transition; }
            finally {
                if (modeTransitionPromise === transition) modeTransitionPromise = null;
            }
        }
        if (starting) {
            const pendingStart = startPromise || Promise.resolve(true);
            return pendingStart.then(started =>
                started && watcherRecordingMode !== currentRecordingMode()
                    ? start({ retrying })
                    : started
            );
        }
        if (watcherId !== null && !watcherCleanupIds.has(watcherId)) {
            active = true;
            watcherRecordingMode = recordingMode;
            starting = false;
            clearForegroundGps();
            return true;
        }
        const myToken = ++token;
        starting = true;
        const startingPromise = (async () => {
            try {
                if (watcherRemovals.size) {
                    const pendingRemovals = Array.from(watcherRemovals);
                    const removalResults = await Promise.all(pendingRemovals.map(removal =>
                        removal.then(() => null, error => error)
                    ));
                    const removalError = removalResults.find(Boolean);
                    if (removalError) throw removalError;
                }
                if (myToken !== token) return false;
                const staleIds = new Set(watcherCleanupIds);
                if (watcherId !== null) {
                    staleIds.add(watcherId);
                    watcherId = null;
                }
                for (const staleId of staleIds) {
                    await removeWatcher(plugin, staleId);
                    if (myToken !== token) return false;
                }
                await ensureNotificationPermission();
                if (myToken !== token) return false;
                const id = await plugin.addWatcher({
                    backgroundTitle: 'senda-mtb',
                    backgroundMessage: recordingMode ? 'Grabando tu ruta…' : 'Siguiendo tu ruta…',
                    requestPermissions: true,
                    stale: false,
                    distanceFilter: recordingMode ? 0 : 6
                }, (location, error) => {
                    if (myToken !== token) return;
                    if (error) {
                        handleWatcherError(myToken, plugin, error);
                        return;
                    }
                    if (!location) return;
                    if (Number.isFinite(location.latitude) && location.latitude >= -90 && location.latitude <= 90
                        && Number.isFinite(location.longitude) && location.longitude >= -180 && location.longitude <= 180) {
                        watcherLastPositionAt = now();
                        scheduleWatchdog(myToken, plugin);
                    }
                    if (Number.isFinite(location.latitude) && location.latitude >= -90 && location.latitude <= 90
                        && Number.isFinite(location.longitude) && location.longitude >= -180 && location.longitude <= 180
                        && Number.isFinite(location.accuracy) && location.accuracy >= 0
                        && location.accuracy <= maxAccuracy) {
                        clearRecovery();
                    }
                    onPosition({
                        coords: {
                            latitude: location.latitude,
                            longitude: location.longitude,
                            accuracy: location.accuracy,
                            altitude: location.altitude,
                            altitudeAccuracy: location.altitudeAccuracy,
                            speed: location.speed,
                            heading: location.heading ?? location.bearing
                        },
                        timestamp: Number.isFinite(location.time) ? location.time : Date.now()
                    });
                });
                if (myToken !== token) {
                    await removeWatcher(plugin, id);
                    return false;
                }
                if (typeof id !== 'string' || !id) throw new Error('El plugin no devolvió el ID del watcher.');
                watcherId = id;
                active = true;
                watcherRecordingMode = recordingMode;
                watcherLastPositionAt = now();
                starting = false;
                failureNotificationToken = null;
                cancelRecoveryTimer();
                scheduleWatchdog(myToken, plugin);
                clearForegroundGps();
                return true;
            } catch (error) {
                warn('No se pudo iniciar el GPS en segundo plano:', error);
                if (myToken === token) {
                    token++;
                    starting = false;
                    active = false;
                    if (error && error.code === 'NOT_AUTHORIZED') {
                        if (isVisible()) showLocationPermissionPrompt(plugin);
                        else if (isHidden()) notifyInterrupted();
                    } else if (!retrying) {
                        scheduleRecovery();
                    }
                    return false;
                }
                throw error;
            }
        })();
        startPromise = startingPromise;
        startPromises.add(startingPromise);
        const clearStarting = () => {
            startPromises.delete(startingPromise);
            if (startPromise === startingPromise) startPromise = null;
        };
        startingPromise.then(clearStarting, clearStarting);
        try {
            const started = await startingPromise;
            return started && watcherRecordingMode !== currentRecordingMode()
                ? start({ retrying })
                : started;
        }
        finally { clearStarting(); }
    }

    async function stop({ resumeForegroundGps = true, throwOnError = false } = {}) {
        clearRecovery();
        cancelWatchdog();
        watcherLastPositionAt = null;
        const plugin = getPlugin();
        const pendingStarts = Array.from(startPromises);
        if (watcherId !== null) watcherCleanupIds.add(watcherId);
        watcherId = null;
        token++;
        active = false;
        watcherRecordingMode = null;
        starting = false;
        const errors = [];
        for (const pendingStart of pendingStarts) {
            try { await pendingStart; }
            catch (error) { errors.push(error); }
        }
        while (watcherRemovals.size) {
            const removals = Array.from(watcherRemovals);
            const results = await Promise.all(removals.map(removal =>
                removal.then(() => null, error => error)
            ));
            results.forEach(error => { if (error) errors.push(error); });
        }
        for (const id of Array.from(watcherCleanupIds)) {
            if (!plugin) {
                errors.push(new Error('El GPS en segundo plano no está disponible para detenerse.'));
                continue;
            }
            try { await removeWatcher(plugin, id); }
            catch (error) { errors.push(error); }
        }
        while (watcherRemovals.size) {
            const removals = Array.from(watcherRemovals);
            const results = await Promise.all(removals.map(removal =>
                removal.then(() => null, error => error)
            ));
            results.forEach(error => { if (error) errors.push(error); });
        }
        if (watcherCleanupIds.size) watcherId = Array.from(watcherCleanupIds)[0];
        if (resumeForegroundGps && isVisible()) startForegroundGps();
        errors.forEach(error => warn('No se pudo detener el watcher GPS en segundo plano:', error));
        if (throwOnError && errors.length) throw errors[0];
    }

    return {
        start,
        stop,
        isActive: () => active,
        ensureNotificationPermission,
        scheduleRecovery,
        clearRecovery,
        notifyInterrupted
    };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createGpsBackgroundService };
}
