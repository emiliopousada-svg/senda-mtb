'use strict';

//  CUENTA Y SINCRONIZACIÓN (servidor PocketBase propio)
// ============================================================
const CLOUD_SYNC_RETRY_INITIAL_MS = 5000;
const CLOUD_SYNC_RETRY_MAX_MS = 60000;
let cloudSyncRetryTimer = null;
let cloudSyncRetryDelayMs = CLOUD_SYNC_RETRY_INITIAL_MS;
let cloudSyncRetryGeneration = 0;

function clearCloudSyncRetryTimer() {
    if (cloudSyncRetryTimer !== null) clearTimeout(cloudSyncRetryTimer);
    cloudSyncRetryTimer = null;
}

function cancelCloudSyncRetry() {
    clearCloudSyncRetryTimer();
    resetCloudSyncRetryDelay();
    cloudSyncRetryGeneration++;
}

function resetCloudSyncRetryDelay() {
    cloudSyncRetryDelayMs = CLOUD_SYNC_RETRY_INITIAL_MS;
}

function getCloudSyncRetryGeneration() {
    return cloudSyncRetryGeneration;
}

function scheduleCloudSyncRetry(uid, server, generation) {
    if (cloudSyncRetryTimer !== null) return;
    const delay = cloudSyncRetryDelayMs;
    cloudSyncRetryDelayMs = Math.min(CLOUD_SYNC_RETRY_MAX_MS, cloudSyncRetryDelayMs * 2);
    cloudSyncRetryTimer = setTimeout(() => {
        cloudSyncRetryTimer = null;
        if (generation !== cloudSyncRetryGeneration || !navigator.onLine
            || !Cloud.loggedIn() || Cloud.uid !== uid || Cloud.server !== server) return;
        syncRoutes();
    }, delay);
}

