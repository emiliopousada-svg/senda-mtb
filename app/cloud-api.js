const CLOUD_TIMEOUT_MS = 10000;
let cloudApiInFlightRequests = 0;
const cloudApiIdleWaiters = new Set();

function cloudApiWaitForInFlightRequests() {
    if (cloudApiInFlightRequests === 0) return Promise.resolve();
    return new Promise(resolve => cloudApiIdleWaiters.add(resolve));
}

function cloudApiRequestFinished() {
    cloudApiInFlightRequests--;
    if (cloudApiInFlightRequests !== 0) return;
    const waiters = Array.from(cloudApiIdleWaiters);
    cloudApiIdleWaiters.clear();
    waiters.forEach(resolve => resolve());
}

function cloudApiAccountDeletionIsBlocked() {
    if (Cloud.accountDeletionInProgress) return true;
    try {
        return typeof localStorage !== 'undefined'
            && Boolean(localStorage.getItem('senda-mtb-account-delete-cleanup-v1'));
    } catch (error) {
        console.error('No se pudo comprobar el bloqueo compartido de borrado de cuenta:', error);
        return true;
    }
}

function cloudApiHasCurrentDeletionMarker(operationId) {
    if (!operationId) return true;
    try {
        const marker = JSON.parse(localStorage.getItem('senda-mtb-account-delete-cleanup-v1'));
        return Boolean(marker && marker.operationId === operationId && marker.status === 'requesting');
    } catch (error) {
        console.error('No se pudo comprobar el marcador antes del borrado remoto:', error);
        return false;
    }
}

function cloudApiWithCrossTabLock(accountDeletionRequest, operationId, signal, operation) {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
    if (!locks || typeof locks.request !== 'function') {
        if (!accountDeletionRequest) return operation();
        const error = new Error('No se puede coordinar el borrado con las otras pestañas del navegador.');
        error.code = 'CLOUD_CROSS_TAB_LOCK_UNAVAILABLE';
        error.requestNotSent = true;
        throw error;
    }

    let fetchStarted = false;
    return locks.request(
        'senda-mtb-cloud-requests-v1',
        {
            mode: accountDeletionRequest ? 'exclusive' : 'shared',
            signal
        },
        async () => {
            if (cloudApiAccountDeletionIsBlocked() && !accountDeletionRequest) {
                throw new Error('La cuenta se está eliminando; se ha bloqueado la sincronización para proteger los datos locales.');
            }
            if (accountDeletionRequest && !cloudApiHasCurrentDeletionMarker(operationId)) {
                const error = new Error('El borrado fue cancelado o cambió en otra pestaña antes de enviarse al servidor.');
                error.code = 'CLOUD_ACCOUNT_DELETION_CANCELLED';
                error.requestNotSent = true;
                throw error;
            }
            fetchStarted = true;
            return operation();
        }
    ).catch(error => {
        if (accountDeletionRequest && !fetchStarted) error.requestNotSent = true;
        throw error;
    });
}

function isRetryableCloudStatus(status) {
    return status === 408 || status === 429 || status >= 500;
}

