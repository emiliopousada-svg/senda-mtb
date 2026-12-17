'use strict';

//  ALMACENAMIENTO (IndexedDB)
// ============================================================
const ROUTE_TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function queuePendingRouteDelete(pending, deletion, origin = {}) {
    const source = deletion && typeof deletion === 'object'
        ? deletion
        : { ...origin, remoteId: deletion };
    if (typeof source.remoteId !== 'string' || !source.remoteId) return;
    const entry = {
        remoteId: source.remoteId,
        server: typeof source.server === 'string' ? source.server : '',
        ownerId: typeof source.ownerId === 'string' ? source.ownerId : ''
    };
    const exists = pending.some(item => item && typeof item === 'object'
        && item.remoteId === entry.remoteId
        && item.server === entry.server
        && item.ownerId === entry.ownerId);
    if (!exists) pending.push(entry);
}

function readDraftChunks(db, prefix, keyPattern, valueField) {
    return new Promise((resolve, reject) => {
        if (!db) return reject(new Error('no-db'));
        try {
            const tx = db.transaction('kv', 'readonly');
            const store = tx.objectStore('kv');
            let entries = [];
            const keysRequest = store.getAllKeys();
            keysRequest.onsuccess = () => {
                entries = keysRequest.result
                    .filter(key => typeof key === 'string' && keyPattern.test(key))
                    .map(key => ({ key, index: Number(key.slice(prefix.length)) }))
                    .sort((a, b) => a.index - b.index)
                    .map(entry => ({
                        index: entry.index,
                        request: store.get(entry.key)
                    }));
            };
            tx.oncomplete = () => resolve(entries.map(entry => ({
                index: entry.index,
                [valueField]: entry.request.result
            })));
            tx.onerror = () => reject(tx.error || new Error('draft-load-failed'));
            tx.onabort = () => reject(tx.error || new Error('draft-load-aborted'));
        } catch (error) { reject(error); }
    });
}

function hasScopedAvatarIdentity(value, encoded = false) {
    try {
        const identityText = encoded ? decodeURIComponent(value) : value;
        const identity = JSON.parse(identityText);
        return Array.isArray(identity) && identity.length === 2
            && typeof identity[0] === 'string' && identity[0].trim().length > 0
            && typeof identity[1] === 'string' && identity[1].trim().length > 0;
    } catch (_) {
        return false;
    }
}

function isLegacyAvatarLocalStorageKey(key) {
    if (key === 'mtb_pro_avatar_last_uid' || key === 'mtb_pro_avatar_last_identity') return false;
    const prefixes = [
        ['mtb_pro_avatar_pending_', false],
        ['mtb_pro_avatar_remote_', true],
        ['mtb_pro_avatar_idb_pending_', false],
        ['mtb_pro_avatar_', true]
    ];
    const match = prefixes.find(([prefix]) => key.startsWith(prefix));
    return match ? !hasScopedAvatarIdentity(key.slice(match[0].length), match[1]) : false;
}

function isLegacyAvatarDatabaseKey(key) {
    const prefixes = ['avatar-cache:', 'avatar-pending:'];
    const prefix = prefixes.find(candidate => key.startsWith(candidate));
    return prefix ? !hasScopedAvatarIdentity(key.slice(prefix.length)) : false;
}

function cleanupLegacyAvatarLocalStorage() {
    if (typeof localStorage === 'undefined') return;
    try {
        for (let index = localStorage.length - 1; index >= 0; index--) {
            const key = localStorage.key(index);
            if (key && isLegacyAvatarLocalStorageKey(key)) localStorage.removeItem(key);
        }
    } catch (error) {
        console.warn('No se pudieron eliminar claves de avatares heredadas:', error);
    }
}