const Cloud = {
    sessionActive: false,
    sessionState: 'unknown',
    secureTokenKey: 'pocketbase-session-token',
    sessionServerKey: 'mtb_pro_session_server',
    secureTokenCache: null,
    secureTokenLoaded: false,
    secureTokenQueue: Promise.resolve(),
    authRefreshInFlight: null,
    authRefreshKey: null,
    authRefreshTimer: null,
    sessionRefreshSkewMs: 5 * 60 * 1000,
    sessionRefreshRetryMs: 60 * 1000,
    authGeneration: 0,
    profileGeneration: 0,
    emailVerified: false,
    serverSwitchInFlight: false,
    logoutInProgress: false,
    _accountDeletionInProgress: false,
    get accountDeletionInProgress() {
        if (this._accountDeletionInProgress) return true;
        try {
            return typeof localStorage !== 'undefined'
                && Boolean(localStorage.getItem('senda-mtb-account-delete-cleanup-v1'));
        } catch (error) {
            console.error('No se pudo comprobar el bloqueo compartido de borrado de cuenta:', error);
            return true;
        }
    },
    set accountDeletionInProgress(value) {
        this._accountDeletionInProgress = Boolean(value);
    },
    usesSecureTokenStorage() {
        if (typeof MTBNativeApp !== 'undefined'
            && typeof MTBNativeApp.isNativePlatform === 'function') {
            return MTBNativeApp.isNativePlatform();
        }
        if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) {
            throw new Error('El almacenamiento seguro de la sesión no está disponible.');
        }
        return false;
    },
    markSecureStorageError(error) {
        if (error && typeof error === 'object') {
            if (!error.code) error.code = 'CLOUD_SECURE_STORAGE_ERROR';
            return error;
        }
        const wrapped = new Error(String(error));
        wrapped.code = 'CLOUD_SECURE_STORAGE_ERROR';
        return wrapped;
    },
    enqueueSecureTokenOperation(operation) {
        const result = this.secureTokenQueue.then(operation, operation);
        this.secureTokenQueue = result.then(() => undefined, () => undefined);
        return result;
    },
    getSessionToken() {
        if (!this.usesSecureTokenStorage()) {
            const token = sessionStorage.getItem('mtb_pro_token');
            if (token) {
                if (!sessionStorage.getItem(this.sessionServerKey)) {
                    sessionStorage.setItem(this.sessionServerKey, this.server);
                }
                localStorage.removeItem('mtb_pro_token');
                return token;
            }
            const legacyToken = localStorage.getItem('mtb_pro_token');
            if (!legacyToken) return null;
            [
                'mtb_pro_token',
                'mtb_pro_uid',
                'mtb_pro_email',
                'mtb_pro_nickname',
                'mtb_pro_group_code',
                'mtb_pro_lastsync',
                'mtb_pro_sync_failures'
            ].forEach(key => {
                const value = localStorage.getItem(key);
                if (value !== null) sessionStorage.setItem(key, value);
                localStorage.removeItem(key);
            });
            sessionStorage.setItem(this.sessionServerKey, this.server);
            return legacyToken;
        }
        if (this.secureTokenLoaded) return Promise.resolve(this.secureTokenCache);
        return this.enqueueSecureTokenOperation(async () => {
            if (this.secureTokenLoaded) return this.secureTokenCache;
            const token = await MTBNativeApp.getSecureItem(this.secureTokenKey);
            if (token) {
                localStorage.removeItem('mtb_pro_token');
                this.secureTokenCache = token;
                this.secureTokenLoaded = true;
                return token;
            }
            const legacyToken = localStorage.getItem('mtb_pro_token');
            if (!legacyToken) {
                this.secureTokenCache = null;
                this.secureTokenLoaded = true;
                return null;
            }
            await MTBNativeApp.setSecureItem(this.secureTokenKey, legacyToken);
            localStorage.removeItem('mtb_pro_token');
            this.secureTokenCache = legacyToken;
            this.secureTokenLoaded = true;
            return legacyToken;
        });
    },
    get server() {
        const sessionServer = !this.usesSecureTokenStorage()
            ? sessionStorage.getItem(this.sessionServerKey)
            : '';
        const stored = sessionServer || localStorage.getItem('mtb_pro_server');
        if (APP_CONFIG.isProduction) {
            if (stored) normalizeServer(stored);
            return normalizeServer(DEFAULT_CLOUD_SERVER);
        }
        return normalizeServer(stored || DEFAULT_CLOUD_SERVER);
    },
    setServer(nextServer) {
        const normalized = normalizeServer(nextServer || DEFAULT_CLOUD_SERVER);
        const current = this.server;
        if (current !== normalized && (this.loggedIn() || this.serverSwitchInFlight)) {
            throw new Error('Cambia el servidor desde sus ajustes para revocar primero la sesión actual.');
        }
        if (current && current !== normalized) {
            const clearing = this.clearSession();
            if (clearing && typeof clearing.then === 'function') {
                return clearing.then(() => {
                    localStorage.setItem('mtb_pro_server', normalized);
                    return normalized;
                });
            }
        }
        localStorage.setItem('mtb_pro_server', normalized);
        return normalized;
    },
    async switchServer(nextServer) {
        const normalized = normalizeServer(nextServer || DEFAULT_CLOUD_SERVER);
        const current = this.server;
        if (current === normalized) return normalized;
        if (this.serverSwitchInFlight
            || (typeof accAuthInFlight !== 'undefined' && accAuthInFlight)
            || (typeof logoutInFlight !== 'undefined' && logoutInFlight)) {
            throw new Error('Espera a que termine la operación de cuenta antes de cambiar de servidor.');
        }

        if (this.sessionState === 'pending') {
            throw new Error('Espera a que termine la restauración de la sesión antes de cambiar de servidor.');
        }
        const uid = this.uid;
        const generation = this.authGeneration;
        this.serverSwitchInFlight = true;
        try {
            if (this.loggedIn() && typeof stopGroup === 'function') {
                await stopGroup();
            }
            if (this.server !== current || this.uid !== uid || this.authGeneration !== generation) {
                throw new Error('La sesión cambió durante el cambio de servidor. Vuelve a intentarlo.');
            }
            await this.clearSession();
            localStorage.setItem('mtb_pro_server', normalized);
            return normalized;
        } catch (error) {
            if (this.loggedIn() && this.server === current && this.uid === uid
                && this.authGeneration === generation && typeof restoreGroup === 'function') {
                await restoreGroup();
            }
            throw error;
        } finally {
            this.serverSwitchInFlight = false;
        }
    },
    get uid()    {
        return this.getSessionValue('mtb_pro_uid');
    },
    get localAccountIdentity() {
        return this.loggedIn() ? JSON.stringify([this.server, this.uid]) : '';
    },
    get email()  { return this.getSessionValue('mtb_pro_email'); },
    get nickname() { return this.getSessionValue('mtb_pro_nickname'); },
    get groupCode() { return this.getSessionValue('mtb_pro_group_code'); },
    set groupCode(value) { this.setSessionValue('mtb_pro_group_code', value || ''); },
    getSessionValue(key) {
        const storage = this.usesSecureTokenStorage() ? localStorage : sessionStorage;
        return storage.getItem(key) || '';
    },
    setSessionValue(key, value) {
        const storage = this.usesSecureTokenStorage() ? localStorage : sessionStorage;
        storage.setItem(key, String(value));
        if (storage !== localStorage) localStorage.removeItem(key);
    },
    removeSessionValue(key) {
        const storage = this.usesSecureTokenStorage() ? localStorage : sessionStorage;
        storage.removeItem(key);
        if (storage !== localStorage) localStorage.removeItem(key);
    },
    invalidateProfileReads() {
        this.profileGeneration++;
    },
    loggedIn()   { return !!(this.server && this.sessionActive && this.uid); },
    getSessionTokenExpiration(token) {
        if (typeof token !== 'string') return null;
        const parts = token.split('.');
        if (parts.length !== 3) return null;
        try {
            const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
            const binary = atob(padded);
            const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
            const payload = JSON.parse(new TextDecoder().decode(bytes));
            return Number.isFinite(payload.exp) && payload.exp > 0 ? payload.exp * 1000 : null;
        } catch (error) {
            return null;
        }
    },
    scheduleSessionRefresh(token, retryDelayMs) {
        if (this.authRefreshTimer !== null) clearTimeout(this.authRefreshTimer);
        this.authRefreshTimer = null;
        const expiresAt = this.getSessionTokenExpiration(token);
        if (!expiresAt || !this.sessionActive) return;

        const server = this.server;
        const uid = this.uid;
        const generation = this.authGeneration;
        const isCurrentSession = () => this.loggedIn() && this.server === server
            && this.uid === uid && this.authGeneration === generation;
        const retryWithCurrentToken = () => {
            if (!isCurrentSession()) return;
            Promise.resolve(this.getSessionToken()).then(currentToken => {
                if (currentToken && isCurrentSession()) {
                    this.scheduleSessionRefresh(currentToken, this.sessionRefreshRetryMs);
                }
            }).catch(storageError => {
                console.error('No se pudo recuperar el token para reintentar la renovación:', storageError);
            });
        };
        const remainingMs = expiresAt - Date.now();
        const delay = retryDelayMs === undefined
            ? Math.max(1000, remainingMs - this.sessionRefreshSkewMs)
            : Math.max(1000, Math.min(retryDelayMs, remainingMs - 1000));
        this.authRefreshTimer = setTimeout(() => {
            this.authRefreshTimer = null;
            if (!isCurrentSession()) return;
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
                retryWithCurrentToken();
                return;
            }
            this.refreshSession().then(record => {
                if (!record) retryWithCurrentToken();
            }).catch(error => {
                if (error.status === 401) {
                    if (typeof renderAccount === 'function') renderAccount();
                    return;
                }
                console.warn('No se pudo renovar la sesión de PocketBase:', error);
                retryWithCurrentToken();
            });
        }, Math.min(delay, 2147483647));
    },
    async ensureFreshSession() {
        if (!this.loggedIn()) return;
        const token = await this.getSessionToken();
        const expiresAt = this.getSessionTokenExpiration(token);
        if (!expiresAt || expiresAt - Date.now() > this.sessionRefreshSkewMs) return;

        await this.refreshSession();
        if (!this.loggedIn()) return;
        const refreshedToken = await this.getSessionToken();
        const refreshedExpiration = this.getSessionTokenExpiration(refreshedToken);
        if (refreshedExpiration && refreshedExpiration - Date.now() <= this.sessionRefreshSkewMs) {
            throw new Error('No se pudo renovar la sesión antes de que caducara.');
        }
    },
    setSession(rec, token, expectedGeneration) {
        const applySession = () => {
            if (expectedGeneration !== undefined && expectedGeneration !== this.authGeneration) return false;
            const isNewSession = !this.sessionActive || this.uid !== rec.id;
            if (!this.sessionActive || this.uid !== rec.id) this.authGeneration++;
            if (this.groupCode !== (rec.groupCode || '')) this.profileGeneration++;
            if (typeof rec.verified === 'boolean') this.emailVerified = rec.verified;
            else if (isNewSession) this.emailVerified = false;
            this.sessionActive = true;
            this.sessionState = 'active';
            if (!this.usesSecureTokenStorage()) {
                sessionStorage.setItem(this.sessionServerKey, this.server);
            }
            this.setSessionValue('mtb_pro_uid', rec.id);
            if (typeof token === 'string' && token) this.scheduleSessionRefresh(token);
            localStorage.setItem('mtb_pro_avatar_last_uid', rec.id);
            if (typeof garageHandleAccountSession === 'function') {
                try { garageHandleAccountSession(rec.id, this.server); }
                catch (error) { console.warn('No se pudo actualizar la caché de la foto de la bici:', error); }
            }
            this.setSessionValue('mtb_pro_email', rec.email || '');
            if (rec.nickname) this.setSessionValue('mtb_pro_nickname', String(rec.nickname).trim().slice(0, ROUTE_NICKNAME_LIMIT));
            else this.removeSessionValue('mtb_pro_nickname');
            this.setSessionValue('mtb_pro_group_code', rec.groupCode || '');
            if (typeof renderAccountAvatar === 'function') renderAccountAvatar();
            if (typeof dashboardUpdateGreeting === 'function') dashboardUpdateGreeting();
            const accessRefresh = typeof refreshRestrictedFeatureAccess === 'function'
                ? refreshRestrictedFeatureAccess() : null;
            if (accessRefresh && typeof accessRefresh.then === 'function') {
                return accessRefresh.then(() => {
                    if (typeof document !== 'undefined') {
                        document.dispatchEvent(new Event('senda:account-session-ready'));
                    }
                    if (typeof communityScheduleAutomaticSegmentEffortScan === 'function') {
                        communityScheduleAutomaticSegmentEffortScan();
                    }
                    return true;
                });
            }
            if (typeof document !== 'undefined') {
                document.dispatchEvent(new Event('senda:account-session-ready'));
            }
            if (typeof communityScheduleAutomaticSegmentEffortScan === 'function') {
                communityScheduleAutomaticSegmentEffortScan();
            }
            return true;
        };
        if (typeof token === 'string' && token) {
            if (this.usesSecureTokenStorage()) {
                return this.enqueueSecureTokenOperation(async () => {
                    if (expectedGeneration !== undefined && expectedGeneration !== this.authGeneration) return false;
                    try {
                        await MTBNativeApp.setSecureItem(this.secureTokenKey, token);
                    } catch (error) {
                        throw this.markSecureStorageError(error);
                    }
                    localStorage.removeItem('mtb_pro_token');
                    this.secureTokenCache = token;
                    this.secureTokenLoaded = true;
                    return applySession();
                });
            }
            sessionStorage.setItem('mtb_pro_token', token);
            localStorage.removeItem('mtb_pro_token');
        }
        return applySession();
    },
    async refreshSession() {
        const refreshKey = `${this.server}\0${this.uid}\0${this.authGeneration}\0${this.profileGeneration}`;
        if (this.authRefreshInFlight && this.authRefreshKey === refreshKey) {
            return this.authRefreshInFlight;
        }
        const request = this.refreshSessionOnce();
        this.authRefreshInFlight = request;
        this.authRefreshKey = refreshKey;
        try {
            return await request;
        } finally {
            if (this.authRefreshInFlight === request) {
                this.authRefreshInFlight = null;
                this.authRefreshKey = null;
            }
        }
    },
    async refreshSessionOnce() {
        const server = this.server;
        const uid = this.uid;
        const generation = this.authGeneration;
        const profileGeneration = this.profileGeneration;
        if (!this.loggedIn()) return null;

        let result;
        try {
            result = await cloudApi('/api/collections/users/auth-refresh', 'POST');
        } catch (error) {
            if (server !== this.server || uid !== this.uid || generation !== this.authGeneration
                || profileGeneration !== this.profileGeneration || !this.loggedIn()) return null;
            if (error.status === 401) await this.clearSession();
            throw error;
        }
        if (!result || !result.record || !result.record.id) {
            throw new Error('El servidor no devolvió una sesión válida.');
        }
        if (server !== this.server || uid !== this.uid || generation !== this.authGeneration
            || profileGeneration !== this.profileGeneration || !this.loggedIn()) return null;
        if (result.record.id !== uid) {
            await this.clearSession();
            return null;
        }
        return await this.setSession(result.record, result.token, generation)
            ? result.record
            : null;
    },
    async restoreSession() {
        if (this.serverSwitchInFlight || this.accountDeletionInProgress) return null;
        const server = this.server;
        const generation = this.authGeneration;
        this.sessionState = 'pending';
        let token;
        try {
            token = this.getSessionToken();
            if (token && typeof token.then === 'function') token = await token;
            if (generation !== this.authGeneration || server !== this.server) return null;
            if (!token) {
                await this.clearSession();
                return null;
            }
            const result = await cloudApi('/api/collections/users/auth-refresh', 'POST', null, {
                authorization: token,
                server
            });
            if (!result || !result.record || !result.record.id) {
                throw new Error('El servidor no devolvió una sesión válida.');
            }
            if (generation !== this.authGeneration || server !== this.server) return null;
            return await this.setSession(result.record, result.token, generation)
                ? result.record
                : null;
        } catch (error) {
            if (generation !== this.authGeneration || server !== this.server) return null;
            if (error.status === 401) {
                await this.clearSession();
                throw error;
            }
            const tokenExpiration = this.getSessionTokenExpiration(
                typeof token === 'string' ? token : null
            );
            const cachedUid = this.uid;
            const isNetworkFailure = error.code === 'CLOUD_TIMEOUT'
                || error.code === 'CLOUD_NETWORK_ERROR'
                || (error.status === undefined && error.retryable === true);
            if (isNetworkFailure && cachedUid && tokenExpiration && tokenExpiration > Date.now()) {
                this.sessionActive = true;
                this.sessionState = 'offline-cached';
                if (typeof refreshRestrictedFeatureAccess === 'function') {
                    await refreshRestrictedFeatureAccess();
                }
                return {
                    id: cachedUid,
                    email: this.email,
                    nickname: this.nickname,
                    groupCode: this.groupCode
                };
            }
            this.sessionState = 'unknown';
            throw error;
        }
    },
    clearSession() {
        const usesSecureStorage = this.usesSecureTokenStorage();
        const hasLegacyWebToken = !usesSecureStorage && Boolean(localStorage.getItem('mtb_pro_token'));
        this.authGeneration++;
        this.sessionActive = false;
        this.sessionState = 'none';
        this.authRefreshInFlight = null;
        this.authRefreshKey = null;
        if (this.authRefreshTimer !== null) clearTimeout(this.authRefreshTimer);
        this.authRefreshTimer = null;
        this.emailVerified = false;
        this.secureTokenCache = null;
        this.secureTokenLoaded = true;
        cancelCloudSyncRetry();
        if (typeof cancelCloudPreferencesSync === 'function') cancelCloudPreferencesSync();
        if (typeof garageCancelSync === 'function') garageCancelSync();
        localStorage.removeItem('mtb_pro_token');
        if (usesSecureStorage || hasLegacyWebToken) {
            [
                'mtb_pro_uid',
                'mtb_pro_email',
                'mtb_pro_nickname',
                'mtb_pro_group_code',
                'mtb_pro_lastsync',
                'mtb_pro_sync_failures'
            ].forEach(k => localStorage.removeItem(k));
        }
        if (!usesSecureStorage) {
            sessionStorage.removeItem('mtb_pro_token');
            [
                'mtb_pro_uid',
                'mtb_pro_email',
                'mtb_pro_nickname',
                'mtb_pro_group_code',
                'mtb_pro_lastsync',
                'mtb_pro_sync_failures'
            ].forEach(key => sessionStorage.removeItem(key));
            sessionStorage.removeItem(this.sessionServerKey);
        }
        if (typeof resetAccountProfileCache === 'function') resetAccountProfileCache();
        if (typeof renderAccountAvatar === 'function') renderAccountAvatar();
        if (typeof dashboardUpdateGreeting === 'function') dashboardUpdateGreeting();
        const accessRefresh = typeof refreshRestrictedFeatureAccess === 'function'
            ? refreshRestrictedFeatureAccess() : null;
        if (typeof maybeRestoreDraft === 'function') {
            void Promise.resolve().then(() => maybeRestoreDraft()).catch(error => {
                console.warn('No se pudo recuperar el borrador después de cerrar sesión:', error);
            });
        }
        if (usesSecureStorage) {
            const tokenRemoval = this.enqueueSecureTokenOperation(async () => {
                try {
                    await MTBNativeApp.removeSecureItem(this.secureTokenKey);
                } catch (error) {
                    throw this.markSecureStorageError(error);
                }
                this.secureTokenCache = null;
                this.secureTokenLoaded = true;
            });
            return Promise.all([tokenRemoval, accessRefresh]);
        }
        return accessRefresh || null;
    }
};

