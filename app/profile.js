'use strict';

const PROFILE_LOCATION_KEY = 'mtb_pro_profile_location';
const PROFILE_LOCATION_OWNER_KEY = 'mtb_pro_profile_location_owner';
const PROFILE_LOCATION_USER_PREFIX = 'mtb_pro_profile_location_user_';
const PROFILE_LOCATION_PENDING_PREFIX = 'mtb_pro_profile_location_pending_';
const PROFILE_SETUP_COMPLETE_KEY = 'mtb_pro_profile_setup_complete';
let profileLocationSyncPromise = null;
let profileLocationSyncUid = '';

function profileNormalizeLocation(value) {
    return String(value || '').trim().slice(0, 80);
}

function profileCurrentUid() {
    return typeof Cloud !== 'undefined' && Cloud.uid
        && (!Cloud.loggedIn || Cloud.loggedIn())
        ? String(Cloud.uid)
        : '';
}

function profileLocationUserKey(uid) {
    return `${PROFILE_LOCATION_USER_PREFIX}${encodeURIComponent(uid)}`;
}

function profileLocationPendingKey(uid) {
    return `${PROFILE_LOCATION_PENDING_PREFIX}${encodeURIComponent(uid)}`;
}

function profileStoreCurrentLocation(location) {
    if (location) localStorage.setItem(PROFILE_LOCATION_KEY, location);
    else localStorage.removeItem(PROFILE_LOCATION_KEY);
}

function profileStoreAccountLocation(uid, location) {
    if (location) localStorage.setItem(profileLocationUserKey(uid), location);
    else localStorage.removeItem(profileLocationUserKey(uid));
    profileStoreCurrentLocation(location);
    localStorage.setItem(PROFILE_LOCATION_OWNER_KEY, uid);
}

function profileClearDeletedAccountLocation(uid) {
    if (!uid) throw new Error('account-delete-identity-required');
    const owner = localStorage.getItem(PROFILE_LOCATION_OWNER_KEY) || '';
    localStorage.removeItem(profileLocationUserKey(uid));
    localStorage.removeItem(profileLocationPendingKey(uid));
    if (!owner || owner === uid) {
        localStorage.removeItem(PROFILE_LOCATION_KEY);
        localStorage.removeItem(PROFILE_LOCATION_OWNER_KEY);
    }
    if (profileCurrentUid() === uid) {
        profileDisplayLocation('');
        profileSetLocationNote('La localidad asociada a esta cuenta se ha eliminado.');
    }
    return true;
}

function profileSetPendingAccountLocation(uid, location) {
    const safeUid = String(uid || '');
    const normalized = profileNormalizeLocation(location);
    if (!safeUid || !normalized) return;
    localStorage.setItem(profileLocationPendingKey(safeUid), normalized);
}

function profileDisplayLocation(location) {
    profileSetText('profile-location', location || 'Añade tu localidad habitual');
    const input = document.getElementById('profile-location-input');
    if (input && document.activeElement !== input) input.value = location;
}

function profileSetLocationNote(message) {
    const note = document.getElementById('profile-editor-note');
    if (note) note.textContent = message;
}

function profileApplyCompetitionCategories(record) {
    if (!record) return;
    const bikeCategory = document.getElementById('profile-bike-category');
    const skillLevel = document.getElementById('profile-skill-level');
    if (bikeCategory && document.activeElement !== bikeCategory) {
        bikeCategory.value = ['mtb', 'e_mtb'].includes(record.bikeCategory) ? record.bikeCategory : '';
    }
    if (skillLevel && document.activeElement !== skillLevel) {
        skillLevel.value = ['beginner', 'intermediate', 'advanced'].includes(record.skillLevel)
            ? record.skillLevel : '';
    }
}

function profileOpenEditorOnFirstVisit() {
    if (typeof document === 'undefined') return false;
    if (!document.getElementById('profile-location-input')
        || localStorage.getItem(PROFILE_SETUP_COMPLETE_KEY) === 'true'
        || profileNormalizeLocation(localStorage.getItem(PROFILE_LOCATION_KEY))) return false;

    const accountDetails = document.getElementById('profile-account-details');
    if (accountDetails) accountDetails.open = true;
    return true;
}

