'use strict';

const GLOBAL_ERROR_TOAST_COOLDOWN_MS = 30000;
let globalErrorLastToastAt = -GLOBAL_ERROR_TOAST_COOLDOWN_MS;

function reportUncaughtError(kind, detail) {
    try {
        console.error(`[senda] ${kind}`, detail);
    } catch (loggingError) {
        // Keep the global handler from creating another uncaught exception.
    }

    if (typeof toast !== 'function') return;
    const now = Date.now();
    if (now - globalErrorLastToastAt < GLOBAL_ERROR_TOAST_COOLDOWN_MS) return;
    globalErrorLastToastAt = now;
    try {
        toast('Ha ocurrido un error inesperado. Algunas funciones podrían no estar disponibles.', 6000);
    } catch (notificationError) {
        try { console.error('[senda] No se pudo mostrar el aviso de error.', notificationError); }
        catch (loggingError) {}
    }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('error', event => {
        if (event.target && event.target !== window) return;
        const detail = event.error || {
            message: event.message || 'Error sin detalles',
            filename: event.filename || '',
            lineno: event.lineno || 0,
            colno: event.colno || 0
        };
        reportUncaughtError('Error no capturado', detail);
    });

    window.addEventListener('unhandledrejection', event => {
        reportUncaughtError('Promesa rechazada sin manejar', event.reason);
    });
}