function requireSignedIn(message) {
    if (Cloud.loggedIn()) return true;
    toast(message || 'Inicia sesión o crea una cuenta para usar esta función.', 5000);
    goToPage(4);
    return false;
}

function refreshRestrictedFeatureAccess() {
    const routeRefresh = typeof routesHandleAccountStateChange === 'function'
        ? routesHandleAccountStateChange() : null;
    if (typeof communityHandleAccountStateChange === 'function') communityHandleAccountStateChange();
    if (typeof offlineMapsUpdateAccessState === 'function') offlineMapsUpdateAccessState();
    if (typeof routesUpdateImportAccess === 'function') routesUpdateImportAccess();
    return routeRefresh;
}

let cloudServerWasResetOnLoad = false;
try {
    void Cloud.server;
} catch (error) {
    console.warn('La dirección de servidor guardada no es válida:', error);
    localStorage.setItem('mtb_pro_server', DEFAULT_CLOUD_SERVER);
    try {
        const clearing = Cloud.clearSession();
        if (clearing && typeof clearing.catch === 'function') {
            void clearing.catch(clearError => {
                console.error('No se pudo borrar la sesión segura después de corregir el servidor:', clearError);
            });
        }
    } catch (clearError) {
        console.error('No se pudo borrar la sesión segura después de corregir el servidor:', clearError);
    }
    cloudServerWasResetOnLoad = true;
}

const ROUTE_NICKNAME_LIMIT = 32;

let manualAccountSyncInFlight = false;
let accountDeleteInFlight = false;

function renderProfileManualSyncButton() {
    const button = $('profile-manual-sync');
    if (!button) return;
    const outboxStatus = typeof syncOutboxStatus === 'function' ? syncOutboxStatus() : null;
    const syncingAutomatically = Boolean(outboxStatus && outboxStatus.inFlight && !manualAccountSyncInFlight);
    const syncingNow = manualAccountSyncInFlight || syncingAutomatically;
    const syncingLabel = syncingAutomatically ? 'Sincronizando automáticamente…' : 'Sincronizando…';
    const loggedIn = Cloud.loggedIn();
    const hasNickname = Boolean(Cloud.nickname);
    const online = navigator.onLine;
    const canSync = loggedIn && hasNickname && online;
    button.disabled = syncingNow || !canSync;
    button.classList.toggle('is-syncing', syncingNow);
    button.setAttribute('aria-busy', syncingNow ? 'true' : 'false');
    button.setAttribute('aria-label', syncingNow ? syncingLabel : 'Sincronizar ahora');
    button.title = syncingNow ? syncingLabel
        : !loggedIn ? 'Inicia sesión para sincronizar'
            : !hasNickname ? 'Completa tu apodo para sincronizar'
                : !online ? 'Sin conexión a internet'
                    : 'Sincronizar ahora';
    const label = button.querySelector('.profile-manual-sync-label');
    if (label) label.textContent = syncingNow ? syncingLabel : 'Sincronizar ahora';
}

async function syncAccountManually() {
    if (manualAccountSyncInFlight) return;
    if (!Cloud.loggedIn()) { toast('Inicia sesión para sincronizar.'); return; }
    if (!Cloud.nickname) { toast('Completa el apodo de tu cuenta antes de sincronizar.'); return; }
    if (!navigator.onLine) { toast('Sin conexión: se sincronizará cuando vuelva internet.'); return; }

    manualAccountSyncInFlight = true;
    renderProfileManualSyncButton();
    try {
        if (typeof syncOutboxFlush === 'function' && typeof syncOutboxEnqueue === 'function') {
            if (typeof syncPendingGaragePhoto === 'function') {
                syncOutboxEnqueue({ type: 'garage-photo', key: JSON.stringify([Cloud.server, Cloud.uid]), priority: 15 });
            }
            syncOutboxEnqueue({ type: 'preferences', key: 'manual', priority: 20 });
            syncOutboxEnqueue({ type: 'routes', key: 'manual', priority: 30 });
            if (typeof syncGarageMaintenance === 'function') {
                syncOutboxEnqueue({ type: 'garage-maintenance', key: 'manual', priority: 40 });
            }
            syncOutboxEnqueue({ type: 'group-restore', key: 'manual', priority: 50 });
            syncOutboxEnqueue({ type: 'shared-pois', key: 'manual', priority: 60 });
            await syncOutboxFlush({ manual: true, force: true });
        } else {
            if (typeof syncPendingGaragePhoto === 'function') {
                try { await syncPendingGaragePhoto(); }
                catch (error) {
                    if (typeof garageReportPhotoSyncFailure === 'function') garageReportPhotoSyncFailure(error);
                    else console.warn('No se pudo sincronizar la foto de la bici:', error);
                }
            }
            await syncCloudPreferences();
            await syncRoutes(true);
            if (typeof syncGarageMaintenance === 'function') await syncGarageMaintenance();
            await restoreGroup();
            await syncSharedPois(true);
        }
        if (pendingSharedPoiCount()) {
            toast(`${pendingSharedPoiCount()} punto(s) del mapa siguen pendientes: ${poiSyncPendingMessage()}`, 8000);
        }
    } catch (error) {
        console.warn('No se pudo completar la sincronización manual:', error);
        toast(error.message
            ? `No se pudo completar la sincronización: ${error.message}`
            : 'No se pudo completar la sincronización.', 6000);
    } finally {
        manualAccountSyncInFlight = false;
        renderProfileManualSyncButton();
    }
}

function renderAccount() {
    const on = Cloud.loggedIn();
    const profileAccountDetails = document.getElementById('profile-account-details');
    if (profileAccountDetails && profileAccountDetailsSessionState !== on) {
        profileAccountDetails.open = !on;
        profileAccountDetailsSessionState = on;
    }
    const passwordResetMode = accountPasswordResetMode;
    const pendingOtp = getPendingAccountOtp();
    const showOtp = !on && !passwordResetMode && Boolean(pendingOtp && pendingOtp.server === Cloud.server);
    $('acc-form').style.display = on || passwordResetMode || showOtp ? 'none' : 'block';
    $('acc-otp-panel').hidden = !showOtp;
    $('acc-logged').style.display = on && !passwordResetMode ? 'block' : 'none';
    if (showOtp) $('acc-otp-email').textContent = pendingOtp.email;
    const hasNickname = Boolean(Cloud.nickname);
    $('acc-nickname-setup').hidden = !on || hasNickname;
    $('acc-ready').hidden = !on || !hasNickname;
    const verificationStatus = $('acc-verification-status');
    if (verificationStatus) verificationStatus.hidden = !on || Cloud.emailVerified;
    if (hasNickname) {
        $('acc-account-nickname').value = Cloud.nickname;
        $('acc-nickname-summary').textContent = `Apodo: ${Cloud.nickname}`;
    }
    const last = Cloud.getSessionValue('mtb_pro_lastsync');
    const syncFailures = Number(Cloud.getSessionValue('mtb_pro_sync_failures') || 0);
    const accountStatus = $('acc-status');
    accountStatus.hidden = !on;
    accountStatus.textContent = on
        ? `Conectado como ${Cloud.email}` + (Cloud.groupCode ? ' · grupo asignado' : ' · sin grupo asignado') + (last ? ` · última sincronización: ${new Date(Number(last)).toLocaleString('es-ES')}` : '') + (syncFailures ? ` · sincronización parcial: ${syncFailures} elemento(s) pendiente(s)` : '')
        : '';
    renderProfileManualSyncButton();
    if (typeof profileUpdateAccountStatus === 'function') profileUpdateAccountStatus();
    if (typeof renderCloudPreferencesStatus === 'function') renderCloudPreferencesStatus();
    if (typeof refreshRestrictedFeatureAccess === 'function') refreshRestrictedFeatureAccess();
}

let profileAccountDetailsSessionState = null;

// Evita peticiones duplicadas si se pulsa varias veces mientras se autentica.
let accAuthInFlight = false;
let logoutInFlight = false;
let accountPasswordResetInFlight = false;
let accountPasswordResetToken = '';
let accountPasswordResetMode = false;
let accountPasswordResetGeneration = 0;
async function accAuthOnce(register) {
    if (accAuthInFlight) return;
    if (Cloud.serverSwitchInFlight) {
        toast('Espera a que termine el cambio de servidor.');
        return;
    }
    if (logoutInFlight) {
        toast('Espera a que termine el cierre de sesión.');
        return;
    }
    accAuthInFlight = true;
    const buttons = [$('acc-login'), $('acc-register')];
    buttons.forEach(button => { if (button) button.disabled = true; });
    // Indica a los gestores de contraseñas si es una contraseña nueva.
    $('acc-pass').autocomplete = register ? 'new-password' : 'current-password';
    try { await accAuth(register); }
    finally {
        accAuthInFlight = false;
        buttons.forEach(button => { if (button) button.disabled = false; });
    }
}

function ensureAuthServer(server, generation) {
    if (Cloud.server === server && Cloud.authGeneration === generation) return;
    const error = new Error('El servidor o la sesión cambió durante el inicio de sesión. Vuelve a intentarlo.');
    error.code = 'CLOUD_AUTH_CONTEXT_CHANGED';
    throw error;
}

function ensureAuthContext(server, generation, uid) {
    ensureAuthServer(server, generation);
    if (Cloud.uid === uid && Cloud.loggedIn()) return;
    const error = new Error('La cuenta cambió durante el inicio de sesión. Vuelve a intentarlo.');
    error.code = 'CLOUD_AUTH_CONTEXT_CHANGED';
    throw error;
}

function accountAuthErrorMessage(error, register) {
    if (error.code === 'CLOUD_AUTH_CONTEXT_CHANGED') return error.message;
    if (error.code === 'CLOUD_TIMEOUT') {
        return 'El servidor tardó demasiado en responder. Revisa tu conexión e inténtalo de nuevo.';
    }
    if (error.code === 'CLOUD_NETWORK_ERROR') {
        return 'No se pudo conectar con el servidor. Comprueba la red, el certificado y la fecha del dispositivo.';
    }
    if (error.code === 'CLOUD_SECURE_STORAGE_ERROR') {
        return 'No se pudo acceder al almacenamiento seguro del dispositivo. Comprueba la configuración de seguridad e inténtalo de nuevo.';
    }
    return (register ? 'No se pudo crear la cuenta: ' : 'No se pudo entrar: ') + error.message;
}

