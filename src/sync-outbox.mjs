const DEFAULT_BASE_RETRY_MS = 2000;
const DEFAULT_MAX_RETRY_MS = 300000;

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
        type: entry.type,
        key: entry.key,
        payload: entry.payload ?? null,
        priority: entry.priority,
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

    const handlers = new Map();
    const entries = new Map();
    let loaded = false;
    let loadPromise = null;
    let activeFlush = null;
    let inFlight = false;
    let lastError = '';
    let lastSyncedAt = 0;

    function entryId(type, key) {
        return `${type}:${key}`;
    }

    function sortedEntries() {
        return [...entries.values()].sort((a, b) => {
            if (a.priority !== b.priority) return a.priority - b.priority;
            return a.createdAt - b.createdAt;
        });
    }

    function getStatus() {
        const list = sortedEntries();
        const types = {};
        for (const item of list) {
            types[item.type] = (types[item.type] || 0) + 1;
        }
        return Object.freeze({
            pendingCount: list.length,
            inFlight,
            lastError,
            lastSyncedAt,
            types: Object.freeze(types)
        });
    }

    function notify() {
        if (!onStateChange) return;
        try { onStateChange(getStatus()); }
        catch (error) { console.error('Error en suscriptor del outbox:', error); }
    }

    async function persist() {
        try {
            await save(sortedEntries().map(entry => ({ ...entry })));
        } catch (error) {
            console.warn('No se pudo guardar el outbox de sincronización:', error);
        }
    }

    async function ready() {
        if (loaded) return;
        if (!loadPromise) {
            loadPromise = (async () => {
                try {
                    const saved = await load();
                    if (Array.isArray(saved)) {
                        for (const raw of saved) {
                            if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string' || !raw.type.trim()) {
                                continue;
                            }
                            const type = raw.type.trim();
                            const key = normalizeKey(raw.key);
                            const id = entryId(type, key);
                            if (entries.has(id)) continue;
                            entries.set(id, {
                                id,
                                type,
                                key,
                                payload: raw.payload ?? null,
                                priority: normalizePriority(raw.priority),
                                createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : now(),
                                updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : now(),
                                attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
                                nextRetryAt: Number.isFinite(raw.nextRetryAt) ? raw.nextRetryAt : 0,
                                lastError: typeof raw.lastError === 'string' ? raw.lastError : ''
                            });
                        }
                    }
                } catch (error) {
                    console.warn('No se pudo cargar el outbox de sincronización:', error);
                } finally {
                    loaded = true;
                    notify();
                }
            })();
        }
        return loadPromise;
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
        const nextEntry = {
            id,
            type,
            key,
            payload: item.payload ?? null,
            priority: normalizePriority(item.priority),
            createdAt: existing ? existing.createdAt : timestamp,
            updatedAt: timestamp,
            attempts: 0,
            nextRetryAt: 0,
            lastError: ''
        };
        entries.set(id, nextEntry);
        notify();
        void persist();
        return cloneEntry(nextEntry);
    }

    function remove(type, key = 'default') {
        if (typeof type !== 'string' || !type.trim()) return false;
        const id = entryId(type.trim(), normalizeKey(key));
        const removed = entries.delete(id);
        if (removed) {
            notify();
            void persist();
        }
        return removed;
    }

    function list() {
        return Object.freeze(sortedEntries().map(cloneEntry));
    }

    async function runFlushPass(context = {}) {
        await ready();
        const force = Boolean(context.force);
        const onlyTypes = Array.isArray(context.onlyTypes) ? new Set(context.onlyTypes) : null;
        const snapshot = sortedEntries();
        let processed = 0;
        let succeeded = 0;
        let deferred = 0;
        let failed = 0;
        let changed = false;

        for (const current of snapshot) {
            if (!entries.has(current.id)) continue;
            if (onlyTypes && !onlyTypes.has(current.type)) continue;
            const currentTime = now();
            if (!force && current.nextRetryAt > currentTime) {
                deferred++;
                continue;
            }
            const handler = handlers.get(current.type);
            if (!handler) {
                deferred++;
                continue;
            }

            processed++;
            const updatedAtBefore = current.updatedAt;
            try {
                const result = await handler(cloneEntry(current), context);
                if (result === false || (result && typeof result === 'object' && result.deferred === true)) {
                    deferred++;
                    continue;
                }
                const latest = entries.get(current.id);
                if (latest && latest.updatedAt === updatedAtBefore) {
                    entries.delete(current.id);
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
                if (latest && latest.updatedAt === updatedAtBefore) {
                    const attempts = latest.attempts + 1;
                    const delay = Math.min(maxRetryMs, baseRetryMs * Math.pow(2, attempts - 1));
                    latest.attempts = attempts;
                    latest.nextRetryAt = now() + delay;
                    latest.lastError = message;
                    changed = true;
                }
            }
        }

        if (changed) {
            await persist();
        }
        return {
            processed,
            succeeded,
            deferred,
            failed,
            remaining: entries.size
        };
    }

    async function flush(context = {}) {
        if (activeFlush) {
            await activeFlush;
            if (!context.force) return {
                processed: 0,
                succeeded: 0,
                deferred: 0,
                failed: 0,
                remaining: entries.size
            };
        }
        inFlight = true;
        notify();
        activeFlush = (async () => {
            try {
                return await runFlushPass(context);
            } finally {
                inFlight = false;
                activeFlush = null;
                notify();
            }
        })();
        return activeFlush;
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
