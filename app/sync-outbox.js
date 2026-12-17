'use strict';

const SYNC_OUTBOX_KV_KEY = 'syncOutbox';
const SYNC_OUTBOX_CLAIM_LEASE_MS = 5 * 60 * 1000;
const SYNC_OUTBOX_CLAIM_RENEW_MS = 30 * 1000;
const SYNC_OUTBOX_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SYNC_OUTBOX_MAX_TOMBSTONES = 1000;
function syncOutboxSecureRandomId() {
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
        throw new Error('El generador criptográfico seguro no está disponible.');
    }
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

const syncOutboxInstanceId = syncOutboxSecureRandomId();
let syncOutboxOperationSequence = 0;
let syncOutboxKnownEntries = new Map();
let syncOutboxAutoFlushTimer = null;

function syncOutboxEntryId(entry) {
    if (!entry || typeof entry.type !== 'string') return '';
    const type = entry.type.trim();
    if (!type) return '';
    const key = typeof entry.key === 'string' && entry.key.trim() ? entry.key.trim() : 'default';
    return JSON.stringify([type, key]);
}

function syncOutboxNewOperationId() {
    syncOutboxOperationSequence++;
    return `${syncOutboxInstanceId}:${syncOutboxOperationSequence.toString(36)}`;
}

function syncOutboxNormalizeEntry(raw) {
    const type = raw.type.trim();
    const key = typeof raw.key === 'string' && raw.key.trim() ? raw.key.trim() : 'default';
    const now = Date.now();
    return {
        ...raw,
        id: JSON.stringify([type, key]),
        operationId: typeof raw.operationId === 'string' && raw.operationId
            ? raw.operationId
            : syncOutboxNewOperationId(),
        type,
        key,
        revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
        createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : now,
        updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
        attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
        nextRetryAt: Number.isFinite(raw.nextRetryAt) ? raw.nextRetryAt : 0,
        lastError: typeof raw.lastError === 'string' ? raw.lastError : ''
    };
}

function syncOutboxEntryIsNewer(candidate, current) {
    if (!current) return true;
    const candidateRevision = Number.isSafeInteger(candidate.revision) ? candidate.revision : 0;
    const currentRevision = Number.isSafeInteger(current.revision) ? current.revision : 0;
    const candidateUpdatedAt = Number.isFinite(candidate.updatedAt) ? candidate.updatedAt : 0;
    const currentUpdatedAt = Number.isFinite(current.updatedAt) ? current.updatedAt : 0;
    if (candidateUpdatedAt !== currentUpdatedAt) return candidateUpdatedAt > currentUpdatedAt;
    const candidateOrigin = String(candidate.operationId || '').replace(/:[^:]*$/, '');
    const currentOrigin = String(current.operationId || '').replace(/:[^:]*$/, '');
    if (candidateOrigin && candidateOrigin === currentOrigin
        && candidateRevision !== currentRevision) return candidateRevision > currentRevision;
    if (candidate.operationId && !current.operationId) return true;
    return String(candidate.operationId || '') >= String(current.operationId || '');
}

function syncOutboxMergeEntry(candidate, current) {
    if (!current || candidate.operationId !== current.operationId) {
        if (!syncOutboxEntryIsNewer(candidate, current)) return current;
        return current && current.claim ? { ...candidate, claim: current.claim } : candidate;
    }
    const candidateAttempts = Number.isInteger(candidate.attempts) ? candidate.attempts : 0;
    const currentAttempts = Number.isInteger(current.attempts) ? current.attempts : 0;
    const candidateRetryAt = Number.isFinite(candidate.nextRetryAt) ? candidate.nextRetryAt : 0;
    const currentRetryAt = Number.isFinite(current.nextRetryAt) ? current.nextRetryAt : 0;
    const latestRetry = candidateAttempts > currentAttempts
        || (candidateAttempts === currentAttempts && candidateRetryAt >= currentRetryAt)
        ? candidate
        : current;
    const merged = {
        ...candidate,
        attempts: Math.max(candidateAttempts, currentAttempts),
        nextRetryAt: Math.max(candidateRetryAt, currentRetryAt),
        lastError: latestRetry.lastError
    };
    if (current.claim) merged.claim = current.claim;
    return merged;
}