async function accAuth(register) {
    const server = Cloud.server;
    const email = $('acc-email')?.value.trim() || '';
    const pass = $('acc-pass')?.value || '';
    if (!email || !pass) { toast('Rellena correo y contraseña'); return; }
    if (register && pass.length < 8) { toast('La contraseña debe tener al menos 8 caracteres'); return; }
    const homeLocation = typeof profileNormalizeLocation === 'function'
        ? profileNormalizeLocation($('profile-location-input')?.value || '')
        : String($('profile-location-input')?.value || '').trim().slice(0, 80);
    localStorage.setItem('mtb_pro_server', server);
    try {
        const clearing = Cloud.clearSession();
        if (clearing && typeof clearing.then === 'function') await clearing;
        const authGeneration = Cloud.authGeneration;
        if (register) {
            await cloudApi('/api/collections/users/records', 'POST', {
                email, password: pass, passwordConfirm: pass
            }, { server });
            ensureAuthServer(server, authGeneration);
            savePendingAccountOtp({ email, otpId: '', server, homeLocation, createdAt: Date.now() });
            $('acc-pass').value = '';
            renderAccount();
            await requestAccountOtp();
            $('acc-otp-code')?.focus();
            return;
        }

        const auth = await cloudApi('/api/collections/users/auth-with-password', 'POST', {
            identity: email, password: pass
        }, { server });
        ensureAuthServer(server, authGeneration);
        if (!auth.token || !auth.record || !auth.record.id) {
            throw new Error('El servidor no devolvió una sesión válida.');
        }
        await completeAccountSession(auth, false, server, authGeneration, homeLocation);
    } catch (e) {
        console.warn('Auth:', e);
        toast(accountAuthErrorMessage(e, register), 6000);
    }
}

async function completeAccountSession(auth, register, server, authGeneration, homeLocation) {
    let syncOutboxUnavailable = false;
    if (!auth.token || !auth.record || !auth.record.id) {
        throw new Error('El servidor no devolvió una sesión válida.');
    }
    if (!await Cloud.setSession(auth.record, auth.token, authGeneration)) {
        throw new Error('La sesión cambió durante el inicio de sesión. Vuelve a intentarlo.');
    }
    accountPasswordResetMode = false;
    const sessionGeneration = Cloud.authGeneration;
    if (homeLocation && typeof profileSetPendingAccountLocation === 'function') {
        profileSetPendingAccountLocation(auth.record.id, homeLocation);
    }
    renderAccountProfile(auth.record);
    if (typeof syncOutboxFlush === 'function' && typeof syncOutboxEnqueue === 'function') {
        syncOutboxEnqueue({
            type: 'account-avatar',
            key: JSON.stringify([Cloud.server, auth.record.id]),
            priority: 10
        });
        if (typeof syncPendingGaragePhoto === 'function') {
            syncOutboxEnqueue({ type: 'garage-photo', key: JSON.stringify([Cloud.server, Cloud.uid]), priority: 15 });
        }
        syncOutboxEnqueue({ type: 'preferences', key: 'auth', priority: 20 });
        if (typeof syncGarageMaintenance === 'function') {
            syncOutboxEnqueue({ type: 'garage-maintenance', key: 'auth', priority: 40 });
        }
        syncOutboxEnqueue({ type: 'group-restore', key: 'auth', priority: 50 });
        $('acc-pass').value = '';
        renderAccount();
        try {
            await syncOutboxFlush({ manual: false, force: true, record: auth.record });
        } catch (error) {
            syncOutboxUnavailable = true;
            console.warn('Sesión iniciada; las operaciones de sincronización quedan pendientes:', error);
        }
        ensureAuthContext(server, sessionGeneration, auth.record.id);
    } else {
        try { await syncPendingAccountAvatar(auth.record); }
        catch (avatarError) { console.warn('No se pudo sincronizar el avatar pendiente:', avatarError); }
        if (typeof syncPendingGaragePhoto === 'function') {
            try { await syncPendingGaragePhoto(); }
            catch (photoError) {
                if (typeof garageReportPhotoSyncFailure === 'function') garageReportPhotoSyncFailure(photoError);
                else console.warn('No se pudo sincronizar la foto de la bici:', photoError);
            }
        }
        await syncCloudPreferences();
        if (typeof syncGarageMaintenance === 'function') {
            try { await syncGarageMaintenance(); }
            catch (garageError) { console.warn('No se pudo sincronizar el garaje:', garageError); }
        }
        ensureAuthContext(server, sessionGeneration, auth.record.id);
        $('acc-pass').value = '';
        renderAccount();
        await restoreGroup();
    }
    ensureAuthContext(server, sessionGeneration, auth.record.id);
    if (Cloud.nickname) syncRoutes(true);
    const poisSynced = await syncSharedPois(true);
    ensureAuthContext(server, sessionGeneration, auth.record.id);
    toast(register
        ? '✅ Cuenta creada y correo verificado'
        : auth.record.verified
            ? '✅ Sesión iniciada'
            : 'Sesión iniciada. Verifica tu correo para participar en la comunidad.');
    if (syncOutboxUnavailable) {
        toast('Sesión iniciada; la sincronización queda pendiente y se reintentará más tarde.', 6000);
    }
    if (!poisSynced && pendingSharedPoiCount()) {
        toast(`${pendingSharedPoiCount()} punto(s) del mapa siguen pendientes: ${poiSyncPendingMessage()}`, 8000);
    }
}

const ACCOUNT_PENDING_OTP_KEY = 'senda_pending_account_otp';

function getPendingAccountOtp() {
    try {
        const pending = JSON.parse(localStorage.getItem(ACCOUNT_PENDING_OTP_KEY) || 'null');
        return pending && typeof pending.email === 'string' && typeof pending.server === 'string'
            ? pending : null;
    } catch (error) {
        return null;
    }
}

function savePendingAccountOtp(pending) {
    localStorage.setItem(ACCOUNT_PENDING_OTP_KEY, JSON.stringify(pending));
}

function clearPendingAccountOtp() {
    localStorage.removeItem(ACCOUNT_PENDING_OTP_KEY);
}

async function requestAccountOtp() {
    const pending = getPendingAccountOtp();
    const status = $('acc-otp-message');
    const button = $('acc-otp-resend');
    if (!pending || pending.server !== Cloud.server || !status || !button) return;
    button.disabled = true;
    status.textContent = 'Solicitando un nuevo código…';
    try {
        const result = await cloudApi('/api/collections/users/request-otp', 'POST', {
            email: pending.email
        }, { server: pending.server });
        pending.otpId = result?.otpId || '';
        pending.createdAt = Date.now();
        savePendingAccountOtp(pending);
        status.textContent = pending.otpId
            ? 'Código enviado. Revisa también la carpeta de spam.'
            : 'No se recibió un identificador de código. Inténtalo de nuevo.';
    } catch (error) {
        console.warn('No se pudo solicitar el código OTP:', error);
        status.textContent = 'La cuenta fue creada, pero no se pudo enviar el código. Usa «Reenviar código» para intentarlo de nuevo.';
    } finally {
        button.disabled = false;
    }
}

async function verifyAccountOtp(event) {
    event?.preventDefault();
    const pending = getPendingAccountOtp();
    const codeInput = $('acc-otp-code');
    const status = $('acc-otp-message');
    const button = $('acc-otp-verify');
    const code = String(codeInput?.value || '').trim();
    if (!pending || pending.server !== Cloud.server) {
        status.textContent = 'No hay una verificación pendiente para este servidor.';
        return;
    }
    if (!pending.otpId) {
        status.textContent = 'Solicita primero un código nuevo.';
        return;
    }
    if (!/^\d{6}$/.test(code)) {
        status.textContent = 'Introduce el código de 6 cifras que recibiste por correo.';
        codeInput?.focus();
        return;
    }
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = 'Comprobando el código…';
    const server = pending.server;
    const generation = Cloud.authGeneration;
    try {
        const auth = await cloudApi('/api/collections/users/auth-with-otp', 'POST', {
            otpId: pending.otpId, password: code
        }, { server });
        ensureAuthServer(server, generation);
        if (!auth?.record?.verified) {
            throw new Error('PocketBase no ha confirmado la verificación del correo.');
        }
        clearPendingAccountOtp();
        codeInput.value = '';
        await completeAccountSession(auth, true, server, generation, pending.homeLocation || '');
    } catch (error) {
        console.warn('No se pudo verificar el código OTP:', error);
        status.textContent = error.status === 400 || error.status === 401
            ? 'El código no es válido o ha caducado. Solicita otro e inténtalo de nuevo.'
            : (error.message || 'No se pudo verificar el correo.');
    } finally {
        button.disabled = false;
    }
}

function cancelAccountOtp() {
    clearPendingAccountOtp();
    $('acc-otp-code').value = '';
    $('acc-otp-message').textContent = '';
    renderAccount();
}

async function resendAccountVerification() {
    const button = $('acc-resend-verification');
    const status = $('acc-verification-message');
    if (!Cloud.loggedIn() || Cloud.emailVerified || !button || !status) return;
    const server = Cloud.server;
    const uid = Cloud.uid;
    const generation = Cloud.authGeneration;
    const isCurrent = () => Cloud.server === server && Cloud.uid === uid
        && Cloud.authGeneration === generation && Cloud.loggedIn();
    button.disabled = true;
    status.textContent = 'Enviando el correo de verificación…';
    try {
        await cloudApi('/api/collections/users/request-verification', 'POST', { email: Cloud.email }, { server });
        if (!isCurrent()) return;
        status.textContent = 'Correo enviado. Revisa también la carpeta de spam.';
    } catch (error) {
        if (!isCurrent()) return;
        console.warn('No se pudo reenviar el correo de verificación:', error);
        status.textContent = 'No se pudo enviar el correo: ' + (error.message || 'error del servidor.');
    } finally {
        button.disabled = false;
    }
}