async function profileSyncPendingLocation(uid) {
    if (!uid || !navigator.onLine || profileCurrentUid() !== uid) return null;
    const server = Cloud.server;
    const authGeneration = Cloud.authGeneration;
    const isCurrent = () => profileCurrentUid() === uid
        && Cloud.server === server && Cloud.authGeneration === authGeneration;
    const pendingKey = profileLocationPendingKey(uid);
    while (true) {
        if (!isCurrent()) return null;
        if (profileLocationSyncPromise && profileLocationSyncUid === uid) {
            await profileLocationSyncPromise;
            if (!isCurrent()) return null;
            continue;
        }
        const pending = localStorage.getItem(pendingKey);
        if (pending === null) return null;

        profileLocationSyncUid = uid;
        const sync = (async () => {
        const location = profileNormalizeLocation(pending);
        const updated = await cloudApi(
            `/api/collections/users/records/${encodeURIComponent(uid)}`,
            'PATCH',
            { homeLocation: location },
            { server }
        );
        if (!isCurrent() || localStorage.getItem(pendingKey) !== pending) return null;
        if (!updated || typeof updated !== 'object'
            || !Object.prototype.hasOwnProperty.call(updated, 'homeLocation')
            || profileNormalizeLocation(updated.homeLocation) !== location) {
            throw new Error('El servidor no confirmó la localidad del perfil.');
        }
        if (!isCurrent() || localStorage.getItem(pendingKey) !== pending) return null;
        profileStoreAccountLocation(uid, location);
        localStorage.removeItem(pendingKey);
        if (typeof Cloud.setSession === 'function') {
            await Cloud.setSession({ ...updated, groupCode: Cloud.groupCode });
        }
        profileDisplayLocation(location);
        profileSetLocationNote('Localidad sincronizada con tu cuenta; no se publica automáticamente.');
        return updated;
        })();
        profileLocationSyncPromise = sync;
        try {
            const updated = await sync;
            if (updated) return updated;
        } finally {
            if (profileLocationSyncPromise === sync) {
                profileLocationSyncPromise = null;
                profileLocationSyncUid = '';
            }
        }
    }
}

function profileStartLocationSync(uid) {
    profileSyncPendingLocation(uid).then(updated => {
        if (updated) toast('Localidad habitual guardada en tu cuenta.');
    }).catch(error => {
        console.warn('La localidad del perfil sigue pendiente de sincronización:', error);
        profileSetLocationNote(`No se pudo sincronizar; queda pendiente: ${error.message}`);
        toast('La localidad sigue guardada en este dispositivo y se reintentará al conectar.');
    });
}

function profileApplyAccountLocation(record) {
    profileApplyCompetitionCategories(record);
    const uid = profileCurrentUid();
    if (!uid || !record) return;
    try {
        const pending = localStorage.getItem(profileLocationPendingKey(uid));
        if (pending !== null) {
            const pendingLocation = profileNormalizeLocation(pending);
            profileStoreCurrentLocation(pendingLocation);
            localStorage.setItem(PROFILE_LOCATION_OWNER_KEY, uid);
            profileDisplayLocation(pendingLocation);
            profileSetLocationNote('Localidad guardada en este dispositivo; sincronizando con tu cuenta.');
            if (navigator.onLine) profileStartLocationSync(uid);
            return;
        }

        const hasRemoteLocation = Object.prototype.hasOwnProperty.call(record, 'homeLocation');
        const remoteLocation = hasRemoteLocation ? profileNormalizeLocation(record.homeLocation) : '';
        if (remoteLocation) {
            profileStoreAccountLocation(uid, remoteLocation);
            profileDisplayLocation(remoteLocation);
            profileSetLocationNote('Localidad guardada en tu cuenta; no se publica automáticamente.');
            return;
        }

        const owner = localStorage.getItem(PROFILE_LOCATION_OWNER_KEY) || '';
        const localLocation = profileNormalizeLocation(localStorage.getItem(PROFILE_LOCATION_KEY));
        const accountLocation = localStorage.getItem(profileLocationUserKey(uid));
        if (hasRemoteLocation && (owner === uid || accountLocation !== null)) {
            profileStoreAccountLocation(uid, '');
            profileDisplayLocation('');
            profileSetLocationNote('Se guarda en tu cuenta al guardar; no se publica automáticamente.');
            return;
        }
        if (!hasRemoteLocation && accountLocation !== null) {
            const cached = profileNormalizeLocation(accountLocation);
            profileStoreAccountLocation(uid, cached);
            profileDisplayLocation(cached);
            profileSetLocationNote('Localidad guardada en tu cuenta; no se publica automáticamente.');
            return;
        }
        if ((!owner || owner === uid) && localLocation) {
            localStorage.setItem(profileLocationPendingKey(uid), localLocation);
            profileDisplayLocation(localLocation);
            profileSetLocationNote('Asociando a tu cuenta la localidad que ya estaba guardada en este dispositivo.');
            if (navigator.onLine) profileStartLocationSync(uid);
            return;
        }

        profileStoreAccountLocation(uid, '');
        profileDisplayLocation('');
        profileSetLocationNote('Se guarda en tu cuenta al guardar; no se publica automáticamente.');
    } catch (error) {
        console.warn('No se pudo cargar la localidad de la cuenta:', error);
        profileSetLocationNote('No se pudo cargar la localidad de la cuenta.');
    }
}