function syncOutboxReadTombstones(saved, now = Date.now()) {
    const cutoff = now - SYNC_OUTBOX_TOMBSTONE_TTL_MS;
    const tombstones = new Map();
    if (!Array.isArray(saved)) return tombstones;
    for (const raw of saved) {
        if (!raw || raw.__outboxTombstone !== true
            || typeof raw.id !== 'string' || typeof raw.operationId !== 'string'
            || !raw.operationId || !Number.isFinite(raw.deletedAt) || raw.deletedAt < cutoff) continue;
        tombstones.set(raw.operationId, {
            __outboxTombstone: true,
            id: raw.id,
            operationId: raw.operationId,
            deletedAt: raw.deletedAt
        });
    }
    return tombstones;
}

function syncOutboxLimitTombstones(tombstones) {
    return [...tombstones.values()]
        .sort((a, b) => a.deletedAt - b.deletedAt)
        .slice(-SYNC_OUTBOX_MAX_TOMBSTONES);
}

function syncOutboxMatchesActiveAccount(entry, context) {
    if (typeof Cloud === 'undefined' || !Cloud.loggedIn()) return false;
    const record = context && context.record;
    if (record && record.id && record.id !== Cloud.uid) return false;
    return entry.key === JSON.stringify([Cloud.server, Cloud.uid]);
}

async function syncOutboxUpdateClaim(entry, token, expiresAt, renewing = false) {
    if (typeof DB === 'undefined' || typeof DB.kvUpdate !== 'function') {
        throw new Error('sync-outbox-storage-unavailable');
    }
    let updated = false;
    await DB.kvUpdate(SYNC_OUTBOX_KV_KEY, saved => {
        if (!Array.isArray(saved)) return saved;
        const next = saved.slice();
        const index = next.findIndex(item => syncOutboxEntryId(item) === entry.id);
        if (index < 0) return saved;
        const current = next[index];
        if (renewing) {
            if (!current.claim || current.claim.token !== token) return saved;
        } else {
            if (current.operationId !== entry.operationId) return saved;
            if (current.claim && current.claim.token !== token
                && current.claim.expiresAt > Date.now()) return saved;
        }
        next[index] = {
            ...current,
            claim: {
                token,
                operationId: renewing && current.claim ? current.claim.operationId : entry.operationId,
                expiresAt
            }
        };
        updated = true;
        return next;
    });
    return updated;
}

async function syncOutboxClaim(entry, context = {}) {
    const token = `${syncOutboxInstanceId}:claim:${syncOutboxSecureRandomId()}`;
    let claimed = false;
    let retryAt = 0;
    await DB.kvUpdate(SYNC_OUTBOX_KV_KEY, saved => {
        if (!Array.isArray(saved)) return saved;
        const next = saved.slice();
        const index = next.findIndex(item =>
            syncOutboxEntryId(item) === entry.id && item.operationId === entry.operationId);
        if (index < 0) return saved;
        const current = next[index];
        const now = Date.now();
        if (!context.force && current.nextRetryAt > now) {
            retryAt = current.nextRetryAt;
            return saved;
        }
        if (current.claim && current.claim.expiresAt > now) {
            retryAt = current.claim.expiresAt;
            return saved;
        }
        next[index] = {
            ...current,
            claim: {
                token,
                operationId: entry.operationId,
                expiresAt: now + SYNC_OUTBOX_CLAIM_LEASE_MS
            }
        };
        claimed = true;
        return next;
    });
    if (claimed) return { token };
    return retryAt ? { retryAt } : null;
}

const syncOutboxClaimRetryTimers = new Map();

function syncOutboxClearClaimRetry(id) {
    const pending = syncOutboxClaimRetryTimers.get(id);
    if (!pending) return;
    if (typeof clearTimeout === 'function') clearTimeout(pending.timer);
    syncOutboxClaimRetryTimers.delete(id);
}

