'use strict';

function createGpsBackgroundService(dependencies) {
    const {
        getPlugin,
        getNotificationsPlugin,
        isAppExiting,
        isRecording,
        isPaused,
        isIndoor,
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
        clearTimeout: cancelTimeout = clearTimeout
    } = dependencies;

    const recoveryDelaysMs = [2000, 5000, 15000];
    let watcherId = null;
    let token = 0;
    let deniedShown = false;
    let starting = false;
    let startPromise = null;
    let active = false;
    let failureNotificationToken = null;
    let recoveryTimer = null;
    let recoveryAttempts = 0;
    const startPromises = new Set();
    const watcherRemovals = new Set();
    const watcherCleanupIds = new Set();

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

    function notifyInterrupted() {
        if (!isHidden() || !isRecording() || isPaused()) return;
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
                if (notificationToken !== token || !isRecording() || isPaused() || !isHidden()) {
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
        if (isAppExiting() || !isRecording() || isPaused() || isIndoor() || !getPlugin()
            || active || starting || recoveryTimer !== null) return;
        if (recoveryAttempts >= recoveryDelaysMs.length) {
            if (isHidden()) notifyInterrupted();
            else {
                startForegroundGps();
                toast('No se pudo recuperar el GPS en segundo plano. Mantén la app abierta para continuar grabando.', 7000);
            }
            return;
        }

        const delay = recoveryDelaysMs[recoveryAttempts++];
        recoveryTimer = scheduleTimeout(async () => {
            recoveryTimer = null;
            if (isAppExiting() || !isRecording() || isPaused() || isIndoor()) {
                clearRecovery();
                return;
            }
            if (active) return;
            try {
                if (await start()) return;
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
        if (failedWatcherId != null) {
            removeWatcher(plugin, failedWatcherId).catch(removeError => {
                warn('No se pudo detener el watcher GPS en segundo plano:', removeError);
            });
        }
        const recordingNeedsGps = isRecording() && !isPaused() && !isIndoor();
        if (error && error.code === 'NOT_AUTHORIZED') {
            if (isVisible()) showLocationPermissionPrompt(plugin);
            else if (isHidden()) notifyInterrupted();
        } else if (recordingNeedsGps) {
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

    async function start() {
        if (isAppExiting()) return false;
        const plugin = getPlugin();
        if (!plugin) return false;
        if (active) return true;
        if (starting) return startPromise || true;
        if (watcherId !== null && !watcherCleanupIds.has(watcherId)) {
            active = true;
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
                    backgroundMessage: isRecording() ? 'Grabando tu ruta…' : 'Siguiendo tu ruta…',
                    requestPermissions: true,
                    stale: false,
                    distanceFilter: isRecording() ? 0 : 6
                }, (location, error) => {
                    if (myToken !== token) return;
                    if (error) {
                        handleWatcherError(myToken, plugin, error);
                        return;
                    }
                    if (!location) return;
                    if (Number.isFinite(location.latitude) && location.latitude >= -90 && location.latitude <= 90
                        && Number.isFinite(location.longitude) && location.longitude >= -180 && location.longitude <= 180
                        && Number.isFinite(location.accuracy) && location.accuracy >= 0 && location.accuracy <= 30) {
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
                        timestamp: location.time
                    });
                });
                if (myToken !== token) {
                    await removeWatcher(plugin, id);
                    return false;
                }
                if (typeof id !== 'string' || !id) throw new Error('El plugin no devolvió el ID del watcher.');
                watcherId = id;
                active = true;
                starting = false;
                failureNotificationToken = null;
                cancelRecoveryTimer();
                clearForegroundGps();
                return true;
            } catch (error) {
                warn('No se pudo iniciar el GPS en segundo plano:', error);
                if (myToken === token) {
                    token++;
                    starting = false;
                    active = false;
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
        try { return await startingPromise; }
        finally { clearStarting(); }
    }

    async function stop({ resumeForegroundGps = true, throwOnError = false } = {}) {
        clearRecovery();
        const plugin = getPlugin();
        const pendingStarts = Array.from(startPromises);
        if (watcherId !== null) watcherCleanupIds.add(watcherId);
        watcherId = null;
        token++;
        active = false;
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
        scheduleRecovery,
        clearRecovery,
        notifyInterrupted
    };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createGpsBackgroundService };
}