async function refreshAccountVerification() {
    const status = $('acc-verification-message');
    const button = $('acc-check-verification');
    if (!Cloud.loggedIn() || !status || !button) return;
    const uid = Cloud.uid;
    const generation = Cloud.authGeneration;
    button.disabled = true;
    try {
        const record = await Cloud.refreshSession();
        if (!record || Cloud.uid !== uid || Cloud.authGeneration !== generation) return;
        renderAccount();
        if (Cloud.emailVerified) {
            toast('Correo verificado. Ya puedes participar en la comunidad.');
        } else {
            status.textContent = 'Aún no consta la verificación. Abre el enlace del correo y vuelve a comprobarlo.';
        }
    } catch (error) {
        if (Cloud.uid !== uid || Cloud.authGeneration !== generation) return;
        console.warn('No se pudo comprobar la verificación del correo:', error);
        status.textContent = 'No se pudo comprobar el estado: ' + (error.message || 'error del servidor.');
    } finally {
        button.disabled = false;
    }
}

async function requestAccountPasswordReset() {
    if (accountPasswordResetInFlight) return;
    const emailInput = $('acc-email');
    const status = $('acc-password-reset-request-status');
    const button = $('acc-password-reset-request');
    const email = emailInput?.value.trim() || '';
    if (!email || (emailInput && typeof emailInput.checkValidity === 'function' && !emailInput.checkValidity())) {
        status.textContent = 'Escribe un correo válido para recibir el enlace de recuperación.';
        emailInput?.focus();
        return;
    }
    if (!navigator.onLine) {
        status.textContent = 'Conéctate a internet para solicitar la recuperación.';
        return;
    }

    accountPasswordResetInFlight = true;
    button.disabled = true;
    status.textContent = 'Enviando la solicitud…';
    try {
        await cloudApi('/api/collections/users/request-password-reset', 'POST', { email }, { server: Cloud.server });
        status.textContent = 'Si el correo está asociado a una cuenta, recibirás instrucciones para restablecer la contraseña. Revisa también la carpeta de spam.';
    } catch (error) {
        console.warn('No se pudo solicitar la recuperación de contraseña:', error);
        status.textContent = 'No se pudo enviar la solicitud. Comprueba tu conexión e inténtalo de nuevo más tarde.';
    } finally {
        accountPasswordResetInFlight = false;
        button.disabled = false;
    }
}

async function confirmAccountPasswordReset(event) {
    event.preventDefault();
    const status = $('acc-password-reset-confirm-status');
    const button = $('acc-password-reset-submit');
    const password = $('acc-password-reset-new').value;
    const passwordConfirm = $('acc-password-reset-confirmation').value;
    if (!accountPasswordResetToken) {
        status.textContent = 'El enlace no es válido o ha caducado. Solicita uno nuevo.';
        return;
    }
    if (password.length < 8) {
        status.textContent = 'La contraseña debe tener al menos 8 caracteres.';
        $('acc-password-reset-new').focus();
        return;
    }
    if (password !== passwordConfirm) {
        status.textContent = 'Las contraseñas no coinciden.';
        $('acc-password-reset-confirmation').focus();
        return;
    }
    if (accountPasswordResetInFlight) return;

    const generation = accountPasswordResetGeneration;
    accountPasswordResetInFlight = true;
    button.disabled = true;
    status.textContent = 'Actualizando la contraseña…';
    try {
        await cloudApi('/api/collections/users/confirm-password-reset', 'POST', {
            token: accountPasswordResetToken,
            password,
            passwordConfirm
        }, { server: Cloud.server });
        if (generation !== accountPasswordResetGeneration) return;
        accountPasswordResetToken = '';
        $('acc-password-reset-new').value = '';
        $('acc-password-reset-confirmation').value = '';
        $('acc-password-reset-confirm').hidden = true;
        $('acc-form').hidden = false;
        accountPasswordResetMode = false;
        renderAccount();
        $('acc-password-reset-request-status').textContent = 'Contraseña actualizada. Ya puedes iniciar sesión.';
    } catch (error) {
        if (generation !== accountPasswordResetGeneration) return;
        console.warn('No se pudo confirmar la recuperación de contraseña:', error);
        status.textContent = 'No se pudo restablecer la contraseña. El enlace puede haber caducado; solicita uno nuevo.';
    } finally {
        if (generation === accountPasswordResetGeneration) {
            accountPasswordResetInFlight = false;
            button.disabled = false;
        }
    }
}

function leaveAccountPasswordResetMode() {
    accountPasswordResetGeneration++;
    accountPasswordResetInFlight = false;
    accountPasswordResetToken = '';
    accountPasswordResetMode = false;
    $('acc-password-reset-new').value = '';
    $('acc-password-reset-confirmation').value = '';
    $('acc-password-reset-confirm').hidden = true;
    $('acc-password-reset-submit').disabled = false;
    $('acc-form').hidden = false;
    renderAccount();
    $('acc-email').focus();
}

function extractAccountPasswordResetToken(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return '';
    try {
        const url = new URL(rawUrl);
        const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
        return hashParams.get('password-reset')
            || hashParams.get('token')
            || url.searchParams.get('password-reset')
            || url.searchParams.get('token')
            || '';
    } catch (error) {
        return '';
    }
}

function initializeAccountPasswordReset(rawUrl) {
    const sourceUrl = typeof rawUrl === 'string' && rawUrl
        ? rawUrl
        : window.location.href;
    let url;
    try {
        url = new URL(sourceUrl);
    } catch (error) {
        return;
    }
    const token = extractAccountPasswordResetToken(sourceUrl);
    if (!token) return;

    accountPasswordResetToken = token;
    accountPasswordResetGeneration++;
    accountPasswordResetMode = true;
    if (!rawUrl || rawUrl === window.location.href) {
        history.replaceState(history.state, '', `${url.pathname}${url.search}`);
    }
    $('acc-form').hidden = true;
    $('acc-password-reset-confirm').hidden = false;
    goToPage(4);
    $('acc-password-reset-new').focus();
}

async function saveAccountNickname() {
    const nickname = $('acc-account-nickname').value.trim().slice(0, ROUTE_NICKNAME_LIMIT);
    if (!nickname) { toast('Escribe un apodo para completar tu cuenta.'); $('acc-account-nickname').focus(); return; }
    const button = $('acc-nickname-save');
    button.disabled = true;
    const server = Cloud.server;
    const uid = Cloud.uid;
    const generation = Cloud.authGeneration;
    const isCurrent = () => Cloud.loggedIn() && Cloud.server === server
        && Cloud.uid === uid && Cloud.authGeneration === generation;
    try {
        const updated = await cloudApi(`/api/collections/users/records/${encodeURIComponent(uid)}`, 'PATCH', { nickname });
        if (!isCurrent() || updated.id !== uid) return;
        Cloud.invalidateProfileReads();
        Cloud.setSessionValue('mtb_pro_nickname', String(updated.nickname || nickname).trim().slice(0, ROUTE_NICKNAME_LIMIT));
        renderAccount();
        toast('Apodo guardado en tu cuenta.');
        syncRoutes();
        syncSharedPois();
        if (typeof communityScheduleAutomaticSegmentEffortScan === 'function') {
            communityScheduleAutomaticSegmentEffortScan();
        }
    } catch (error) {
        if (error.status === 401 && isCurrent()) {
            try { await Cloud.clearSession(); }
            catch (clearError) {
                console.error('No se pudo borrar la sesión segura al caducar:', clearError);
                toast('No se pudo borrar la sesión segura. Cierra la app y vuelve a intentarlo.', 6000);
            }
            renderAccount();
            toast('La sesión ha caducado. Vuelve a entrar.', 5000);
            return;
        }
        console.warn('No se pudo guardar el apodo de la cuenta:', error);
        toast('No se pudo guardar el apodo: ' + error.message, 6000);
    } finally { button.disabled = false; }
}

async function logoutCloudAccount() {
    if (logoutInFlight || Cloud.serverSwitchInFlight) return;
    logoutInFlight = true;
    Cloud.logoutInProgress = true;
    const server = Cloud.server;
    const uid = Cloud.uid;
    const generation = Cloud.authGeneration;
    const sameAuthContext = () => Cloud.server === server && Cloud.uid === uid
        && Cloud.authGeneration === generation;
    try {
        try { await stopGroup(); }
        catch (error) {
            // Group sharing shutdown is best-effort; local logout must still work
            // when the device is offline or the group endpoint is unavailable.
            console.warn('No se pudo detener la compartición del grupo antes de cerrar sesión:', error);
        }
        if (!sameAuthContext()) return;
        // Logout is deliberately device-local: do not revoke or refresh the
        // PocketBase token, so other devices remain signed in.
        try { await Cloud.clearSession(); }
        catch (error) {
            console.error('No se pudo borrar la sesión segura al cerrar sesión:', error);
            toast('No se pudo completar el cierre de sesión: ' + error.message, 6000);
            throw error;
        }
        renderFriends();
        renderAccount();
        toast('Sesión cerrada en este dispositivo. Tus datos siguen guardados en la nube.', 6000);
    } finally {
        logoutInFlight = false;
        Cloud.logoutInProgress = false;
    }
}

const ACCOUNT_DELETE_CLEANUP_STORAGE_KEY = 'senda-mtb-account-delete-cleanup-v1';
let accountDeletionCleanupMarker = null;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', event => {
        if (event.key !== ACCOUNT_DELETE_CLEANUP_STORAGE_KEY && event.key !== null) return;
        accountDeletionHandleMarkerStorageChange();
    });
}

function accountDeletionReadMarker() {
    const raw = localStorage.getItem(ACCOUNT_DELETE_CLEANUP_STORAGE_KEY);
    if (!raw) return null;
    const marker = JSON.parse(raw);
    if (!marker || typeof marker.server !== 'string' || typeof marker.uid !== 'string'
        || !['preparing', 'requesting', 'unknown', 'server-deleted'].includes(marker.status)) {
        throw new Error('El estado persistido de limpieza de cuenta no es válido.');
    }
    return marker;
}

function accountDeletionMarkersMatch(left, right) {
    if (!left || !right) return false;
    if (left.operationId || right.operationId) {
        return Boolean(left.operationId && right.operationId
            && left.operationId === right.operationId);
    }
    return left.server === right.server && left.uid === right.uid
        && left.createdAt === right.createdAt;
}

function accountDeletionHandleMarkerStorageChange() {
    try {
        const marker = accountDeletionReadMarker();
        const pending = Boolean(marker);
        Cloud._accountDeletionInProgress = pending;
        if (!logoutInFlight) Cloud.logoutInProgress = pending;
        if (!marker) {
            accountDeletionCleanupMarker = null;
            accountDeletionHidePending();
            renderAccount();
            return;
        }
        accountDeletionCleanupMarker = marker;
        accountDeletionShowPending(
            marker,
            marker.status === 'server-deleted'
                ? 'Otra pestaña actualizó la limpieza local pendiente.'
                : 'Otra pestaña cambió el estado del borrado de cuenta. Comprueba antes de continuar.'
        );
    } catch (error) {
        Cloud._accountDeletionInProgress = true;
        Cloud.logoutInProgress = true;
        accountDeletionShowPending(null, `No se pudo sincronizar el estado de borrado entre pestañas: ${error.message}.`);
        console.error('No se pudo sincronizar el bloqueo de borrado entre pestañas:', error);
    }
}