function profileBuildBadges(summary = {}) {
    const rideCount = Number(summary.rideCount) || 0;
    const distanceKm = Number(summary.distanceKm) || 0;
    const ascentM = Number(summary.ascentM) || 0;
    const hasAscent = Number(summary.ascentSampleCount) > 0;
    const badges = [];
    if (rideCount >= 1) badges.push({ id: 'first-ride', icon: '🚵', title: 'Primera ruta', detail: 'Primera salida registrada' });
    if (distanceKm >= 100) badges.push({ id: 'distance-100', icon: '↗', title: '100 km', detail: 'Distancia acumulada' });
    if (distanceKm >= 1000) badges.push({ id: 'distance-1000', icon: '✦', title: '1.000 km', detail: 'Distancia acumulada' });
    if (hasAscent && ascentM >= 10000) badges.push({ id: 'ascent-10000', icon: '▲', title: '10.000 m+', detail: 'Desnivel positivo' });
    return badges;
}

function profileFormatDuration(seconds) {
    const totalMinutes = Math.floor(Math.max(0, Number(seconds) || 0) / 60);
    return `${Math.floor(totalMinutes / 60)} h ${totalMinutes % 60} min`;
}

function profileReadPerformance(storage) {
    const age = Number(storage.getItem('mtb_pro_stats_age'));
    const ftp = Number(storage.getItem('mtb_pro_stats_ftp'));
    const validAge = Number.isFinite(age) && age >= 10 && age <= 100;
    const validFtp = Number.isFinite(ftp) && ftp >= 50 && ftp <= 800;
    return {
        heartRateMax: validAge ? 220 - age : null,
        ftp: validFtp ? ftp : null
    };
}

function profileSetText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
}

function profileSafeImageSource(value) {
    const source = String(value || '');
    const defaultAvatar = typeof accountAvatarDefaultUrl === 'function' ? accountAvatarDefaultUrl() : 'icon-512.png';
    return source === defaultAvatar || /^data:image\/(?:jpeg|png|webp);base64,/i.test(source) ? source : '';
}

function profileRender() {
    if (typeof document === 'undefined') return null;

    const nickname = typeof Cloud !== 'undefined'
        ? Cloud.nickname
        : localStorage.getItem('mtb_pro_nickname');
    profileSetText('profile-name', String(nickname || '').trim() || 'Biker');
    profileUpdateAccountStatus();

    const avatar = profileSafeImageSource(typeof getAccountAvatarUrl === 'function' ? getAccountAvatarUrl() : '');
    const avatarImage = document.getElementById('profile-avatar-image');
    const avatarPlaceholder = document.getElementById('profile-avatar-placeholder');
    if (avatarImage && avatarPlaceholder) {
        avatarImage.hidden = !avatar;
        avatarPlaceholder.hidden = Boolean(avatar);
        if (avatar) avatarImage.src = avatar;
        else avatarImage.removeAttribute('src');
    }

    const location = profileNormalizeLocation(localStorage.getItem(PROFILE_LOCATION_KEY));
    profileDisplayLocation(location);

    const routes = Array.isArray(savedRoutes) ? savedRoutes : [];
    const rides = statsRangeRides('all', routes);
    const summary = statsAggregate(rides.map(statsAnalyzeRoute));
    profileSetText('profile-total-distance', `${summary.distanceKm.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`);
    profileSetText('profile-total-ascent', summary.ascentSampleCount ? `+${Math.round(summary.ascentM).toLocaleString('es-ES')} m` : '—');
    profileSetText('profile-total-time', profileFormatDuration(summary.movingTimeSec));
    profileSetText('profile-ride-count', `${summary.rideCount} ${summary.rideCount === 1 ? 'salida' : 'salidas'} registradas`);

    const bikeState = typeof garageFleet !== 'undefined' && garageFleet
        ? garageFleet.bikes.find(bike => bike.id === 'default') || garageFleet.bikes[0] || null
        : typeof garageState === 'undefined' ? null : garageState;
    const bikeRoutes = bikeState && typeof garageRoutesForBike === 'function'
        ? garageRoutesForBike(routes, bikeState.id,
            localStorage.getItem('mtb_pro_garage_account_owner'),
            localStorage.getItem('mtb_pro_garage_legacy_owner'))
        : routes;
    const bikeSummary = bikeState && typeof garageSummary === 'function'
        ? garageSummary(bikeState, bikeRoutes)
        : { totalKm: 0 };
    const bikeName = bikeState && bikeState.bikeName ? bikeState.bikeName : 'Añade tu bicicleta en Garaje';
    const bikePhoto = profileSafeImageSource(
        bikeState && typeof GARAGE_PHOTO_KEY !== 'undefined' ? localStorage.getItem(GARAGE_PHOTO_KEY) : ''
    );
    const bikeImage = document.getElementById('profile-bike-image');
    const bikePlaceholder = document.getElementById('profile-bike-placeholder');
    if (bikeImage && bikePlaceholder) {
        bikeImage.hidden = !bikePhoto;
        bikePlaceholder.hidden = Boolean(bikePhoto);
        if (bikePhoto) bikeImage.src = bikePhoto;
        else bikeImage.removeAttribute('src');
    }
    profileSetText('profile-bike-name', bikeName);
    profileSetText('profile-bike-distance', `${garageFormatKm(bikeSummary.totalKm)} km`);

    const badges = profileBuildBadges(summary);
    const badgeList = document.getElementById('profile-achievements');
    if (badgeList) {
        badgeList.replaceChildren(...badges.map(badge => {
            const item = document.createElement('article');
            item.className = 'profile-badge';
            item.dataset.badge = badge.id;
            const icon = document.createElement('span');
            icon.className = 'profile-badge-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = badge.icon;
            const copy = document.createElement('span');
            copy.className = 'profile-badge-copy';
            const title = document.createElement('strong');
            title.textContent = badge.title;
            const detail = document.createElement('small');
            detail.textContent = badge.detail;
            copy.append(title, detail);
            item.append(icon, copy);
            return item;
        }));
    }
    profileSetText('profile-achievement-count', String(badges.length));
    const emptyAchievements = document.getElementById('profile-achievements-empty');
    if (emptyAchievements) emptyAchievements.hidden = badges.length > 0;

    return summary;
}

