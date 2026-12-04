export function createAppStateStore(initialState = {}) {
    if (!initialState || typeof initialState !== 'object' || Array.isArray(initialState)) {
        throw new TypeError('app-state-must-be-an-object');
    }

    let snapshot = Object.freeze({ ...initialState });
    const listeners = new Set();
    const pendingNotifications = [];
    let notifying = false;

    function notifySubscribers() {
        if (notifying) return;
        notifying = true;
        try {
            while (pendingNotifications.length) {
                const nextSnapshot = pendingNotifications.shift();
                for (const listener of [...listeners]) {
                    try { listener(nextSnapshot); }
                    catch (error) { console.error('Error en suscriptor del estado de la app:', error); }
                }
            }
        } finally {
            notifying = false;
        }
    }

    return Object.freeze({
        getSnapshot() {
            return snapshot;
        },
        update(patch) {
            if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return snapshot;
            const keys = Reflect.ownKeys(patch).filter(key =>
                Object.prototype.propertyIsEnumerable.call(patch, key));
            const changed = keys.some(key => !Object.prototype.hasOwnProperty.call(snapshot, key)
                || !Object.is(snapshot[key], patch[key]));
            if (!changed) return snapshot;
            snapshot = Object.freeze({ ...snapshot, ...patch });
            pendingNotifications.push(snapshot);
            notifySubscribers();
            return snapshot;
        },
        subscribe(listener) {
            if (typeof listener !== 'function') throw new TypeError('app-state-listener-required');
            listeners.add(listener);
            return () => listeners.delete(listener);
        }
    });
}