async function cloudApi(path, method = 'GET', body = null, options = {}) {
    const timeoutMs = typeof options === 'number' ? options : (options?.timeoutMs || CLOUD_TIMEOUT_MS);
    const server = typeof options === 'object' && options?.server ? options.server : Cloud.server;
    const accountDeletionRequest = path === '/api/mtb/account/delete';
    if (cloudApiAccountDeletionIsBlocked() && !accountDeletionRequest) {
        throw new Error('La cuenta se está eliminando; se ha bloqueado la sincronización para proteger los datos locales.');
    }
    const isUnauthenticatedEndpoint = path === '/api/collections/users/auth-with-password'
        || path === '/api/collections/users/request-otp'
        || path === '/api/collections/users/auth-with-otp'
        || path === '/api/collections/users/request-password-reset'
        || path === '/api/collections/users/confirm-password-reset';
    if (!accountDeletionRequest && path !== '/api/collections/users/auth-refresh'
        && !isUnauthenticatedEndpoint
        && typeof Cloud.ensureFreshSession === 'function') {
        await Cloud.ensureFreshSession();
    }
    const headers = {};
    if (!isUnauthenticatedEndpoint) {
        if (typeof options === 'object' && options?.authorization) {
            headers.Authorization = options.authorization;
        } else {
            const token = await Cloud.getSessionToken();
            if (token) headers.Authorization = token;
        }
    }
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    if (!server) {
        throw new Error('No hay ningún servidor configurado.');
    }
    let url;
    try {
        url = new URL(server + path);
    } catch (e) {
        throw new Error('El servidor debe usar una dirección HTTPS válida.');
    }
    const isLocalHttp = APP_CONFIG.allowLocalHttpServer
        && url.protocol === 'http:'
        && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if ((url.protocol !== 'https:' && !isLocalHttp) || url.username || url.password) {
        throw new Error('El servidor debe usar una dirección HTTPS válida.');
    }
    if (headers.Authorization
        && (!Cloud.server || normalizeServer(server) !== normalizeServer(Cloud.server))) {
        throw new Error('La sesión no corresponde al servidor solicitado.');
    }
    if (cloudApiAccountDeletionIsBlocked() && !accountDeletionRequest) {
        throw new Error('La cuenta se está eliminando; se ha bloqueado la sincronización para proteger los datos locales.');
    }

    const controller = new AbortController();
    if (options?.signal) {
        if (options.signal.aborted) controller.abort(options.signal.reason);
        else options.signal.addEventListener('abort', () => controller.abort(options.signal.reason), { once: true });
    }
    const timer = setTimeout(() => {
        const timeoutErr = new Error('Tiempo de espera agotado al conectar con el servidor');
        timeoutErr.name = 'TimeoutError';
        controller.abort(timeoutErr);
    }, timeoutMs);
    cloudApiInFlightRequests++;

    try {
        const res = await cloudApiWithCrossTabLock(
            accountDeletionRequest,
            typeof options === 'object' ? options?.accountDeletionOperationId : null,
            controller.signal,
            () => fetch(url.href, {
            method,
            headers,
            body: payload,
            signal: controller.signal,
            credentials: 'omit',
            cache: 'no-store',
            redirect: 'error'
            })
        );
        if (typeof dashboardSetServerStatus === 'function') {
            if (res.ok) dashboardSetServerStatus('connected', server);
            else if (res.status >= 500) dashboardSetServerStatus('offline', server);
        }
        if (!res.ok) {
            let msg = '';
            try {
                const j = await res.json();
                msg = j.message || '';
                const f = j.data ? Object.entries(j.data).map(([k, v]) => `${k}: ${v.message}`).join('; ') : '';
                if (f) msg += ` (${f})`;
            } catch (e) {}
            const err = new Error(msg || ('Error ' + res.status));
            err.status = res.status; // sin status = no se pudo conectar
            err.retryable = isRetryableCloudStatus(res.status);
            throw err;
        }
        return res.status === 204 ? null : await res.json();
    } catch (e) {
        if (e.name === 'AbortError' || e.name === 'TimeoutError') {
            if (options?.signal?.aborted) {
                const abortErr = new Error('Operación cancelada');
                abortErr.name = 'AbortError';
                abortErr.retryable = false;
                throw abortErr;
            }
            const timeoutErr = new Error('Tiempo de espera agotado al conectar con el servidor');
            timeoutErr.code = 'CLOUD_TIMEOUT';
            timeoutErr.retryable = true;
            if (e.requestNotSent === true) timeoutErr.requestNotSent = true;
            throw timeoutErr;
        }
        if (e.status === undefined && e.retryable === undefined) {
            e.retryable = true;
            if (!e.code) e.code = 'CLOUD_NETWORK_ERROR';
        }
        throw e;
    } finally {
        clearTimeout(timer);
        cloudApiRequestFinished();
    }
}

function normalizeServer(v) {
    const LOCAL_HTTP_SERVER = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/.*)?$/i;
    v = String(v || '').trim().replace(/\/+$/, '');
    if (!v) return '';
    if (APP_CONFIG.allowLocalHttpServer && LOCAL_HTTP_SERVER.test(v)) {
        const local = new URL(v);
        if (local.username || local.password || local.search || local.hash) {
            throw new Error('La dirección del servidor no es válida.');
        }
        return `${local.origin}${local.pathname}`.replace(/\/+$/, '');
    }
    if (/^http:\/\//i.test(v)) v = v.replace(/^http:/i, 'https:');
    else if (/^[a-z][a-z\d+.-]*:\/\//i.test(v) && !/^https:\/\//i.test(v)) {
        throw new Error('El servidor debe usar HTTPS.');
    } else if (!/^https:\/\//i.test(v)) v = 'https://' + v;

    let url;
    try { url = new URL(v); }
    catch (error) { throw new Error('La dirección del servidor no es válida.'); }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) {
        throw new Error('El servidor debe usar una dirección HTTPS válida.');
    }
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}
