'use strict';

const SYNC_OUTBOX_KV_KEY = 'syncOutbox';

const appSyncOutbox = MTBSyncOutbox.createSyncOutbox({
    async load() {
        if (typeof DB === 'undefined' || typeof DB.kvGet !== 'function') return [];
        const saved = await DB.kvGet(SYNC_OUTBOX_KV_KEY);
        return Array.isArray(saved) ? saved : [];
    },
    async save(entries) {
        if (typeof DB === 'undefined' || typeof DB.kvSet !== 'function') return;
        await DB.kvSet(SYNC_OUTBOX_KV_KEY, entries);
    },
    onStateChange(status) {
        if (typeof appStateUpdate === 'function') {
            appStateUpdate({ syncOutbox: status });
        }
    }
});

function syncOutboxEnqueue(item) { return appSyncOutbox.enqueue(item); }
function syncOutboxRemove(type, key) { return appSyncOutbox.remove(type, key); }
function syncOutboxFlush(context) { return appSyncOutbox.flush(context); }
function syncOutboxRegisterHandler(type, handler) { return appSyncOutbox.registerHandler(type, handler); }
function syncOutboxStatus() { return appSyncOutbox.getStatus(); }

syncOutboxRegisterHandler('account-avatar', async (_entry, context = {}) => {
    if (typeof syncPendingAccountAvatar !== 'function') return false;
    return syncPendingAccountAvatar(context.record || null);
});

syncOutboxRegisterHandler('garage-photo', async (_entry, context = {}) => {
    if (typeof syncPendingGaragePhoto !== 'function') return false;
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
    await syncRoutes(Boolean(context.manual));
    return true;
});

syncOutboxRegisterHandler('garage-maintenance', async () => {
    if (typeof syncGarageMaintenance !== 'function') return false;
    await syncGarageMaintenance();
    return true;
});

syncOutboxRegisterHandler('group-ranking-deletes', async () => {
    if (typeof syncPendingGroupRankingDeletes !== 'function') return false;
    await syncPendingGroupRankingDeletes();
    return true;
});

syncOutboxRegisterHandler('group-leave', async () => {
    if (typeof syncPendingGroupLeave !== 'function') return false;
    return syncPendingGroupLeave();
});

syncOutboxRegisterHandler('group-restore', async () => {
    if (typeof restoreGroup !== 'function') return false;
    await restoreGroup();
    return true;
});

syncOutboxRegisterHandler('shared-pois', async (_entry, context = {}) => {
    if (typeof syncSharedPois !== 'function') return false;
    return syncSharedPois(Boolean(context.manual));
});