function accountDeletionRemoveMarker(marker) {
    const current = accountDeletionReadMarker();
    if (!current) return false;
    const sameOperation = marker && (
        marker.operationId && current.operationId
            ? marker.operationId === current.operationId && marker.status === current.status
            : marker.status === current.status
                && marker.server === current.server && marker.uid === current.uid
                && marker.createdAt === current.createdAt
    );
    if (!sameOperation) return false;
    localStorage.removeItem(ACCOUNT_DELETE_CLEANUP_STORAGE_KEY);
    accountDeletionCleanupMarker = null;
    return true;
}

async function accountDeletionWriteMarker(marker, options = {}) {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
    if ((!locks || typeof locks.request !== 'function') && !options.allowWithoutLocks) {
        throw new Error('No se puede coordinar el marcador de borrado entre pestañas.');
    }
    const write = () => {
        const current = accountDeletionReadMarker();
        if ((options.requireCurrentStatus || options.requireCurrentStatuses)
            && (!current
                || (options.requireCurrentStatus && current.status !== options.requireCurrentStatus)
                || (options.requireCurrentStatuses
                    && !options.requireCurrentStatuses.includes(current.status))
                || !accountDeletionMarkersMatch(marker, current))) {
            throw new Error('El borrado fue cancelado antes de enviar la solicitud.');
        }
        if (!options.requireCurrentStatus && !options.requireCurrentStatuses && current
            && !accountDeletionMarkersMatch(marker, current)) {
            throw new Error('El estado persistido de borrado cambió en otra pestaña.');
        }
        localStorage.setItem(ACCOUNT_DELETE_CLEANUP_STORAGE_KEY, JSON.stringify(marker));
        accountDeletionCleanupMarker = marker;
    };
    if (locks && typeof locks.request === 'function') {
        await locks.request('senda-mtb-account-delete-marker-v1', { mode: 'exclusive' }, write);
    } else {
        write();
    }
}

function accountDeletionShowPending(marker, message) {
    accountDeletionCleanupMarker = marker;
    const section = $('acc-delete-cleanup-status');
    const status = $('acc-delete-cleanup-message');
    const retry = $('acc-delete-cleanup-retry');
    const cancel = $('acc-delete-cleanup-cancel');
    if (!section || !status || !retry || !cancel) {
        console.error('No se puede mostrar la opción de reintento de limpieza local.');
        return;
    }
    section.hidden = false;
    status.textContent = message;
    retry.disabled = !marker || marker.status === 'preparing';
    retry.textContent = marker && marker.status === 'server-deleted'
        ? 'Reintentar limpieza local'
        : marker && marker.status === 'preparing'
            ? 'Borrado en preparación'
            : 'Confirmar borrado y limpiar datos locales';
    cancel.hidden = Boolean(marker && marker.status === 'server-deleted');
}

function accountDeletionHidePending() {
    const section = $('acc-delete-cleanup-status');
    if (section) section.hidden = true;
}

async function completeAccountDeletionLocalCleanup(marker) {
    Cloud.accountDeletionInProgress = true;
    Cloud.logoutInProgress = true;
    const failures = [];
    try {
        if (typeof window.clearLocalAccountDeletionData !== 'function') {
            throw new Error('La limpieza local de la cuenta no está disponible en esta versión.');
        }
        await window.clearLocalAccountDeletionData(marker.server, marker.uid);
    } catch (error) {
        failures.push(error);
    }
    const canClearSession = Cloud.server === marker.server
        && (!Cloud.uid || Cloud.uid === marker.uid);
    if (canClearSession) {
        marker.sessionCleanupPending = true;
        try {
            await accountDeletionWriteMarker(marker, { allowWithoutLocks: true });
            const clearing = Cloud.clearSession();
            if (clearing && typeof clearing.then === 'function') await clearing;
            marker.sessionCleanupPending = false;
            await accountDeletionWriteMarker(marker, { allowWithoutLocks: true });
        } catch (error) {
            failures.push(error);
        }
    }
    if (failures.length) {
        const details = failures.map(error => error && error.message ? error.message : String(error));
        marker.status = 'server-deleted';
        marker.errors = details;
        try { await accountDeletionWriteMarker(marker, { allowWithoutLocks: true }); }
        catch (error) {
            console.error('No se pudo actualizar el estado persistido de limpieza de cuenta:', error);
            details.push(`No se pudo guardar el reintento: ${error.message || error}`);
        }
        accountDeletionShowPending(
            marker,
            `El servidor ya eliminó la cuenta, pero la limpieza local no terminó: ${details.join('; ')}. Reintenta para completarla.`
        );
        renderAccount();
        return false;
    }
    try {
        localStorage.removeItem(ACCOUNT_DELETE_CLEANUP_STORAGE_KEY);
    } catch (error) {
        marker.status = 'server-deleted';
        accountDeletionShowPending(
            marker,
            `El servidor ya eliminó la cuenta y la limpieza se ejecutó, pero no se pudo retirar el marcador local: ${error.message || error}. Reintenta para confirmar el cierre.`
        );
        console.error('No se pudo retirar el marcador de limpieza de cuenta:', error);
        renderAccount();
        return false;
    }
    accountDeletionCleanupMarker = null;
    Cloud.accountDeletionInProgress = false;
    Cloud.logoutInProgress = false;
    accountDeletionHidePending();
    renderFriends();
    renderAccount();
    return true;
}

async function initializePendingAccountDeletionCleanup() {
    let marker;
    try {
        marker = accountDeletionReadMarker();
    } catch (error) {
        Cloud.accountDeletionInProgress = true;
        Cloud.logoutInProgress = true;
        accountDeletionShowPending(null, `No se pudo leer el estado de limpieza local: ${error.message}. No se restaurará la sesión para evitar exponer datos anteriores.`);
        console.error('No se pudo leer el marcador persistido de limpieza de cuenta:', error);
        return;
    }
    if (!marker) return;
    Cloud.accountDeletionInProgress = true;
    Cloud.logoutInProgress = true;
    if (marker.status === 'preparing') {
        accountDeletionShowPending(
            marker,
            'El borrado se está preparando en esta u otra pestaña y todavía no se ha enviado al servidor. Si la operación ya no está activa, cancela este bloqueo; la pestaña que inició el proceso comprobará la cancelación antes de enviar la solicitud.'
        );
        return;
    }
    if (marker.status === 'requesting') {
        const unknownMarker = { ...marker, status: 'unknown' };
        try {
            await accountDeletionWriteMarker(unknownMarker, { allowWithoutLocks: true });
            marker = unknownMarker;
        }
        catch (error) {
            console.error('No se pudo guardar el estado incierto del borrado de cuenta:', error);
        }
    }
    if (marker.status === 'server-deleted') {
        await completeAccountDeletionLocalCleanup(marker);
        return;
    }
    accountDeletionShowPending(
        marker,
        'La aplicación no pudo confirmar si el servidor eliminó la cuenta. No se ha reanudado la sincronización. Si comprobaste que la cuenta ya no existe, confirma la limpieza local; si sigue activa, cancela este estado y vuelve a iniciar sesión.'
    );
}

async function cancelUnknownAccountDeletion() {
    const marker = accountDeletionCleanupMarker;
    if (marker && marker.status === 'server-deleted') return;
    if (marker) {
        if (!accountDeletionRemoveMarker(marker)) {
            throw new Error('El estado de borrado cambió en otra pestaña; vuelve a comprobarlo antes de cancelar.');
        }
    } else {
        localStorage.removeItem(ACCOUNT_DELETE_CLEANUP_STORAGE_KEY);
    }
    accountDeletionCleanupMarker = null;
    Cloud.accountDeletionInProgress = false;
    Cloud.logoutInProgress = false;
    accountDeletionHidePending();
    if (!Cloud.loggedIn()) {
        const record = await Cloud.restoreSession();
        if (record) {
            renderAccountProfile(record);
            renderAccount();
            enqueueRestoredSessionSync(record);
        }
    } else {
        renderAccount();
        runAutomaticCloudSync();
    }
}

function toggleAccountDeleteForm(show) {
    const form = $('acc-delete-form');
    const toggle = $('acc-delete-toggle');
    form.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
    $('acc-delete-password').value = '';
    if (show) {
        $('acc-delete-status').textContent = '';
        $('acc-delete-password').focus();
    }
}

