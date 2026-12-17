import { Capacitor, registerPlugin } from '@capacitor/core';

const NativeGps = registerPlugin('SendaLocation');
const panel = document.getElementById('native-gps-diagnostic');

if (panel && Capacitor.getPlatform() === 'android') {
    const statusElement = document.getElementById('native-gps-status');
    const detailsElement = document.getElementById('native-gps-details');
    const messageElement = document.getElementById('native-gps-message');
    const eventsElement = document.getElementById('native-gps-events');
    const startButton = document.getElementById('native-gps-start');
    const refreshButton = document.getElementById('native-gps-refresh');
    const pauseButton = document.getElementById('native-gps-pause');
    const readButton = document.getElementById('native-gps-read');
    const stopButton = document.getElementById('native-gps-stop');
    const acknowledgeButton = document.getElementById('native-gps-acknowledge');

    let state = null;
    let sessionId = null;
    let readEvents = [];
    let busy = false;

    const showMessage = message => {
        messageElement.textContent = message || '';
    };

    const formatDate = timestamp => {
        const value = Number(timestamp);
        return Number.isFinite(value) && value > 0
            ? new Date(value).toLocaleString('es-ES')
            : 'Todavía no se ha recibido ninguna posición';
    };

    const formatNumber = (value, digits = 1) => {
        const number = Number(value);
        return Number.isFinite(number) ? number.toFixed(digits) : '—';
    };

    function createDiagnosticSessionId() {
        const cryptoApi = globalThis.crypto;
        if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
            throw new Error('El navegador no dispone de un generador criptográfico para crear la sesión GPS de diagnóstico.');
        }
        const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
        const token = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
        return `gps-debug-${Date.now()}-${token}`;
    }

    function updateControls() {
        const active = Boolean(state?.active);
        startButton.hidden = active;
        startButton.disabled = busy || active;
        refreshButton.disabled = busy;
        pauseButton.hidden = !active;
        pauseButton.disabled = busy;
        pauseButton.textContent = state?.paused
            ? 'Reanudar GPS nativo'
            : 'Pausar GPS nativo';
        stopButton.hidden = !active;
        stopButton.disabled = busy;
        readButton.disabled = busy || !sessionId;
        acknowledgeButton.disabled = busy || readEvents.length === 0;
        acknowledgeButton.textContent = readEvents.length
            ? `Confirmar y vaciar ${readEvents.length} posiciones leídas`
            : 'Confirmar y vaciar posiciones leídas';
    }

    async function refreshStatus() {
        state = await NativeGps.getStatus();
        if (state.sessionId) sessionId = state.sessionId;
        const active = Boolean(state.active);
        const statusText = !active
            ? 'GPS nativo detenido'
            : state.paused ? 'GPS nativo en pausa' : 'GPS nativo activo';
        statusElement.textContent = statusText;
        detailsElement.textContent = [
            `Sesión: ${sessionId || 'ninguna'}`,
            `Modo: ${state.mode || '—'}`,
            `Posiciones pendientes: ${Number(state.pendingCount) || 0}`,
            `Última secuencia guardada: ${Number(state.lastSequence) || 0}`,
            `Última posición recibida: ${formatDate(state.lastFixAt)}`,
            state.lastError ? `Error: ${state.lastError}` : ''
        ].filter(Boolean).join('\n');
        updateControls();
        return state;
    }

    function renderEvents(events, hasMore) {
        eventsElement.replaceChildren();
        readEvents = events;
        if (!events.length) {
            const empty = document.createElement('li');
            empty.textContent = 'No hay posiciones pendientes en la cola local.';
            eventsElement.append(empty);
        } else {
            for (const event of events) {
                const coords = event.coords || {};
                const item = document.createElement('li');
                const timestamp = formatDate(event.timestamp);
                const altitude = coords.altitude == null
                    ? 'altitud —'
                    : `altitud ${formatNumber(coords.altitude)} m`;
                const accuracy = coords.accuracy == null
                    ? 'precisión —'
                    : `precisión ±${formatNumber(coords.accuracy)} m`;
                item.textContent =
                    `#${event.sequence} · ${timestamp} · ${formatNumber(coords.latitude, 6)}, ${formatNumber(coords.longitude, 6)} · ${accuracy} · ${altitude}`;
                eventsElement.append(item);
            }
        }
        showMessage(hasMore
            ? `Se han leído ${events.length} posiciones. Hay más en la cola; vuelve a leer después de confirmar este bloque.`
            : `Se han leído ${events.length} posiciones. No se ha borrado ninguna.`);
        updateControls();
    }

    async function runAction(action) {
        if (busy) return;
        busy = true;
        updateControls();
        try {
            await action();
        } catch (error) {
            showMessage(error?.message || String(error));
        } finally {
            busy = false;
            updateControls();
        }
    }

    startButton.addEventListener('click', () => runAction(async () => {
        if (state?.active) return;
        if (typeof globalThis.gpsEnsureLocationDisclosure !== 'function'
            || !await globalThis.gpsEnsureLocationDisclosure()) return;
        sessionId = createDiagnosticSessionId();
        const result = await NativeGps.start({ sessionId, mode: 'recording' });
        if (!result?.accepted) throw new Error('Android no ha aceptado el inicio del GPS nativo.');
        showMessage('Inicio solicitado. Comprobando el servicio y la recepción de posiciones…');
        await refreshStatus();
    }));

    refreshButton.addEventListener('click', () => runAction(async () => {
        await refreshStatus();
        showMessage('Estado actualizado desde Android.');
    }));

    pauseButton.addEventListener('click', () => runAction(async () => {
        if (!state?.active || !sessionId) return;
        await NativeGps.setMode({
            sessionId,
            mode: state.mode || 'recording',
            paused: !state.paused
        });
        await refreshStatus();
        showMessage(state.paused ? 'GPS nativo pausado.' : 'GPS nativo reanudado.');
    }));

    readButton.addEventListener('click', () => runAction(async () => {
        if (!sessionId) return;
        const result = await NativeGps.getPendingEvents({
            sessionId,
            afterSequence: 0,
            limit: 100
        });
        renderEvents(result.events || [], Boolean(result.hasMore));
    }));

    acknowledgeButton.addEventListener('click', () => runAction(async () => {
        if (!sessionId || !readEvents.length) return;
        const throughSequence = readEvents[readEvents.length - 1].sequence;
        const result = await NativeGps.acknowledgeEvents({ sessionId, throughSequence });
        readEvents = [];
        eventsElement.replaceChildren();
        await refreshStatus();
        showMessage(`Confirmadas y borradas ${Number(result.acknowledged) || 0} posiciones de la cola local.`);
    }));

    stopButton.addEventListener('click', () => runAction(async () => {
        if (!sessionId || !state?.active) return;
        await NativeGps.stop({ sessionId });
        await refreshStatus();
        showMessage('Servicio GPS nativo detenido.');
    }));

    NativeGps.isDiagnosticsEnabled()
        .then(result => {
            if (result?.enabled !== true) return;
            panel.hidden = false;
            return refreshStatus().catch(error => {
                statusElement.textContent = 'No se pudo consultar el GPS nativo';
                showMessage(error?.message || String(error));
                updateControls();
            });
        })
        .catch(() => {
            // Si el plugin no está disponible o el APK no es de depuración, el panel permanece oculto.
        });
}