function syncOutboxScheduleClaimRetry(entry, retryAt) {
    if (typeof setTimeout !== 'function') return;
    const existing = syncOutboxClaimRetryTimers.get(entry.id);
    if (existing && existing.retryAt <= retryAt) return;
    syncOutboxClearClaimRetry(entry.id);
    const timer = setTimeout(() => {
        syncOutboxClaimRetryTimers.delete(entry.id);
        void appSyncOutbox.flush().catch(error => {
            console.error('No se pudo reintentar el trabajo reservado del outbox:', error);
        });
    }, Math.max(1, retryAt - Date.now()));
    if (timer && typeof timer.unref === 'function') timer.unref();
    syncOutboxClaimRetryTimers.set(entry.id, { timer, retryAt });
}

async function syncOutboxReleaseClaim(entry, token) {
    if (typeof DB === 'undefined' || typeof DB.kvUpdate !== 'function') {
        throw new Error('sync-outbox-storage-unavailable');
    }
    await DB.kvUpdate(SYNC_OUTBOX_KV_KEY, saved => {
        if (!Array.isArray(saved)) return saved;
        let changed = false;
        const next = saved.map(item => {
            if (syncOutboxEntryId(item) !== entry.id
                || !item.claim || item.claim.token !== token) return item;
            const released = { ...item };
            delete released.claim;
            changed = true;
            return released;
        });
        return changed ? next : saved;
    });
}