async function deleteCloudAccount(event) {
    event.preventDefault();
    if (accountDeleteInFlight || logoutInFlight || Cloud.serverSwitchInFlight
        || Cloud.accountDeletionInProgress) return;
    if (!Cloud.loggedIn()) {
        toast('Inicia sesión para eliminar tu cuenta.');
        return;
    }
    if (!navigator.onLine) {
        toast('Conéctate a internet para eliminar tu cuenta.');
        return;
    }
    if (manualAccountSyncInFlight || accAuthInFlight) {
        toast('Espera a que termine la operación de cuenta actual.');
        return;
    }

    const passwordInput = $('acc-delete-password');
    const status = $('acc-delete-status');
    const password = passwordInput.value;
    if (!password) {
        passwordInput.focus();
        status.textContent = 'Escribe tu contraseña actual.';
        return;
    }
    const confirmed = await modal({
        title: 'Eliminar cuenta',
        message: '¿Eliminar permanentemente la cuenta y los datos vinculados a ella, también los guardados localmente? Se conservarán las rutas exclusivas del dispositivo y las que no tengan propietario identificable. Las rutas públicas que hayas publicado y sus interacciones asociadas también pueden eliminarse.',
        ok: 'Eliminar cuenta',
        cancel: 'Cancelar'
    });
    if (!confirmed) return;
    if (Cloud.accountDeletionInProgress) return;

    accountDeleteInFlight = true;
    logoutInFlight = true;
    Cloud.accountDeletionInProgress = true;
    Cloud.logoutInProgress = true;
    const server = Cloud.server;
    const uid = Cloud.uid;
    const generation = Cloud.authGeneration;
    const isCurrent = () => Cloud.server === server && Cloud.uid === uid
        && Cloud.authGeneration === generation;
    const submit = $('acc-delete-submit');
    submit.disabled = true;
    status.textContent = 'Deteniendo GPS y preparando el borrado…';
    let marker = null;
    let requestSent = false;
    try {
        marker = {
            server,
            uid,
            status: 'preparing',
            operationId: `${Date.now()}-${Math.random()}`,
            createdAt: Date.now()
        };
        await accountDeletionWriteMarker(marker);
        if (typeof window.recordingPrepareForAccountDeletion !== 'function') {
            throw new Error('No está disponible la preparación segura del GPS para borrar la cuenta.');
        }
        await window.recordingPrepareForAccountDeletion(server, uid);
        if (typeof cloudApiWaitForInFlightRequests !== 'function') {
            throw new Error('No está disponible la espera de sincronizaciones pendientes.');
        }
        await cloudApiWaitForInFlightRequests();
        const persistedMarker = accountDeletionReadMarker();
        if (!isCurrent() || !persistedMarker
            || persistedMarker.operationId !== marker.operationId
            || persistedMarker.status !== 'preparing') {
            if (persistedMarker && persistedMarker.operationId === marker.operationId) {
                accountDeletionRemoveMarker(marker);
            }
            let anotherDeletionIsPending = true;
            try { anotherDeletionIsPending = Boolean(accountDeletionReadMarker()); }
            catch (error) {
                console.error('No se pudo comprobar el bloqueo de borrado compartido tras cambiar la sesión:', error);
            }
            Cloud.accountDeletionInProgress = anotherDeletionIsPending;
            Cloud.logoutInProgress = anotherDeletionIsPending;
            status.textContent = 'El borrado no se envió porque la sesión cambió o la operación se canceló en otra pestaña.';
            return;
        }
        const requestingMarker = { ...marker, status: 'requesting' };
        await accountDeletionWriteMarker(requestingMarker, { requireCurrentStatus: 'preparing' });
        marker = requestingMarker;
        status.textContent = 'Eliminando la cuenta…';
        requestSent = true;
        await cloudApi('/api/mtb/account/delete', 'POST', { password }, {
            server,
            accountDeletionOperationId: marker.operationId
        });
        const deletedMarker = { ...marker, status: 'server-deleted' };
        try {
            await accountDeletionWriteMarker(deletedMarker, {
                requireCurrentStatuses: ['requesting', 'unknown']
            });
        }
        catch (error) {
            console.error('El servidor eliminó la cuenta, pero no se pudo actualizar el estado de limpieza local:', error);
        }
        marker = deletedMarker;
        const cleaned = await completeAccountDeletionLocalCleanup(marker);
        passwordInput.value = '';
        toggleAccountDeleteForm(false);
        if (!cleaned) {
            toast('El servidor eliminó la cuenta. La limpieza local sigue pendiente; usa el aviso para reintentarla.', 7000);
        } else {
            toast('Cuenta eliminada. Se borraron los datos vinculados; se conservaron las rutas excluidas, las estadísticas históricas y las preferencias locales no vinculadas.');
        }
    } catch (error) {
        passwordInput.value = '';
        if (!requestSent || error.requestNotSent === true) {
            if (marker) {
                try { accountDeletionRemoveMarker(marker); }
                catch (storageError) { console.error('No se pudo retirar el estado previo al borrado:', storageError); }
            }
            accountDeletionCleanupMarker = null;
            let anotherDeletionIsPending = false;
            try { anotherDeletionIsPending = Boolean(accountDeletionReadMarker()); }
            catch (storageError) {
                anotherDeletionIsPending = true;
                console.error('No se pudo comprobar el bloqueo persistente de borrado:', storageError);
            }
            Cloud.accountDeletionInProgress = anotherDeletionIsPending;
            Cloud.logoutInProgress = anotherDeletionIsPending;
            status.textContent = error.message || 'No se pudo preparar el borrado de la cuenta.';
            toast('No se pudo preparar el borrado: ' + status.textContent, 7000);
        } else if (error.status !== undefined && error.status >= 400 && error.status < 500) {
            try { accountDeletionRemoveMarker(marker); }
            catch (storageError) { console.error('No se pudo retirar el estado del borrado rechazado:', storageError); }
            accountDeletionCleanupMarker = null;
            Cloud.accountDeletionInProgress = false;
            Cloud.logoutInProgress = false;
            status.textContent = error.message || 'El servidor no pudo eliminar la cuenta.';
            toast('No se pudo eliminar la cuenta: ' + status.textContent, 7000);
        } else {
            marker.status = 'unknown';
            try { await accountDeletionWriteMarker(marker); }
            catch (storageError) {
                console.error('No se pudo guardar el resultado incierto del borrado:', storageError);
            }
            accountDeletionShowPending(
                marker,
                'No se pudo confirmar la respuesta del servidor. No se han limpiado los datos locales ni reanudado la sincronización. Comprueba si la cuenta sigue activa antes de elegir una opción.'
            );
            status.textContent = 'No se pudo confirmar el resultado del borrado. La sincronización permanece bloqueada hasta resolverlo.';
            console.error('No se pudo confirmar si el servidor eliminó la cuenta:', error);
        }
    } finally {
        accountDeleteInFlight = false;
        logoutInFlight = false;
        Cloud.logoutInProgress = Cloud.accountDeletionInProgress;
        if (isCurrent()) submit.disabled = false;
    }
}


function initSettings() {
    const sound = $('setting-route-sound');
    const vibration = $('setting-route-vibration');
    const voice = $('setting-route-voice');
    const recordingHaptics = $('setting-recording-haptics');
    const mapRotation = $('setting-map-rotation');
    sound.checked = localStorage.getItem('mtb_pro_route_sound') !== '0';
    vibration.checked = localStorage.getItem('mtb_pro_route_vibration') !== '0';
    voice.checked = localStorage.getItem('mtb_pro_route_voice') !== '0';
    recordingHaptics.checked = localStorage.getItem('mtb_pro_recording_haptics') !== '0';
    mapRotationEnabled = localStorage.getItem('mtb_pro_map_rotation') !== '0';
    mapRotation.checked = mapRotationEnabled;
    updateOrientBtn();
    const refreshMapStyle = () => {
        applyMapStyle();
        updateQuickMapStyleButton();
    };
    window.addEventListener('online', refreshMapStyle);
    window.addEventListener('offline', refreshMapStyle);
    sound.addEventListener('change', () => {
        localStorage.setItem('mtb_pro_route_sound', sound.checked ? '1' : '0');
        queueCloudPreferencesSync();
    });
    vibration.addEventListener('change', () => {
        localStorage.setItem('mtb_pro_route_vibration', vibration.checked ? '1' : '0');
        queueCloudPreferencesSync();
    });
    voice.addEventListener('change', () => {
        localStorage.setItem('mtb_pro_route_voice', voice.checked ? '1' : '0');
        queueCloudPreferencesSync();
    });
    recordingHaptics.addEventListener('change', () => {
        localStorage.setItem('mtb_pro_recording_haptics', recordingHaptics.checked ? '1' : '0');
        queueCloudPreferencesSync();
    });
    mapRotation.addEventListener('change', () => setMapRotationMode(mapRotation.checked));
    initRecordingPanelSettings();
    initSensorConnections();
    $('app-version').textContent = `v${APP_VERSION} (build ${APP_BUILD})` + (APP_CONFIG.isProduction ? '' : ` · ${APP_CONFIG.label}`);
}

async function syncWhenOnline() {
    if (Cloud.accountDeletionInProgress) return;
    let restoredSession = null;
    if ((!Cloud.loggedIn() || Cloud.sessionState === 'offline-cached')
        && !accAuthInFlight && !Cloud.serverSwitchInFlight) {
        try {
            restoredSession = await Cloud.restoreSession();
            if (restoredSession) {
                renderAccountProfile(restoredSession);
                renderAccount();
            }
        }
        catch (error) {
            if (error.status !== 401) console.warn('No se pudo restaurar la sesión al recuperar conexión:', error);
        }
    }
    if (Cloud.sessionState === 'offline-cached') return;
    if (typeof syncOutboxFlush === 'function' && typeof syncOutboxEnqueue === 'function') {
        if (Cloud.loggedIn()) {
            if (typeof enqueueActiveAccountAvatarIfPending === 'function') {
                enqueueActiveAccountAvatarIfPending();
            }
            if (restoredSession) syncOutboxEnqueue({ type: 'group-restore', key: 'online', priority: 50 });
            if (typeof syncPendingGaragePhoto === 'function') {
                syncOutboxEnqueue({ type: 'garage-photo', key: JSON.stringify([Cloud.server, Cloud.uid]), priority: 15 });
            }
            syncOutboxEnqueue({ type: 'preferences', key: 'online', priority: 20 });
            syncOutboxEnqueue({ type: 'routes', key: 'online', priority: 30 });
            if (typeof syncGarageMaintenance === 'function') {
                syncOutboxEnqueue({ type: 'garage-maintenance', key: 'online', priority: 40 });
            }
        }
        syncOutboxEnqueue({ type: 'shared-pois', key: 'online', priority: 60 });
        try {
            await syncOutboxFlush({ manual: false, record: restoredSession });
        } catch (error) {
            console.warn('La sincronización queda pendiente hasta que el almacenamiento esté disponible:', error);
            toast('No se pudo preparar la sincronización local; se reintentará más tarde.', 6000);
        }
        return;
    }
    if (Cloud.loggedIn()) {
        if (restoredSession) restoreGroup();
        if (typeof syncPendingGaragePhoto === 'function') {
            void syncPendingGaragePhoto(restoredSession).catch(error => {
                if (typeof garageReportPhotoSyncFailure === 'function') garageReportPhotoSyncFailure(error);
                else console.warn('No se pudo sincronizar la foto de la bici:', error);
            });
        }
        syncCloudPreferences();
        if (syncing) syncRoutes();
        else await syncRoutes();
        if (typeof syncGarageMaintenance === 'function') await syncGarageMaintenance();
    }
    syncSharedPois();
}

const CLOUD_AUTO_SYNC_INTERVAL_MS = 2 * 60 * 1000;
let automaticCloudSyncInFlight = false;

function runAutomaticCloudSync() {
    if (automaticCloudSyncInFlight || Cloud.accountDeletionInProgress) return;
    automaticCloudSyncInFlight = true;
    void syncWhenOnline()
        .catch(error => console.warn('No se pudo completar la sincronización automática:', error))
        .finally(() => { automaticCloudSyncInFlight = false; });
}

function startAutomaticCloudSync() {
    window.setInterval(() => {
        if (document.visibilityState === 'visible' && navigator.onLine && Cloud.loggedIn()) {
            runAutomaticCloudSync();
        }
    }, CLOUD_AUTO_SYNC_INTERVAL_MS);
}

