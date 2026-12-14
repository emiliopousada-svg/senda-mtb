const DEFAULT_BASE_RETRY_MS = 2000;
const DEFAULT_MAX_RETRY_MS = 300000;

function secureRandomId() {
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
        throw new Error('Secure random number generation is unavailable.');
    }
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function normalizeKey(value) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    return 'default';
}

function normalizePriority(value) {
    return Number.isFinite(value) ? value : 100;
}

function cloneEntry(entry) {
    return Object.freeze({
        id: entry.id,
        operationId: entry.operationId,
        type: entry.type,
        key: entry.key,
        payload: entry.payload ?? null,
        priority: entry.priority,
        revision: entry.revision,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        attempts: entry.attempts,
        nextRetryAt: entry.nextRetryAt,
        lastError: entry.lastError
    });
}

export function createSyncOutbox(options = {}) {
    const load = typeof options.load === 'function' ? options.load : async () => [];
    const save = typeof options.save === 'function' ? options.save : async () => {};
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const baseRetryMs = Number.isFinite(options.baseRetryMs) && options.baseRetryMs > 0
        ? options.baseRetryMs
        : DEFAULT_BASE_RETRY_MS;
    const maxRetryMs = Number.isFinite(options.maxRetryMs) && options.maxRetryMs >= baseRetryMs
        ? options.maxRetryMs
        : DEFAULT_MAX_RETRY_MS;
    const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;
    const canProcess = typeof options.canProcess === 'function' ? options.canProcess : null;
    const scheduleTimeout = typeof options.setTimeout === 'function'
        ? options.setTimeout
        : typeof setTimeout === 'function' ? setTimeout : null;
    const cancelTimeout = typeof options.clearTimeout === 'function'
        ? options.clearTimeout
        : typeof clearTimeout === 'function' ? clearTimeout : null;

    const handlers = new Map();
    const entries = new Map();
    const pendingMutations = new Map();
    const pendingCompletions = new Map();
    const pendingRemovals = new Map();
    const pendingReplacements = new Map();
    const localMutationVersions = new Map();
    const instanceId = secureRandomId();
    let operationSequence = 0;
    let localMutationSequence = 0;
    let loaded = false;
    let loadPromise = null;
    let initialPersistPromise = null;
    let persistQueue = Promise.resolve();
    let activeFlush = null;
    let inFlight = false;
    let lastError = '';
    let loadError = '';
    let persistenceError = '';
    let lastSyncedAt = 0;
    let automaticRetryTimer = null;
    let automaticRetryAt = 0;
    let automaticRetryDelay = baseRetryMs;
    let backoffExpiredDuringPass = false;

    function entryId(type, key) {
        return JSON.stringify([type, key]);
    }

    function newOperationId() {
        operationSequence++;
        return `${instanceId}:${operationSequence.toString(36)}`;
    }

    function recordLocalMutation(id) {
        localMutationSequence++;
        localMutationVersions.set(id, localMutationSequence);
    }

    function recordPendingRemoval(id, operationId) {
        if (!id || !operationId) return;
        if (!pendingRemovals.has(id)) pendingRemovals.set(id, new Set());
        pendingRemovals.get(id).add(operationId);
    }

    function normalizeSavedEntry(raw) {
        const type = raw.type.trim();
        const key = normalizeKey(raw.key);
        return {
            id: entryId(type, key),
            operationId: typeof raw.operationId === 'string' && raw.operationId
                ? raw.operationId
                : newOperationId(),
            type,
            key,
            payload: raw.payload ?? null,
            priority: normalizePriority(raw.priority),
            revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
            createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : now(),
            updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : now(),
            attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
            nextRetryAt: Number.isFinite(raw.nextRetryAt) ? raw.nextRetryAt : 0,
            lastError: typeof raw.lastError === 'string' ? raw.lastError : ''
        };
    }

    function sortedEntries() {
        return [...entries.values()].sort((a, b) => {
            if (a.priority !== b.priority) return a.priority - b.priority;
            return a.createdAt - b.createdAt;
        });
    }

    function getStatus() {
        const list = sortedEntries();
        const typeCounts = new Map();
        for (const item of list) {
            typeCounts.set(item.type, (typeCounts.get(item.type) || 0) + 1);
        }
        const types = Object.fromEntries(typeCounts);
        return Object.freeze({
            pendingCount: list.length,
            inFlight,
            lastError,
            loadError,
            persistenceError,
            lastSyncedAt,
            types: Object.freeze(types)
        });
    }

    function notify() {
        if (!onStateChange) return;
        try { onStateChange(getStatus()); }
        catch (error) { console.error('Error en suscriptor del outbox:', error); }
    }

    function clearAutomaticRetry() {
        if (automaticRetryTimer === null) return;
        if (cancelTimeout) cancelTimeout(automaticRetryTimer);
        automaticRetryTimer = null;
        automaticRetryAt = 0;
    }

    function scheduleAutomaticRetry(delay) {
        if (!scheduleTimeout) return;
        const dueAt = now() + Math.max(1, delay);
        if (automaticRetryTimer !== null && dueAt >= automaticRetryAt) return;
        clearAutomaticRetry();
        automaticRetryAt = dueAt;
        automaticRetryTimer = scheduleTimeout(() => {
            automaticRetryTimer = null;
            automaticRetryAt = 0;
            void flush().catch(() => {});
        }, Math.max(0, dueAt - now()));
        if (automaticRetryTimer && typeof automaticRetryTimer.unref === 'function') {
            automaticRetryTimer.unref();
        }
    }

    function scheduleStorageRetry() {
        scheduleAutomaticRetry(automaticRetryDelay);
        automaticRetryDelay = Math.min(maxRetryMs, automaticRetryDelay * 2);
    }

    function scheduleStorageRetryConsideringEntries() {
        const retryTimes = [...entries.values()]
            .map(entry => entry.nextRetryAt)
            .filter(value => Number.isFinite(value) && value > 0)
            .sort((a, b) => a - b);
        const retryAt = retryTimes[0];
        if (!retryAt) {
            scheduleStorageRetry();
            return;
        }
        const backoffDelay = Math.max(0, retryAt - now());
        if (backoffDelay === 0) {
            scheduleAutomaticRetry(0);
            return;
        }
        const storageDelay = automaticRetryDelay;
        if (storageDelay < backoffDelay) {
            scheduleAutomaticRetry(storageDelay);
            automaticRetryDelay = Math.min(maxRetryMs, storageDelay * 2);
        } else {
            scheduleAutomaticRetry(backoffDelay);
        }
    }

    function applyPersistedState(result, entriesToSave, versionsAtSave) {
        if (!result || !Array.isArray(result.persistedEntries)
            || !Array.isArray(result.supersededIds)) return;
        const persisted = new Map();
        for (const raw of result.persistedEntries) {
            if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string' || !raw.type.trim()) continue;
            const entry = normalizeSavedEntry(raw);
            persisted.set(entry.id, entry);
        }
        const supersededIds = new Set(result.supersededIds);
        const candidateIds = new Set();
        let changed = false;
        for (const candidate of entriesToSave) {
            candidateIds.add(candidate.id);
            if (entries.get(candidate.id) !== candidate) continue;
            const stored = persisted.get(candidate.id);
            if (supersededIds.has(candidate.id)) {
                if (stored) entries.set(candidate.id, stored);
                else entries.delete(candidate.id);
                changed = true;
            } else if (stored && stored.operationId === candidate.operationId) {
                candidate.revision = stored.revision;
                candidate.createdAt = stored.createdAt;
                candidate.updatedAt = stored.updatedAt;
                candidate.attempts = stored.attempts;
                candidate.nextRetryAt = stored.nextRetryAt;
                candidate.lastError = stored.lastError;
            }
        }
        for (const [id, entry] of persisted) {
            const completedOperationId = pendingCompletions.get(id);
            const removedOperationIds = pendingRemovals.get(id);
            const mutationBeforeSave = versionsAtSave.get(id) || 0;
            const mutationNow = localMutationVersions.get(id) || 0;
            if (!candidateIds.has(id) && !entries.has(id)
                && completedOperationId !== entry.operationId
                && !(removedOperationIds && removedOperationIds.has(entry.operationId))
                && mutationNow === mutationBeforeSave) {
                entries.set(id, entry);
                changed = true;
            }
        }
        if (changed) notify();
    }

    async function persist(entriesToSave = sortedEntries()) {
        const versionsAtSave = new Map(localMutationVersions);
        const completionsAtSave = new Map(pendingCompletions);
        const removalsAtSave = new Map([...pendingRemovals]
            .map(([id, operationIds]) => [id, new Set(operationIds)]));
        const replacementsAtSave = new Map(pendingReplacements);
        const entriesForSave = entriesToSave.filter(entry =>
            pendingCompletions.get(entry.id) !== entry.operationId);
        const snapshot = entriesForSave.map(entry => ({ ...entry }));
        const metadata = {
            removals: [...removalsAtSave].flatMap(([id, operationIds]) =>
                [...operationIds].map(operationId => ({ id, operationId }))),
            replacements: [...replacementsAtSave].map(([id, observedOperationId]) => ({
                id,
                observedOperationId
            }))
        };
        const operation = persistQueue.catch(() => {}).then(() => save(snapshot, metadata));
        persistQueue = operation;
        let result;
        try {
            result = await operation;
        } catch (error) {
            persistenceError = error && error.message ? error.message : String(error || 'outbox-save-failed');
            notify();
            console.error('No se pudo guardar el outbox de sincronización:', error);
            throw error;
        }
        applyPersistedState(result, entriesForSave, versionsAtSave);
        const persistedById = result && Array.isArray(result.persistedEntries)
            ? new Map(result.persistedEntries.filter(raw => raw && typeof raw.type === 'string')
                .map(raw => [entryId(raw.type, normalizeKey(raw.key)), raw]))
            : null;
        for (const [id, operationId] of completionsAtSave) {
            if (pendingCompletions.get(id) !== operationId) continue;
            const stored = persistedById && persistedById.get(id);
            if (!stored || stored.operationId !== operationId) pendingCompletions.delete(id);
        }
        for (const [id, operationIds] of removalsAtSave) {
            const currentRemovals = pendingRemovals.get(id);
            if (!currentRemovals) continue;
            const stored = persistedById && persistedById.get(id);
            for (const operationId of operationIds) {
                if (!currentRemovals.has(operationId)) continue;
                if (!stored || stored.operationId !== operationId) currentRemovals.delete(operationId);
            }
            if (!currentRemovals.size) pendingRemovals.delete(id);
        }
        const savedOperationIds = new Map(snapshot.map(entry => [entry.id, entry.operationId]));
        const supersededIds = new Set(result && Array.isArray(result.supersededIds)
            ? result.supersededIds
            : []);
        for (const [id, observedOperationId] of replacementsAtSave) {
            if (pendingReplacements.get(id) !== observedOperationId) continue;
            const submittedOperationId = savedOperationIds.get(id);
            const current = entries.get(id);
            if (supersededIds.has(id)
                || (submittedOperationId && current
                    && current.operationId === submittedOperationId)) {
                pendingReplacements.delete(id);
            }
        }
        for (const id of [...localMutationVersions.keys()]) {
            if (!pendingMutations.has(id)
                && !pendingCompletions.has(id)
                && !pendingRemovals.has(id)
                && !pendingReplacements.has(id)) {
                localMutationVersions.delete(id);
            }
        }
        if (persistenceError) {
            persistenceError = '';
            notify();
        }
        return result;
    }

    function persistInBackground() {
        if (!loaded) {
            void ready().catch(() => { scheduleStorageRetry(); });
            return;
        }
        void persist().catch(() => { scheduleStorageRetry(); });
    }

    async function ready() {
        if (!loaded && !loadPromise) {
            loadPromise = Promise.resolve().then(() => load()).then(saved => {
                loadError = '';
                if (Array.isArray(saved)) {
                    for (const raw of saved) {
                        if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string' || !raw.type.trim()) {
                            continue;
                        }
                        const loadedEntry = normalizeSavedEntry(raw);
                        if (entries.has(loadedEntry.id) && !pendingMutations.has(loadedEntry.id)) continue;
                        entries.set(loadedEntry.id, loadedEntry);
                    }
                }
                for (const [id, mutation] of pendingMutations) {
                    if (mutation === null) {
                        const existing = entries.get(id);
                        if (existing) recordPendingRemoval(id, existing.operationId);
                        entries.delete(id);
                    }
                    else {
                        const existing = entries.get(id);
                        if (existing && existing !== mutation) {
                            pendingReplacements.set(id, existing.operationId);
                            mutation.revision = Math.max(mutation.revision, existing.revision + 1);
                            mutation.createdAt = existing.createdAt;
                        }
                        entries.set(id, mutation);
                    }
                }
                loaded = true;
                notify();
            }).catch(error => {
                if (!loaded) loadPromise = null;
                loadError = error && error.message ? error.message : String(error || 'outbox-load-failed');
                notify();
                console.error('No se pudo cargar el outbox de sincronización:', error);
                throw error;
            });
        }
        if (!loaded) await loadPromise;

        while (pendingMutations.size) {
            if (!initialPersistPromise) {
                const mutations = new Map(pendingMutations);
                const snapshot = sortedEntries();
                initialPersistPromise = persist(snapshot).then(() => {
                    for (const [id, mutation] of mutations) {
                        if (pendingMutations.get(id) === mutation) pendingMutations.delete(id);
                    }
                }).finally(() => {
                    initialPersistPromise = null;
                });
            }
            await initialPersistPromise;
        }
    }

    function registerHandler(type, handler) {
        if (typeof type !== 'string' || !type.trim()) {
            throw new TypeError('sync-outbox-type-required');
        }
        if (typeof handler !== 'function') {
            throw new TypeError('sync-outbox-handler-required');
        }
        handlers.set(type.trim(), handler);
    }

    function enqueue(item) {
        if (!item || typeof item !== 'object' || typeof item.type !== 'string' || !item.type.trim()) {
            throw new TypeError('sync-outbox-item-type-required');
        }
        const type = item.type.trim();
        const key = normalizeKey(item.key);
        const id = entryId(type, key);
        const timestamp = now();
        const existing = entries.get(id);
        if (existing && !pendingReplacements.has(id)) {
            pendingReplacements.set(id, existing.operationId);
        }
        const nextEntry = {
            id,
            operationId: newOperationId(),
            type,
            key,
            payload: item.payload ?? null,
            priority: normalizePriority(item.priority),
            revision: existing ? existing.revision + 1 : 1,
            createdAt: existing ? existing.createdAt : timestamp,
            updatedAt: timestamp,
            attempts: 0,
            nextRetryAt: 0,
            lastError: ''
        };
        recordLocalMutation(id);
        entries.set(id, nextEntry);
        if (!loaded) pendingMutations.set(id, nextEntry);
        notify();
        persistInBackground();
        return cloneEntry(nextEntry);
    }

    function remove(type, key = 'default') {
        if (typeof type !== 'string' || !type.trim()) return false;
        const id = entryId(type.trim(), normalizeKey(key));
        if (!loaded) {
            recordLocalMutation(id);
            const existing = entries.get(id);
            if (existing) recordPendingRemoval(id, existing.operationId);
            entries.delete(id);
            pendingMutations.set(id, null);
            notify();
            persistInBackground();
            return true;
        }
        const existing = entries.get(id);
        const removed = entries.delete(id);
        if (removed) {
            recordLocalMutation(id);
            recordPendingRemoval(id, existing.operationId);
            notify();
            persistInBackground();
        }
        return removed;
    }

    function list() {
        return Object.freeze(sortedEntries().map(cloneEntry));
    }

    async function runFlushPass(context = {}) {
        await ready();
        backoffExpiredDuringPass = false;
        const force = Boolean(context.force);
        const onlyTypes = Array.isArray(context.onlyTypes) ? new Set(context.onlyTypes) : null;
        const initialSnapshot = sortedEntries();
        const persistedState = await persist(initialSnapshot);
        const persistedById = persistedState && Array.isArray(persistedState.persistedEntries)
            ? new Map(persistedState.persistedEntries
                .filter(raw => raw && typeof raw === 'object'
                    && typeof raw.type === 'string' && raw.type.trim())
                .map(raw => [
                    entryId(raw.type.trim(), normalizeKey(raw.key)),
                    normalizeSavedEntry(raw)
                ]))
            : null;
        const snapshot = sortedEntries().filter(current => {
            const stored = persistedById && persistedById.get(current.id);
            if (persistedById) {
                return stored && stored.operationId === current.operationId;
            }
            return initialSnapshot.includes(current);
        });
        let processed = 0;
        let succeeded = 0;
        let deferred = 0;
        let failed = 0;
        let changed = false;
        const backoffDeferredIds = new Set();

        for (const current of snapshot) {
            if (entries.get(current.id) !== current) continue;
            if (onlyTypes && !onlyTypes.has(current.type)) continue;
            if (canProcess) {
                let persistedEntry;
                try {
                    persistedEntry = await canProcess(cloneEntry(current), context);
                } catch (error) {
                    if (changed) {
                        try { await persist(); }
                        catch (_persistError) {}
                    }
                    throw error;
                }
                if (!persistedEntry
                    || persistedEntry.operationId !== current.operationId
                    || entries.get(current.id) !== current) {
                    if (entries.get(current.id) === current) await persist();
                    deferred++;
                    continue;
                }
                if (Number.isFinite(persistedEntry.nextRetryAt)) {
                    current.attempts = Math.max(current.attempts, persistedEntry.attempts || 0);
                    current.nextRetryAt = Math.max(current.nextRetryAt, persistedEntry.nextRetryAt);
                    if (persistedEntry.lastError) current.lastError = persistedEntry.lastError;
                }
            }
            const currentTime = now();
            if (!force && current.nextRetryAt > currentTime) {
                backoffDeferredIds.add(current.id);
                deferred++;
                continue;
            }
            const handler = handlers.get(current.type);
            if (!handler) {
                deferred++;
                continue;
            }

            processed++;
            try {
                const result = await handler(cloneEntry(current), context);
                if (result !== true) {
                    deferred++;
                    continue;
                }
                const latest = entries.get(current.id);
                if (latest === current) {
                    entries.delete(current.id);
                    pendingCompletions.set(latest.id, latest.operationId);
                    recordPendingRemoval(latest.id, latest.operationId);
                    changed = true;
                }
                succeeded++;
                lastError = '';
                lastSyncedAt = now();
            } catch (error) {
                failed++;
                const message = error && error.message ? error.message : String(error || 'sync-failed');
                lastError = message;
                const latest = entries.get(current.id);
                if (latest === current) {
                    const attempts = latest.attempts + 1;
                    const delay = Math.min(maxRetryMs, baseRetryMs * Math.pow(2, attempts - 1));
                    latest.attempts = attempts;
                    latest.nextRetryAt = now() + delay;
                    latest.lastError = message;
                    changed = true;
                }
            }
        }

        if (changed) await persist();
        backoffExpiredDuringPass = [...backoffDeferredIds].some(id => {
            const entry = entries.get(id);
            return entry && entry.nextRetryAt > 0 && entry.nextRetryAt <= now();
        });
        return {
            processed,
            succeeded,
            deferred,
            failed,
            remaining: entries.size
        };
    }

    async function flush(context = {}) {
        while (activeFlush) {
            try { await activeFlush; }
            catch (_error) { /* The active caller handles that pass's rejection. */ }
        }
        clearAutomaticRetry();
        inFlight = true;
        let currentFlush;
        currentFlush = Promise.resolve().then(() => runFlushPass(context)).then(result => {
            const retryTimes = [...entries.values()]
                .map(entry => entry.nextRetryAt)
                .filter(value => Number.isFinite(value) && value > 0)
                .sort((a, b) => a - b);
            const retryAt = retryTimes[0];
            if (backoffExpiredDuringPass) scheduleAutomaticRetry(0);
            else if (retryAt && retryAt <= now()) scheduleAutomaticRetry(0);
            else if (retryAt) {
                const backoffDelay = retryAt - now();
                const storageDelay = persistenceError ? automaticRetryDelay : null;
                if (storageDelay !== null && storageDelay < backoffDelay) {
                    scheduleAutomaticRetry(storageDelay);
                    automaticRetryDelay = Math.min(maxRetryMs, storageDelay * 2);
                } else {
                    scheduleAutomaticRetry(backoffDelay);
                }
            } else if (result.failed || persistenceError) scheduleStorageRetry();
            else {
                automaticRetryDelay = baseRetryMs;
                clearAutomaticRetry();
            }
            return result;
        }, error => {
            scheduleStorageRetryConsideringEntries();
            throw error;
        }).finally(() => {
            inFlight = false;
            if (activeFlush === currentFlush) activeFlush = null;
            notify();
        });
        activeFlush = currentFlush;
        notify();
        return currentFlush;
    }

    return Object.freeze({
        ready,
        registerHandler,
        enqueue,
        remove,
        list,
        getStatus,
        flush
    });
}
