'use strict';

async function clearLocalAccountDeletionData(server, uid) {
    if (!server || !uid) throw new Error('account-delete-identity-required');
    const errors = [];
    const currentSessionMatches = () => typeof Cloud === 'undefined' || !Cloud.loggedIn()
        || (Cloud.server === server && Cloud.uid === uid);
    const cleanup = async (label, operation) => {
        try {
            if (typeof operation !== 'function') throw new Error('cleanup-helper-unavailable');
            await operation();
        } catch (error) {
            console.error(`La cuenta se eliminó, pero falló la limpieza local de ${label}:`, error);
            errors.push({ label, error });
        }
    };

    await cleanup('grabación GPS y borrador', () => recordingClearDeletedAccountData(server, uid));
    await cleanup('base de datos local', async () => {
        if (typeof DB === 'undefined' || !DB) throw new Error('local-database-unavailable');
        if (!DB.db) {
            if (typeof DB.open !== 'function') throw new Error('local-database-unavailable');
            await DB.open();
        }
        if (typeof DB.deleteAccountData !== 'function') throw new Error('local-account-cleanup-unavailable');
        await DB.deleteAccountData(server, uid);
    });
    await cleanup('garaje y fotos de bicicleta', () => clearDeletedAccountGarageData(server, uid));
    await cleanup('preferencias y contactos de seguridad', () => clearDeletedAccountPreferences(server, uid));
    await cleanup('avatar local', () => clearDeletedAccountAvatar(uid, server));
    await cleanup('estado del grupo y ubicación pendiente', () => clearDeletedAccountGroupState(server, uid));
    await cleanup('localidad del perfil', () => profileClearDeletedAccountLocation(uid));
    if (currentSessionMatches()) {
        await cleanup('última posición GPS', () => gpsClearDeletedAccountLocation());
        await cleanup('zonas privadas de la comunidad', () => communityClearDeletedAccountPrivateZones());
    }
    await cleanup('contactos y configuración de seguridad', () => safetyClearDeletedAccountData(
        server,
        uid,
        { preserveGlobal: !currentSessionMatches() }
    ));
    if (currentSessionMatches()) {
        await cleanup('identificadores de sensores Bluetooth', () => sensorsClearDeletedAccountData());
    }

    if (errors.length) {
        const details = errors.map(({ label, error }) => `${label}: ${error && error.message ? error.message : String(error)}`);
        const failure = new Error(`No se pudo completar la limpieza local: ${details.join('; ')}`);
        failure.cleanupErrors = errors;
        throw failure;
    }
    return true;
}