const DB = {
    db: null,
    open() {
        cleanupLegacyAvatarLocalStorage();
        return new Promise((res, rej) => {
            if (!window.indexedDB) return rej(new Error('no-idb'));
            const r = indexedDB.open('mtb_camboya_pro_db', 3);
            r.onupgradeneeded = event => {
                const d = r.result;
                if (!d.objectStoreNames.contains('routes')) d.createObjectStore('routes', { keyPath: 'id' });
                if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
                if (!d.objectStoreNames.contains('avatars')) d.createObjectStore('avatars');
                const photos = d.objectStoreNames.contains('routePhotos')
                    ? event.target.transaction.objectStore('routePhotos')
                    : d.createObjectStore('routePhotos', { keyPath: 'routeId' });

                // Move photo blobs out of route records so startup doesn't retain every image in RAM.
                if (event.oldVersion > 0 && event.oldVersion < 2) {
                    const routes = event.target.transaction.objectStore('routes');
                    const cursorRequest = routes.openCursor();
                    cursorRequest.onsuccess = cursorEvent => {
                        const cursor = cursorEvent.target.result;
                        if (!cursor) return;
                        const route = cursor.value;
                        const savedPhotos = [];
                        if (Array.isArray(route.pois)) {
                            route.pois = route.pois.map((poi, index) => {
                                if (!poi || !(poi.photo instanceof Blob)) return poi;
                                savedPhotos.push({ index, photo: poi.photo });
                                const { photo, ...metadata } = poi;
                                return metadata;
                            });
                        }
                        if (savedPhotos.length) photos.put({ routeId: route.id, photos: savedPhotos });
                        cursor.update(route);
                        cursor.continue();
                    };
                }
            };
            r.onblocked = () => {
                console.warn('La actualizaci\u00f3n de IndexedDB est\u00e1 bloqueada por otra pesta\u00f1a.');
                if (typeof toast === 'function') {
                    toast('Cierra las otras pesta\u00f1as de senda-mtb para terminar la actualizaci\u00f3n.', 7000);
                }
            };
            r.onsuccess = () => {
                const db = r.result;
                db.onversionchange = () => {
                    db.close();
                    if (this.db === db) this.db = null;
                    if (typeof toast === 'function') {
                        toast('La base local se actualiz\u00f3. Recarga esta pesta\u00f1a antes de seguir guardando rutas.', 7000);
                    }
                };
                this.db = db;
                this.cleanupLegacyUnscopedData().then(res, error => {
                    console.warn('No se pudieron eliminar algunos datos locales heredados:', error);
                    res();
                });
            };
            r.onerror = () => rej(r.error);
        });
    },
    cleanupLegacyUnscopedData() {
        if (!this.db) return Promise.reject(new Error('no-db'));
        return new Promise((resolve, reject) => {
            try {
                const tx = this.db.transaction(['kv', 'avatars'], 'readwrite');
                tx.objectStore('kv').delete('pendingLiveLocation');
                const avatars = tx.objectStore('avatars');
                const keysRequest = avatars.getAllKeys();
                keysRequest.onsuccess = () => {
                    try {
                        keysRequest.result.forEach(key => {
                            if (typeof key === 'string' && isLegacyAvatarDatabaseKey(key)) {
                                avatars.delete(key);
                            }
                        });
                    } catch (error) {
                        try { tx.abort(); } catch (_) {}
                        reject(error);
                    }
                };
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('legacy-data-cleanup-failed'));
                tx.onabort = () => reject(tx.error || new Error('legacy-data-cleanup-aborted'));
            } catch (error) {
                reject(error);
            }
        });
    },
    run(store, mode, fn) {
        return new Promise((res, rej) => {
            if (!this.db) return rej(new Error('no-db'));
            try {
                const t = this.db.transaction(store, mode);
                const req = fn(t.objectStore(store));
                t.oncomplete = () => res(req ? req.result : undefined);
                t.onerror = () => rej(t.error);
                t.onabort = () => rej(t.error || new Error('abort'));
            } catch (e) { rej(e); }
        });
    },
    all()       {
        return this.run('routes', 'readonly', s => s.getAll())
            .then(routes => routes.filter(route => !route.trashedAt));
    },
    allTrashedRoutes() {
        return this.run('routes', 'readonly', s => s.getAll())
            .then(routes => routes.filter(route => route.trashedAt));
    },
    async deleteAccountData(server, uid) {
        if (typeof server !== 'string' || !server.trim() || typeof uid !== 'string' || !uid.trim()) {
            throw new Error('account-delete-identity-required');
        }
        if (!this.db) throw new Error('no-db');
        const identity = JSON.stringify([server, uid]);
        const encodedIdentity = encodeURIComponent(identity);
        return new Promise((resolve, reject) => {
            try {
                const tx = this.db.transaction(['routes', 'routePhotos', 'kv'], 'readwrite');
                const routes = tx.objectStore('routes');
                const photos = tx.objectStore('routePhotos');
                const kv = tx.objectStore('kv');
                const routeRequest = routes.openCursor();
                let deletedRoutes = 0;
                routeRequest.onsuccess = () => {
                    const cursor = routeRequest.result;
                    if (!cursor) return;
                    const route = cursor.value || {};
                    const owner = route.accountOwnerIdentity || route.garageOwnerIdentity
                        || (route.remoteOwnerId && route.remoteServer
                            ? JSON.stringify([route.remoteServer, route.remoteOwnerId]) : '');
                    if (route.localDataScope !== 'device' && owner === identity) {
                        photos.delete(route.id);
                        cursor.delete();
                        deletedRoutes++;
                    }
                    cursor.continue();
                };
                routeRequest.onerror = () => { try { tx.abort(); } catch (_) {} };

                const pendingKeys = [
                    'pendingLiveLocation',
                    'pendingLiveLocation:' + encodedIdentity,
                    'pendingDeletes',
                    'pendingGroupRankingDeletes',
                    'syncOutbox',
                    'garage:fleet:account:' + encodedIdentity,
                    'garage:fleet:sync:' + encodedIdentity,
                    'garage:fleet:conflict-backup'
                ];
                pendingKeys.forEach(key => {
                    const request = kv.get(key);
                    request.onsuccess = () => {
                        const value = request.result;
                        if (key === 'pendingLiveLocation') {
                            if (value && value.server === server && value.ownerId === uid) kv.delete(key);
                        } else if (key === 'pendingDeletes' || key === 'pendingGroupRankingDeletes') {
                            if (!Array.isArray(value)) return;
                            const filtered = value.filter(item => !item
                                || item.server !== server || item.ownerId !== uid);
                            if (filtered.length) kv.put(filtered, key);
                            else kv.delete(key);
                        } else if (key === 'syncOutbox') {
                            if (!Array.isArray(value)) return;
                            const legacyPreferencesKey = `${server}_${uid}`;
                            const filtered = value.filter(item => !item
                                || (item.key !== identity
                                    && !(item.type === 'preferences' && item.key === legacyPreferencesKey)));
                            if (filtered.length !== value.length) {
                                if (filtered.length) kv.put(filtered, key);
                                else kv.delete(key);
                            }
                        } else if (key === 'garage:fleet:conflict-backup') {
                            if (value && value.identity === identity) kv.delete(key);
                        } else if (value !== undefined) {
                            kv.delete(key);
                        }
                    };
                    request.onerror = () => { try { tx.abort(); } catch (_) {} };
                });

                const indexRequest = kv.get('garage:fleet:account-cache-index');
                indexRequest.onsuccess = () => {
                    if (!Array.isArray(indexRequest.result)) return;
                    const next = indexRequest.result.filter(owner => owner !== identity);
                    if (next.length !== indexRequest.result.length) {
                        if (next.length) kv.put(next, 'garage:fleet:account-cache-index');
                        else kv.delete('garage:fleet:account-cache-index');
                    }
                };
                indexRequest.onerror = () => { try { tx.abort(); } catch (_) {} };

                const primaryRequest = kv.get('garage:fleet:primary');
                primaryRequest.onsuccess = () => {
                    if (typeof primaryRequest.result !== 'string') return;
                    try {
                        const primary = JSON.parse(primaryRequest.result);
                        if (primary && primary.ownerIdentity === identity) kv.delete('garage:fleet:primary');
                    } catch (_) {}
                };
                primaryRequest.onerror = () => { try { tx.abort(); } catch (_) {} };

                tx.oncomplete = () => resolve({ deletedRoutes });
                tx.onerror = () => reject(tx.error || new Error('account-local-data-delete-failed'));
                tx.onabort = () => reject(tx.error || new Error('account-local-data-delete-aborted'));
            } catch (error) { reject(error); }
        });
    },
    moveRouteToTrash(id, deletion, rankingDelete, options = {}) {
        return new Promise((resolve, reject) => {
            const remoteDeleteRequested = Boolean(options.queueRemoteDelete && deletion && deletion.remoteId);
            if (remoteDeleteRequested
                && (!(typeof deletion.server === 'string' && deletion.server.trim())
                    || !(typeof deletion.ownerId === 'string' && deletion.ownerId.trim()))) {
                return reject(new Error('remote-delete-metadata-missing'));
            }
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction(['routes', 'kv'], 'readwrite');
                const routes = tx.objectStore('routes');
                const request = routes.get(id);
                let moved = false;
                request.onsuccess = () => {
                    const route = request.result;
                    if (!route) return;
                    route.trashedAt = Date.now();
                    route.trashReason = options.reason || 'remote-deletion';
                    route.trashRemoteId = deletion.remoteId;
                    route.trashRemoteServer = deletion.server;
                    route.trashRemoteOwnerId = deletion.ownerId || '';
                    delete route.remoteDeletionPending;
                    routes.put(route);
                    moved = true;
                    if (options.queueRemoteDelete && deletion.remoteId) {
                        const kv = tx.objectStore('kv');
                        const pendingRequest = kv.get('pendingDeletes');
                        pendingRequest.onsuccess = () => {
                            const pending = Array.isArray(pendingRequest.result) ? pendingRequest.result : [];
                            queuePendingRouteDelete(pending, deletion);
                            kv.put(pending, 'pendingDeletes');
                        };
                        pendingRequest.onerror = () => { try { tx.abort(); } catch (error) {} };
                    }
                    if (rankingDelete && rankingDelete.ownerId && rankingDelete.server
                        && Number.isSafeInteger(rankingDelete.clientId) && rankingDelete.clientId > 0) {
                        const kv = tx.objectStore('kv');
                        const pendingRequest = kv.get('pendingGroupRankingDeletes');
                        pendingRequest.onsuccess = () => {
                            const pending = Array.isArray(pendingRequest.result) ? pendingRequest.result : [];
                            const exists = pending.some(item => item
                                && item.ownerId === rankingDelete.ownerId
                                && item.server === rankingDelete.server
                                && item.clientId === rankingDelete.clientId);
                            if (!exists) pending.push(rankingDelete);
                            kv.put(pending, 'pendingGroupRankingDeletes');
                        };
                        pendingRequest.onerror = () => { try { tx.abort(); } catch (error) {} };
                    }
                };
                request.onerror = () => { try { tx.abort(); } catch (error) {} };
                tx.oncomplete = () => {
                    if (moved && options.queueRemoteDelete && deletion.remoteId
                        && typeof syncOutboxEnqueue === 'function') {
                        syncOutboxEnqueue({ type: 'routes', key: 'pending-deletes', priority: 30 });
                    }
                    if (moved && rankingDelete && rankingDelete.ownerId && rankingDelete.server
                        && Number.isSafeInteger(rankingDelete.clientId) && rankingDelete.clientId > 0
                        && typeof syncOutboxEnqueue === 'function') {
                        syncOutboxEnqueue({ type: 'group-ranking-deletes', key: 'pending', priority: 35 });
                    }
                    resolve(moved);
                };
                tx.onerror = () => reject(tx.error || new Error('trash-failed'));
                tx.onabort = () => reject(tx.error || new Error('trash-aborted'));
            } catch (error) { reject(error); }
        });
    },
    restoreTrashedRoute(id) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction(['routes', 'kv'], 'readwrite');
                const store = tx.objectStore('routes');
                const request = store.get(id);
                let restored = null;
                request.onsuccess = () => {
                    const route = request.result;
                    if (!route || !route.trashedAt) return;
                    const pendingDeleteIdentity = route.trashReason === 'user-deleted'
                        ? {
                            remoteId: route.trashRemoteId,
                            server: route.trashRemoteServer,
                            ownerId: route.trashRemoteOwnerId
                        }
                        : null;
                    delete route.trashedAt;
                    delete route.trashReason;
                    delete route.trashRemoteId;
                    delete route.trashRemoteServer;
                    delete route.trashRemoteOwnerId;
                    delete route.remoteDeletionPending;
                    route.remoteId = null;
                    delete route.remoteServer;
                    delete route.remoteOwnerId;
                    delete route.remoteUpdated;
                    route.dirty = false;
                    store.put(route);
                    restored = route;
                    if (pendingDeleteIdentity
                        && typeof pendingDeleteIdentity.remoteId === 'string'
                        && typeof pendingDeleteIdentity.server === 'string'
                        && typeof pendingDeleteIdentity.ownerId === 'string') {
                        const kv = tx.objectStore('kv');
                        const pendingRequest = kv.get('pendingDeletes');
                        pendingRequest.onsuccess = () => {
                            const pending = Array.isArray(pendingRequest.result) ? pendingRequest.result : [];
                            const remaining = pending.filter(deletion => !deletion
                                || deletion.remoteId !== pendingDeleteIdentity.remoteId
                                || deletion.server !== pendingDeleteIdentity.server
                                || deletion.ownerId !== pendingDeleteIdentity.ownerId);
                            if (remaining.length !== pending.length) kv.put(remaining, 'pendingDeletes');
                        };
                        pendingRequest.onerror = () => { try { tx.abort(); } catch (error) {} };
                    }
                };
                request.onerror = () => { try { tx.abort(); } catch (error) {} };
                tx.oncomplete = () => resolve(restored);
                tx.onerror = () => reject(tx.error || new Error('restore-failed'));
                tx.onabort = () => reject(tx.error || new Error('restore-aborted'));
            } catch (error) { reject(error); }
        });
    },
    purgeExpiredTrashedRoutes(now = Date.now()) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction(['routes', 'routePhotos'], 'readwrite');
                const routes = tx.objectStore('routes');
                const photos = tx.objectStore('routePhotos');
                const request = routes.openCursor();
                const cutoff = now - ROUTE_TRASH_RETENTION_MS;
                let purged = 0;
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (!cursor) return;
                    const trashedAt = Number(cursor.value.trashedAt);
                    if (Number.isFinite(trashedAt) && trashedAt > 0 && trashedAt <= cutoff) {
                        photos.delete(cursor.value.id);
                        cursor.delete();
                        purged++;
                    }
                    cursor.continue();
                };
                request.onerror = () => { try { tx.abort(); } catch (error) {} };
                tx.oncomplete = () => resolve(purged);
                tx.onerror = () => reject(tx.error || new Error('trash-purge-failed'));
                tx.onabort = () => reject(tx.error || new Error('trash-purge-aborted'));
            } catch (error) { reject(error); }
        });
    },
    put(route, options = {})  {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction(['routes', 'routePhotos'], 'readwrite');
                const record = { ...route };
                const photos = [];
                if (Array.isArray(route.pois)) {
                    record.pois = route.pois.map((poi, index) => {
                        if (!poi || !(poi.photo instanceof Blob)) return poi;
                        photos.push({ index, photo: poi.photo });
                        const { photo, ...metadata } = poi;
                        return metadata;
                    });
                }
                tx.objectStore('routes').put(record);
                const photoStore = tx.objectStore('routePhotos');
                if (photos.length) photoStore.put({ routeId: route.id, photos });
                else if (options.replacePhotos) photoStore.delete(route.id);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('save-failed'));
                tx.onabort = () => reject(tx.error || new Error('save-aborted'));
            } catch (e) { reject(e); }
        });
    },
    updateRouteElevationCorrection(id, correction) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction('routes', 'readwrite');
                const store = tx.objectStore('routes');
                const request = store.get(id);
                let updated = false;
                request.onsuccess = () => {
                    const route = request.result;
                    if (!route || route.trashedAt) return;
                    route.elevationCorrection = correction;
                    if (route.remoteId) route.dirty = true;
                    store.put(route);
                    updated = true;
                };
                request.onerror = () => { try { tx.abort(); } catch (error) {} };
                tx.oncomplete = () => resolve(updated);
                tx.onerror = () => reject(tx.error || new Error('elevation-correction-save-failed'));
                tx.onabort = () => reject(tx.error || new Error('elevation-correction-save-aborted'));
            } catch (error) { reject(error); }
        });
    },
    del(id) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction(['routes', 'routePhotos'], 'readwrite');
                tx.objectStore('routes').delete(id);
                tx.objectStore('routePhotos').delete(id);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('delete-failed'));
                tx.onabort = () => reject(tx.error || new Error('delete-aborted'));
            } catch (e) { reject(e); }
        });
    },
    async loadRoutePhotos(route) {
        if (!route || !Array.isArray(route.pois)) return route;
        const stored = await this.run('routePhotos', 'readonly', store => store.get(route.id));
        if (!stored || !Array.isArray(stored.photos)) return route;
        const pois = route.pois.slice();
        stored.photos.forEach(item => {
            if (!Number.isInteger(item.index) || item.index < 0 || !(item.photo instanceof Blob)) return;
            pois[item.index] = { ...(pois[item.index] || {}), photo: item.photo };
        });
        route.pois = pois;
        return route;
    },
    deleteRoute(id, remoteId, rankingDelete, remoteOrigin = {}) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            if (remoteId && (!remoteOrigin
                || typeof remoteOrigin.server !== 'string' || !remoteOrigin.server.trim()
                || typeof remoteOrigin.ownerId !== 'string' || !remoteOrigin.ownerId.trim())) {
                return reject(new Error('remote-delete-origin-required'));
            }
            try {
                const tx = this.db.transaction(['routes', 'kv', 'routePhotos'], 'readwrite');
                tx.objectStore('routes').delete(id);
                tx.objectStore('routePhotos').delete(id);
                if (remoteId) {
                    const kv = tx.objectStore('kv');
                    const req = kv.get('pendingDeletes');
                    req.onsuccess = () => {
                        const pending = Array.isArray(req.result) ? req.result : [];
                        queuePendingRouteDelete(pending, remoteId, remoteOrigin);
                        kv.put(pending, 'pendingDeletes');
                    };
                    req.onerror = () => { try { tx.abort(); } catch (e) {} };
                }
                if (rankingDelete && rankingDelete.ownerId && rankingDelete.server
                    && Number.isSafeInteger(rankingDelete.clientId) && rankingDelete.clientId > 0) {
                    const kv = tx.objectStore('kv');
                    const req = kv.get('pendingGroupRankingDeletes');
                    req.onsuccess = () => {
                        const pending = Array.isArray(req.result) ? req.result : [];
                        const exists = pending.some(item => item
                            && item.ownerId === rankingDelete.ownerId
                            && item.server === rankingDelete.server
                            && item.clientId === rankingDelete.clientId);
                        if (!exists) pending.push(rankingDelete);
                        kv.put(pending, 'pendingGroupRankingDeletes');
                    };
                    req.onerror = () => { try { tx.abort(); } catch (e) {} };
                }
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('delete-failed'));
                tx.onabort = () => reject(tx.error || new Error('delete-aborted'));
            } catch (e) { reject(e); }
        });
    },
    kvGet(k)    { return this.run('kv', 'readonly',  s => s.get(k)); },
    kvSet(k, v) { return this.run('kv', 'readwrite', s => s.put(v, k)); },
    kvDel(k)    { return this.run('kv', 'readwrite', s => s.delete(k)); },
    kvUpdate(k, update) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            if (typeof update !== 'function') return reject(new TypeError('kv-update-function-required'));
            let value;
            let updateError = null;
            try {
                const tx = this.db.transaction('kv', 'readwrite');
                const store = tx.objectStore('kv');
                const request = store.get(k);
                request.onsuccess = () => {
                    try {
                        value = update(request.result);
                        store.put(value, k);
                    } catch (error) {
                        updateError = error;
                        try { tx.abort(); } catch (_) {}
                    }
                };
                request.onerror = () => { try { tx.abort(); } catch (_) {} };
                tx.oncomplete = () => resolve(value);
                tx.onerror = () => reject(updateError || tx.error || new Error('kv-update-failed'));
                tx.onabort = () => reject(updateError || tx.error || new Error('kv-update-aborted'));
            } catch (error) { reject(error); }
        });
    },
    kvKeys()    { return this.run('kv', 'readonly',  s => s.getAllKeys()); },
    kvSaveDraft(draft, pointChunks, poiChunks = [], sensorSampleChunks = []) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction('kv', 'readwrite');
                const store = tx.objectStore('kv');
                pointChunks.forEach(chunk => store.put(chunk.points, `draft:points:${chunk.index}`));
                poiChunks.forEach(chunk => store.put(chunk.poi, `draft:pois:${chunk.index}`));
                sensorSampleChunks.forEach(chunk => store.put(chunk.samples, `draft:sensor-samples:${chunk.index}`));
                store.put(draft, 'draft');
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('draft-save-failed'));
                tx.onabort = () => reject(tx.error || new Error('draft-save-aborted'));
            } catch (error) { reject(error); }
        });
    },
    kvGetDraftPointChunks() {
        return readDraftChunks(this.db, 'draft:points:', /^draft:points:\d+$/, 'points');
    },
    kvGetDraftPoiChunks() {
        return readDraftChunks(this.db, 'draft:pois:', /^draft:pois:\d+$/, 'poi');
    },
    kvGetDraftSensorSampleChunks() {
        return readDraftChunks(
            this.db,
            'draft:sensor-samples:',
            /^draft:sensor-samples:\d+$/,
            'samples'
        );
    },
    kvClearDraft() {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('no-db'));
            try {
                const tx = this.db.transaction('kv', 'readwrite');
                const store = tx.objectStore('kv');
                store.delete('draft');
                const keysRequest = store.getAllKeys();
                keysRequest.onsuccess = () => {
                    keysRequest.result.forEach(key => {
                        if (typeof key === 'string' && key.startsWith('draft:points:')) {
                            store.delete(key);
                        } else if (typeof key === 'string' && key.startsWith('draft:pois:')) {
                            store.delete(key);
                        } else if (typeof key === 'string' && key.startsWith('draft:sensor-samples:')) {
                            store.delete(key);
                        }
                    });
                };
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('draft-delete-failed'));
                tx.onabort = () => reject(tx.error || new Error('draft-delete-aborted'));
            } catch (error) { reject(error); }
        });
    }
};

