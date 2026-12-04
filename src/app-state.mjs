export function createAppStateStore(initialState = {}) {
    if (!initialState || typeof initialState !== 'object' || Array.isArray(initialState)) {
        throw new TypeError('app-state-must-be-an-object');
    }

    let snapshot = Object.freeze({ ...initialState });
    const listeners = new Set();

    return Object.freeze({
        getSnapshot() {
            return snapshot;
        },
        update(patch) {
            if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return snapshot;
            const changed = Object.entries(patch).some(([key, value]) => !Object.is(snapshot[key], value));
            if (!changed) return snapshot;
            snapshot = Object.freeze({ ...snapshot, ...patch });
            for (const listener of [...listeners]) {
                try { listener(snapshot); }
                catch (error) { console.error('Error en suscriptor del estado de la app:', error); }
            }
            return snapshot;
        },
        subscribe(listener) {
            if (typeof listener !== 'function') throw new TypeError('app-state-listener-required');
            listeners.add(listener);
            return () => listeners.delete(listener);
        }
    });
}