function profileUpdateAccountStatus() {
    const status = document.getElementById('profile-account-status');
    if (!status) return;
    if (typeof Cloud !== 'undefined' && typeof Cloud.loggedIn === 'function' && Cloud.loggedIn()) {
        const failures = Number(Cloud.getSessionValue('mtb_pro_sync_failures') || 0);
        const outbox = typeof syncOutboxStatus === 'function' ? syncOutboxStatus() : null;
        if (outbox && outbox.inFlight) {
            status.textContent = 'Sincronizando automáticamente…';
        } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
            status.textContent = 'Conectada · se sincronizará al recuperar conexión';
        } else if (failures || (outbox && (outbox.pendingCount > 0 || outbox.lastError))) {
            status.textContent = 'Conectada · sincronización automática pendiente';
        } else {
            status.textContent = 'Conectada · sincronización automática activa';
        }
    } else {
        status.textContent = 'Sin sesión';
    }
}

function profileOpenGarage() {
    if (typeof goToPage === 'function') goToPage(7);
    if (typeof loadAppDomain !== 'function') {
        console.error('No se pudo abrir el garaje: el dominio de herramientas no está disponible.');
        return;
    }
    void loadAppDomain('tools').then(() => {
        if (typeof currentPage === 'undefined' || currentPage === 7) {
            if (typeof garageOpenWorkspace === 'function') garageOpenWorkspace();
            else console.error('No se pudo abrir el garaje: falta su espacio de trabajo.');
        }
    }).catch(error => {
        console.error('No se pudo cargar el garaje:', error);
        toast('No se pudo abrir el garaje. Comprueba la conexión e inténtalo de nuevo.');
    });
}