/*
 Modelo de ruta:
 { id, kind: 'recorded' | 'imported', activityType?, name, startedAt (ISO), movingTimeSec,
   distanceKm (número), elevationGain (m), hrAvg,
   points: [ [lat, lon, alt|null, tiempoMs|null, bpm|null, (1 = inicio de tramo nuevo), speedKmh?, cadenceRpm?, powerWatts?] ],
   sensorSamples?: [ { elapsedSec, timestampMs?, heartRateBpm|null, cadenceRpm|null, speedKmh|null, powerWatts|null } ] }
*/

// ============================================================
//  DESNIVEL SUAVIZADO
// ============================================================
function makeElevTracker() {
    return MTBStatisticsEngine.createElevationTracker({ threshold: ELEV_STEP, smoothingWindow: 5 });
}

// Desnivel positivo acumulado en cada punto de un track con altitud en p[2].
function gainCumulative(points) {
    const tracker = makeElevTracker();
    const out = new Float64Array(points.length);
    let baseGain = 0;
    let trackerGainAtBase = 0;
    points.forEach((p, i) => {
        if (!Array.isArray(p)) {
            if (i > 0) baseGain = out[i - 1];
            trackerGainAtBase = tracker.gain;
            tracker.reset();
            out[i] = baseGain;
            return;
        }
        if (i > 0 && p[5] === 1) {
            baseGain = out[i - 1];
            trackerGainAtBase = tracker.gain;
            tracker.reset();
        }
        tracker.add(p[2] == null ? null : Number(p[2]));
        const storedGain = p[9] == null ? NaN : Number(p[9]);
        const segmentGain = tracker.gain - trackerGainAtBase;
        if (Number.isFinite(storedGain) && storedGain >= 0) {
            out[i] = storedGain;
            baseGain = storedGain - segmentGain;
        } else {
            out[i] = baseGain + segmentGain;
        }
    });
    return out;
}

// ============================================================