const appSyncOutbox = MTBSyncOutbox.createSyncOutbox({
    async load() {
        if (typeof DB === 'undefined' || typeof DB.kvUpdate !== 'function') {
            throw new Error('sync-outbox-storage-unavailable');
        }
        const obsoletePhotoKeys = new Set(['auth', 'manual', 'online', 'restore']);
        const entries = await DB.kvUpdate(SYNC_OUTBOX_KV_KEY, saved => {
            const migrated = new Map();
            const tombstones = syncOutboxReadTombstones(saved);
            if (Array.isArray(saved)) {
                for (const raw of saved) {
                    if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string' || !raw.type.trim()) continue;
                    if (raw.type.trim() === 'garage-photo' && obsoletePhotoKeys.has(raw.key)) continue;
                    if (raw.type.trim() === 'account-avatar') {
                        let identity;
                        try { identity = JSON.parse(raw.key); } catch { continue; }
                        if (!Array.isArray(identity) || identity.length !== 2
                            || identity.some(value => typeof value !== 'string' || !value)) continue;
                    }
                    const entry = syncOutboxNormalizeEntry(raw);
                    if (tombstones.has(entry.operationId)) continue;
                    const id = syncOutboxEntryId(entry);
                    migrated.set(id, syncOutboxMergeEntry(entry, migrated.get(id)));
                }
            }
            return [...migrated.values(), ...syncOutboxLimitTombstones(tombstones)];
        });
        syncOutboxKnownEntries = new Map(entries
            .map(entry => [syncOutboxEntryId(entry), { operationId: entry.operationId }])
            .filter(([id]) => Boolean(id)));
        return entries;
    },
    async save(entries, metadata = {}) {
        if (typeof DB === 'undefined' || typeof DB.kvUpdate !== 'function') {
            throw new Error('sync-outbox-storage-unavailable');
        }
        const nextEntries = new Map(entries
            .map(entry => [syncOutboxEntryId(entry), entry])
            .filter(([id]) => Boolean(id)));
        const removals = new Map((Array.isArray(metadata.removals) ? metadata.removals : [])
            .filter(item => item && typeof item.id === 'string' && typeof item.operationId === 'string')
            .map(item => [item.id, item.operationId]));
        const replacements = new Map((Array.isArray(metadata.replacements) ? metadata.replacements : [])
            .filter(item => item && typeof item.id === 'string' && typeof item.observedOperationId === 'string')
            .map(item => [item.id, item.observedOperationId]));
        let supersededIds = [];
        const persistedEntries = await DB.kvUpdate(SYNC_OUTBOX_KV_KEY, saved => {
            const merged = new Map();
            const superseded = new Set();
            const tombstones = syncOutboxReadTombstones(saved);
            if (Array.isArray(saved)) {
                for (const entry of saved) {
                    const id = syncOutboxEntryId(entry);
                    if (id && !tombstones.has(entry.operationId)) merged.set(id, entry);
                }
            }
            for (const [id, operationId] of removals) {
                const stored = merged.get(id);
                if (stored && stored.operationId === operationId) merged.delete(id);
                tombstones.set(operationId, {
                    __outboxTombstone: true,
                    id,
                    operationId,
                    deletedAt: Date.now()
                });
            }
            for (const [id, operationId] of replacements) {
                const stored = merged.get(id);
                if (stored && stored.operationId === operationId) merged.delete(id);
                tombstones.set(operationId, {
                    __outboxTombstone: true,
                    id,
                    operationId,
                    deletedAt: Date.now()
                });
            }
            for (const [id, entry] of nextEntries) {
                if (tombstones.has(entry.operationId)) {
                    superseded.add(id);
                    continue;
                }
                const stored = merged.get(id);
                const known = syncOutboxKnownEntries.get(id);
                const observedOperationId = replacements.get(id);
                if (known && known.operationId === entry.operationId
                    && (!stored || stored.operationId !== known.operationId)) {
                    superseded.add(id);
                    continue;
                }
                const replacesObservedEntry = stored && observedOperationId
                    && stored.operationId === observedOperationId;
                const mergedEntry = replacesObservedEntry
                    ? (stored && stored.claim ? { ...entry, claim: stored.claim } : entry)
                    : syncOutboxMergeEntry(entry, stored);
                if (mergedEntry) merged.set(id, mergedEntry);
                if (stored && mergedEntry && stored.operationId !== mergedEntry.operationId) {
                    tombstones.set(stored.operationId, {
                        __outboxTombstone: true,
                        id,
                        operationId: stored.operationId,
                        deletedAt: Date.now()
                    });
                }
                if (!mergedEntry || mergedEntry.operationId !== entry.operationId) {
                    superseded.add(id);
                }
            }
            const result = [...merged.values(), ...syncOutboxLimitTombstones(tombstones)];
            supersededIds = [...superseded];
            return result;
        });
        syncOutboxKnownEntries = new Map(persistedEntries
            .map(entry => [syncOutboxEntryId(entry), { operationId: entry.operationId }])
            .filter(([id]) => Boolean(id)));
        return {
            persistedEntries,
            supersededIds
        };
    },
    async canProcess(entry) {
        if (typeof DB === 'undefined' || typeof DB.kvGet !== 'function') {
            throw new Error('sync-outbox-storage-unavailable');
        }
        const saved = await DB.kvGet(SYNC_OUTBOX_KV_KEY);
        if (!Array.isArray(saved)) return false;
        const stored = saved.find(item =>
            syncOutboxEntryId(item) === entry.id && item.operationId === entry.operationId);
        return stored || false;
    },
    onStateChange(status) {
        if (typeof appStateUpdate === 'function') {
            appStateUpdate({ syncOutbox: status });
        }
    }
});

function syncOutboxScheduleAutomaticFlush() {
    if (syncOutboxAutoFlushTimer !== null || typeof setTimeout !== 'function'
        || typeof navigator === 'undefined' || !navigator.onLine
        || typeof Cloud === 'undefined' || typeof Cloud.loggedIn !== 'function'
        || !Cloud.loggedIn() || Cloud.accountDeletionInProgress) return;
    syncOutboxAutoFlushTimer = setTimeout(() => {
        syncOutboxAutoFlushTimer = null;
        if (!navigator.onLine || !Cloud.loggedIn() || Cloud.accountDeletionInProgress) return;
        void syncOutboxFlush({ manual: false }).catch(error => {
            console.warn('No se pudo completar la sincronización automática; se reintentará:', error);
        });
    }, 0);
}