function profileBindUI() {
    const editor = document.getElementById('profile-editor');
    const locationInput = document.getElementById('profile-location-input');

    editor?.addEventListener('submit', async event => {
        event.preventDefault();
        const location = profileNormalizeLocation(locationInput ? locationInput.value : '');
        const uid = profileCurrentUid();
        try {
            profileStoreCurrentLocation(location);
            localStorage.setItem(PROFILE_SETUP_COMPLETE_KEY, 'true');
            if (uid) {
                localStorage.setItem(profileLocationUserKey(uid), location);
                localStorage.setItem(PROFILE_LOCATION_OWNER_KEY, uid);
                localStorage.setItem(profileLocationPendingKey(uid), location);
            } else {
                localStorage.setItem(PROFILE_LOCATION_OWNER_KEY, '');
            }
        } catch (error) {
            console.warn('No se pudo guardar la localidad del perfil:', error);
            toast('No se pudo guardar la ubicación en este dispositivo.');
            return;
        }
        profileRender();
        if (!uid) {
            profileSetLocationNote('Guardada en este dispositivo. Inicia sesión para asociarla a tu cuenta; no se publica.');
            toast('Localidad guardada en este dispositivo.');
            return;
        }
        if (!navigator.onLine) {
            profileSetLocationNote('Guardada en este dispositivo; se sincronizará cuando vuelva la conexión.');
            toast('Localidad guardada en este dispositivo; pendiente de sincronización.');
            return;
        }
        const saveButton = editor.querySelector('button[type="submit"]');
        if (saveButton) saveButton.disabled = true;
        try {
            await profileSyncPendingLocation(uid);
            toast('Localidad habitual guardada en tu cuenta.');
        } catch (error) {
            console.warn('La localidad se guardó localmente, pero no se pudo sincronizar:', error);
            profileSetLocationNote(`No se pudo sincronizar; queda pendiente: ${error.message}`);
            toast('La localidad sigue guardada en este dispositivo y se reintentará al conectar.');
        } finally {
            if (saveButton) saveButton.disabled = false;
        }
    });

    document.getElementById('profile-competition-editor')?.addEventListener('submit', async event => {
        event.preventDefault();
        const status = document.getElementById('profile-competition-note');
        const uid = profileCurrentUid();
        if (!uid) {
            status.textContent = 'Inicia sesión para guardar las categorías de competición.';
            toast('Inicia sesión para guardar tus categorías.');
            return;
        }
        if (!navigator.onLine) {
            status.textContent = 'Conéctate a internet para guardar las categorías en tu cuenta.';
            toast('Necesitas conexión para guardar tus categorías.');
            return;
        }
        const bikeCategory = document.getElementById('profile-bike-category').value;
        const skillLevel = document.getElementById('profile-skill-level').value;
        if (bikeCategory && !['mtb', 'e_mtb'].includes(bikeCategory)) {
            status.textContent = 'El tipo de bicicleta seleccionado no es válido.';
            return;
        }
        if (skillLevel && !['beginner', 'intermediate', 'advanced'].includes(skillLevel)) {
            status.textContent = 'El nivel seleccionado no es válido.';
            return;
        }
        const button = event.currentTarget.querySelector('button[type="submit"]');
        const server = Cloud.server;
        const authGeneration = Cloud.authGeneration;
        const isCurrent = () => profileCurrentUid() === uid
            && Cloud.server === server && Cloud.authGeneration === authGeneration;
        if (button) button.disabled = true;
        try {
            const updated = await cloudApi(
                `/api/collections/users/records/${encodeURIComponent(uid)}`,
                'PATCH',
                { bikeCategory, skillLevel },
                { server }
            );
            if (!isCurrent() || updated.id !== uid) return;
            if (typeof Cloud.invalidateProfileReads === 'function') Cloud.invalidateProfileReads();
            await Cloud.setSession({ ...updated, groupCode: Cloud.groupCode });
            profileApplyCompetitionCategories(updated);
            status.textContent = 'Categorías guardadas en tu cuenta.';
            if (typeof loadGroupRankings === 'function') void loadGroupRankings();
            toast('Categorías de competición guardadas.');
        } catch (error) {
            if (isCurrent()) {
                console.warn('No se pudieron guardar las categorías de competición:', error);
                status.textContent = `No se pudieron guardar las categorías: ${error.message || 'error de conexión'}`;
                toast('No se pudieron guardar las categorías.', 6000);
            }
        } finally {
            if (button) button.disabled = false;
        }
    });

    document.getElementById('profile-open-garage')?.addEventListener('click', profileOpenGarage);
}

if (typeof document !== 'undefined') profileBindUI();
if (typeof appStateSubscribe === 'function') {
    appStateSubscribe(state => {
        if (state && Object.prototype.hasOwnProperty.call(state, 'syncOutbox')) {
            profileUpdateAccountStatus();
            if (typeof renderProfileManualSyncButton === 'function') renderProfileManualSyncButton();
        }
    });
}
if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
        const uid = profileCurrentUid();
        if (uid) profileStartLocationSync(uid);
        profileUpdateAccountStatus();
        if (typeof renderProfileManualSyncButton === 'function') renderProfileManualSyncButton();
    });
    window.addEventListener('offline', () => {
        profileUpdateAccountStatus();
        if (typeof renderProfileManualSyncButton === 'function') renderProfileManualSyncButton();
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        profileBuildBadges,
        profileFormatDuration,
        profileNormalizeLocation,
        profileReadPerformance
    };
}