function enqueueRestoredSessionSync(record) {
    if (!record || !record.id
        || typeof syncOutboxFlush !== 'function'
        || typeof syncOutboxEnqueue !== 'function') return false;
    if (typeof enqueueActiveAccountAvatarIfPending === 'function') {
        enqueueActiveAccountAvatarIfPending();
    }
    if (typeof syncPendingGaragePhoto === 'function') {
        syncOutboxEnqueue({ type: 'garage-photo', key: JSON.stringify([Cloud.server, Cloud.uid]), priority: 15 });
    }
    syncOutboxEnqueue({ type: 'preferences', key: 'restore', priority: 20 });
    syncOutboxEnqueue({ type: 'routes', key: 'restore', priority: 30 });
    if (typeof syncGarageMaintenance === 'function') {
        syncOutboxEnqueue({ type: 'garage-maintenance', key: 'restore', priority: 40 });
    }
    syncOutboxEnqueue({ type: 'group-restore', key: 'restore', priority: 50 });
    syncOutboxEnqueue({ type: 'shared-pois', key: 'restore', priority: 60 });
    return true;
}

function initAccount() {
    initAccountAvatar();
    const deleteWebLink = $('acc-delete-web-link');
    if (deleteWebLink && DEFAULT_CLOUD_SERVER) {
        deleteWebLink.href = `${normalizeServer(DEFAULT_CLOUD_SERVER)}/delete-account.html`;
    }
    const savedServer = localStorage.getItem('mtb_pro_server');
    try {
        localStorage.setItem('mtb_pro_server', normalizeServer(savedServer || DEFAULT_CLOUD_SERVER));
    } catch (error) {
        console.warn('La dirección de servidor guardada no es válida:', error);
        localStorage.setItem('mtb_pro_server', DEFAULT_CLOUD_SERVER);
        try {
            const clearing = Cloud.clearSession();
            if (clearing && typeof clearing.catch === 'function') {
                void clearing.catch(clearError => {
                    console.error('No se pudo borrar la sesión segura después de corregir el servidor:', clearError);
                });
            }
        } catch (clearError) {
            console.error('No se pudo borrar la sesión segura después de corregir el servidor:', clearError);
        }
        toast('La dirección de servidor guardada no era válida; se ha restaurado el servidor predeterminado.', 6000);
    }
    if (cloudServerWasResetOnLoad) {
        cloudServerWasResetOnLoad = false;
        toast('La dirección de servidor guardada no era válida; se ha restaurado el servidor predeterminado.', 6000);
    }

    // El formulario evita recargar la página: Intro y "Entrar" inician sesión.
    $('acc-form').addEventListener('submit', event => {
        event.preventDefault();
        accAuthOnce(false);
    });
    $('acc-password-reset-request').addEventListener('click', requestAccountPasswordReset);
    $('acc-password-reset-confirm').addEventListener('submit', confirmAccountPasswordReset);
    $('acc-password-reset-back').addEventListener('click', leaveAccountPasswordResetMode);
    initializeAccountPasswordReset();
    if (typeof MTBNativeApp !== 'undefined'
        && typeof MTBNativeApp.addAppUrlOpenListener === 'function') {
        MTBNativeApp.addAppUrlOpenListener(event => {
            if (event && typeof event.url === 'string') {
                initializeAccountPasswordReset(event.url);
            }
        });
    }
    $('acc-register').addEventListener('click', () => accAuthOnce(true));
    $('acc-otp-panel').addEventListener('submit', verifyAccountOtp);
    $('acc-otp-resend').addEventListener('click', requestAccountOtp);
    $('acc-otp-cancel').addEventListener('click', cancelAccountOtp);
    $('acc-resend-verification').addEventListener('click', resendAccountVerification);
    $('acc-check-verification').addEventListener('click', refreshAccountVerification);
    $('acc-nickname-save').addEventListener('click', saveAccountNickname);
    $('profile-manual-sync').addEventListener('click', syncAccountManually);
    $('acc-logout').addEventListener('click', logoutCloudAccount);
    $('acc-logout-incomplete').addEventListener('click', logoutCloudAccount);
    $('acc-delete-toggle').addEventListener('click', () => {
        const form = $('acc-delete-form');
        toggleAccountDeleteForm(form.hidden);
    });
    $('acc-delete-form').addEventListener('submit', deleteCloudAccount);
    $('acc-delete-cancel').addEventListener('click', () => toggleAccountDeleteForm(false));
    $('acc-delete-cleanup-retry').addEventListener('click', async () => {
        let marker = accountDeletionCleanupMarker;
        if (!marker) return;
        const retry = $('acc-delete-cleanup-retry');
        retry.disabled = true;
        try {
            let persisted;
            try { persisted = accountDeletionReadMarker(); }
            catch (error) {
                accountDeletionShowPending(null, `No se pudo comprobar el estado vigente del borrado: ${error.message}.`);
                throw error;
            }
            if (!accountDeletionMarkersMatch(marker, persisted)) {
                accountDeletionCleanupMarker = null;
                accountDeletionHidePending();
                Cloud.accountDeletionInProgress = false;
                Cloud.logoutInProgress = false;
                renderAccount();
                toast('El estado del borrado cambió en otra pestaña. Vuelve a comprobarlo antes de continuar.', 7000);
                return;
            }
            marker = persisted;
            if (marker.status !== 'server-deleted') {
                marker.status = 'server-deleted';
                marker.userConfirmedDeletion = true;
                await accountDeletionWriteMarker(marker, { allowWithoutLocks: true });
            }
            if (await completeAccountDeletionLocalCleanup(marker)) {
                toast('Se completó la limpieza local pendiente.');
            }
        } catch (error) {
            accountDeletionShowPending(marker, `No se pudo reintentar la limpieza local: ${error.message || error}.`);
        } finally {
            retry.disabled = false;
        }
    });
    $('acc-delete-cleanup-cancel').addEventListener('click', () => {
        void cancelUnknownAccountDeletion().catch(error => {
            console.error('No se pudo cancelar el estado incierto del borrado:', error);
            accountDeletionShowPending(
                accountDeletionCleanupMarker,
                `No se pudo cancelar el estado pendiente: ${error.message || error}.`
            );
        });
    });
    window.addEventListener('online', runAutomaticCloudSync);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && navigator.onLine) runAutomaticCloudSync();
    });
    startAutomaticCloudSync();
    renderAccount();
    dashboardStartServerStatusUpdates();
    Cloud.restoreSession().then(record => {
        if (!record) return;
        renderAccountProfile(record);
        renderAccount();
        if (Cloud.sessionState === 'offline-cached') return;
        if (enqueueRestoredSessionSync(record)) {
            void syncOutboxFlush({ manual: false, record }).catch(error => {
                console.warn('No se pudo completar la sincronización tras restaurar sesión:', error);
            });
        } else {
            if (typeof syncPendingGaragePhoto === 'function') {
                void syncPendingGaragePhoto(record).catch(error => {
                    if (typeof garageReportPhotoSyncFailure === 'function') garageReportPhotoSyncFailure(error);
                    else console.warn('No se pudo sincronizar la foto de la bici:', error);
                });
            }
            syncCloudPreferences();
            syncRoutes();
            if (typeof syncGarageMaintenance === 'function') {
                void syncGarageMaintenance().catch(error => console.warn('No se pudo sincronizar el garaje:', error));
            }
            restoreGroup();
            void syncSharedPois().catch(error => console.warn('No se pudieron sincronizar los puntos compartidos:', error));
        }
    }).catch(error => {
        if (error.status !== 401) console.warn('No se pudo restaurar la sesión de PocketBase:', error);
        renderAccount();
    });
}

async function init() {
    initMap();
    initCharts();
    initMetricPanel();
    setBtnState('idle');
    updateCenterBtn();
    loadSavedFountains();
    refreshOfflinePois().catch(error => console.warn('No se pudieron cargar los puntos offline:', error));

    try {
        await DB.open();
        if (typeof garageInitializeStorage === 'function') await garageInitializeStorage();
        await routesReloadForCurrentAccount();
        if (typeof communityScheduleAutomaticSegmentEffortScan === 'function') {
            communityScheduleAutomaticSegmentEffortScan();
        }
        try { await DB.purgeExpiredTrashedRoutes(); }
        catch (error) {
            console.warn('No se pudieron purgar las rutas caducadas de la papelera:', error);
            toast('No se pudieron eliminar las rutas caducadas de la papelera.', 6000);
        }
        try { await refreshRouteTrash(); }
        catch (error) {
            console.warn('No se pudo cargar la papelera de rutas:', error);
            toast('No se pudo cargar la papelera de rutas.', 6000);
        }
    } catch (e) {
        console.warn('Sin IndexedDB:', e);
        toast('⚠️ Sin almacenamiento persistente: las rutas se perderán al cerrar la app.', 6000);
    }
    try {
        await initializePendingAccountDeletionCleanup();
    } catch (error) {
        Cloud.accountDeletionInProgress = true;
        Cloud.logoutInProgress = true;
        accountDeletionShowPending(
            accountDeletionCleanupMarker,
            `No se pudo reanudar la limpieza local: ${error.message || error}. La sincronización seguirá bloqueada.`
        );
        console.error('No se pudo reanudar la limpieza local de cuenta:', error);
    }
    renderSavedRoutes();
    initAccount();
    initSettings();

    // 1) Arrancar GPS y recuperar borrador de inmediato (offline-first, no depende de la red)
    void gpsInitializeAtStartup().catch(error => {
        console.error('No se pudo iniciar el GPS:', error);
        toast('No se pudo iniciar el GPS. Comprueba los permisos y ajustes de ubicación.', 7000);
    });
    await maybeRestoreDraft();

    // Render the home statistics after the core modules, local routes and any
    // recovered recording draft are ready. A later cloud sync refreshes them again.
    requestAnimationFrame(() => {
        dashboardRender();
        refreshStats();
    });

    // 2) Sincronizaciones con la nube en segundo plano (no bloquean el inicio de la app ni el GPS)
    syncRoutes();
    syncSharedPois();
    restoreGroup();
    document.dispatchEvent(new Event('senda:app-ready'));
}

document.addEventListener('DOMContentLoaded', () => {
    void init().catch(error => {
        console.error('No se pudo iniciar la aplicación:', error);
        toast('No se pudo completar el inicio de la aplicación. Recarga para intentarlo de nuevo.', 7000);
    });
}, { once: true });

// Service Worker: abre la app sin conexión y guarda las teselas ya vistas
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
}