function syncOutboxEnqueue(item) {
    const entry = appSyncOutbox.enqueue(item);
    syncOutboxScheduleAutomaticFlush();
    return entry;
}
function syncOutboxRemove(type, key) { return appSyncOutbox.remove(type, key); }
function syncOutboxFlush(context) {
    if (typeof Cloud !== 'undefined' && Cloud.accountDeletionInProgress) return Promise.resolve(false);
    return appSyncOutbox.flush(context);
}
function syncOutboxRegisterHandler(type, handler) {
    return appSyncOutbox.registerHandler(type, async (entry, context) => {
        const claim = await syncOutboxClaim(entry, context);
        if (!claim || !claim.token) {
            if (claim && claim.retryAt) syncOutboxScheduleClaimRetry(entry, claim.retryAt);
            return false;
        }
        const token = claim.token;
        syncOutboxClearClaimRetry(entry.id);
        let renewing = false;
        let timer = null;
        let keepClaim = false;
        const stopRenewal = () => {
            if (timer !== null && typeof clearInterval === 'function') clearInterval(timer);
            timer = null;
        };
        try {
            if (typeof setInterval === 'function') {
                timer = setInterval(() => {
                    if (renewing) return;
                    renewing = true;
                    void syncOutboxUpdateClaim(
                        entry,
                        token,
                        Date.now() + SYNC_OUTBOX_CLAIM_LEASE_MS,
                        true
                    ).catch(error => {
                        console.error('No se pudo renovar la reserva del outbox:', error);
                    }).then(updated => {
                        if (!updated) stopRenewal();
                    }).finally(() => { renewing = false; });
                }, SYNC_OUTBOX_CLAIM_RENEW_MS);
            }
            const result = await handler(entry, context);
            keepClaim = result === true;
            return result;
        } finally {
            if (!keepClaim) {
                stopRenewal();
                try { await syncOutboxReleaseClaim(entry, token); }
                catch (error) {
                    console.error('No se pudo liberar la reserva del outbox:', error);
                }
            }
        }
    });
}
function syncOutboxStatus() { return appSyncOutbox.getStatus(); }

syncOutboxRegisterHandler('account-avatar', async (entry, context = {}) => {
    if (typeof syncPendingAccountAvatar !== 'function') return false;
    if (!syncOutboxMatchesActiveAccount(entry, context)) return false;
    return syncPendingAccountAvatar(context.record || null);
});

syncOutboxRegisterHandler('garage-photo', async (entry, context = {}) => {
    if (typeof syncPendingGaragePhoto !== 'function') return false;
    if (!syncOutboxMatchesActiveAccount(entry, context)) return false;
    try {
        return await syncPendingGaragePhoto(context.record || null);
    } catch (error) {
        if (typeof garageReportPhotoSyncFailure === 'function') garageReportPhotoSyncFailure(error);
        else console.warn('No se pudo sincronizar la foto de la bici:', error);
        throw error;
    }
});

syncOutboxRegisterHandler('preferences', async () => {
    if (typeof syncCloudPreferences !== 'function') return false;
    return syncCloudPreferences();
});

syncOutboxRegisterHandler('routes', async (_entry, context = {}) => {
    if (typeof syncRoutes !== 'function') return false;
    return (await syncRoutes(Boolean(context.manual))) === true;
});

syncOutboxRegisterHandler('garage-maintenance', async () => {
    if (typeof syncGarageMaintenance !== 'function') return false;
    return (await syncGarageMaintenance()) === true;
});

syncOutboxRegisterHandler('group-ranking-deletes', async () => {
    if (typeof syncPendingGroupRankingDeletes !== 'function') return false;
    return (await syncPendingGroupRankingDeletes()) === true;
});

syncOutboxRegisterHandler('group-leave', async () => {
    if (typeof syncPendingGroupLeave !== 'function') return false;
    return syncPendingGroupLeave();
});

syncOutboxRegisterHandler('group-restore', async () => {
    if (typeof restoreGroup !== 'function') return false;
    return (await restoreGroup()) === true;
});

syncOutboxRegisterHandler('shared-pois', async (_entry, context = {}) => {
    if (typeof syncSharedPois !== 'function') return false;
    return syncSharedPois(Boolean(context.manual));
});
