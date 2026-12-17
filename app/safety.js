'use strict';

const SAFETY_CONTACTS_KEY = 'mtb_pro_safety_contacts';
const SAFETY_SETTINGS_KEY = 'mtb_pro_safety_settings';
// Restos del antiguo "Aviso de salida" (temporizador y aviso local), que ya no existe.
const SAFETY_LEGACY_SESSION_KEY = 'mtb_pro_safety_session';
const SAFETY_LEGACY_NOTIFICATION_ID = 2480116;
const SAFETY_MAX_CONTACTS = 5;
const SAFETY_DEFAULT_GROUP_TRACKING_INTERVAL_MS = 30000;
const SAFETY_CONTACTS_OFFLINE_PREFIX = 'mtb_pro_safety_contacts_offline_';

function safetyNormalizeGroupTrackingInterval(value) {
    return Number(value) === 60000 ? 60000 : SAFETY_DEFAULT_GROUP_TRACKING_INTERVAL_MS;
}

function safetyNormalizePhone(value) {
    const compact = String(value || '').trim().replace(/[\s()-]/g, '');
    if (!/^\+?[1-9]\d{6,14}$/.test(compact)) return null;
    return compact.startsWith('+') ? compact : `+${compact}`;
}

// Lista de contactos válida: hasta SAFETY_MAX_CONTACTS, nombre de 1-40 caracteres, teléfono internacional y sin duplicados.
function safetyNormalizeContacts(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const result = [];
    value.forEach(contact => {
        if (result.length >= SAFETY_MAX_CONTACTS || !contact || typeof contact.name !== 'string') return;
        const name = contact.name.trim().slice(0, 40);
        const phone = safetyNormalizePhone(contact.phone);
        if (!name || !phone || seen.has(phone)) return;
        seen.add(phone);
        result.push({ name, phone });
    });
    return result;
}

function safetyBuildWhatsAppUrl(contact, message) {
    const phone = safetyNormalizePhone(contact && contact.phone);
    if (!phone) throw new Error('El teléfono no tiene un formato internacional válido.');
    return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(String(message || ''))}`;
}

function safetyBuildSOSMessage(location = {}) {
    const lines = [
        'SOS de senda-mtb: necesito ayuda durante una salida.',
        `Hora del aviso: ${new Date().toLocaleString('es-ES')}`
    ];
    const { lat, lon, updatedAt, accuracy } = location;
    if (Number.isFinite(lat) && lat >= -90 && lat <= 90
        && Number.isFinite(lon) && lon >= -180 && lon <= 180) {
        const updatedText = Number.isFinite(updatedAt) && updatedAt > 0
            ? `Última ubicación conocida, actualizada ${new Date(updatedAt).toLocaleString('es-ES')}`
            : 'Última ubicación conocida';
        const accuracyText = Number.isFinite(accuracy) && accuracy > 0
            ? ` (precisión aproximada ±${Math.round(accuracy)} m)`
            : '';
        lines.push(`${updatedText}${accuracyText}: https://maps.google.com/?q=${lat},${lon}`);
    } else {
        lines.push('La aplicación no dispone de una ubicación conocida.');
    }
    return lines.join('\n');
}

let safetyContacts = [];
let safetySettings = {
    groupLiveTrackingIntervalMs: SAFETY_DEFAULT_GROUP_TRACKING_INTERVAL_MS
};
let safetyContactFormOpen = false;
let safetyEditingContactPhone = '';

function safetyElement(id) {
    return document.getElementById(id);
}

function safetyShowStatus(message, state = '') {
    const status = safetyElement('safety-status');
    if (!status) return;
    status.textContent = message;
    if (state) status.dataset.state = state;
    else delete status.dataset.state;
}

function safetySaveJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
}

function safetyAccountReady() {
    return typeof Cloud !== 'undefined' && typeof Cloud.loggedIn === 'function' && Cloud.loggedIn();
}

function safetyReadStoredContacts() {
    const value = localStorage.getItem(SAFETY_CONTACTS_KEY);
    if (!value) return [];
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) throw new Error('La lista de contactos guardada no es válida.');
    return parsed;
}

function safetyLoadState() {
    try {
        const stored = safetyReadStoredContacts();
        safetyContacts = safetyNormalizeContacts(stored);
        if (safetyContacts.length !== stored.length) {
            safetyShowStatus('Se omitieron contactos guardados que no tenían datos válidos o superaban el límite permitido.', 'error');
        }
        const settingsValue = localStorage.getItem(SAFETY_SETTINGS_KEY);
        if (settingsValue) {
            const parsedSettings = JSON.parse(settingsValue);
            if (!parsedSettings || typeof parsedSettings !== 'object') throw new Error('La configuración de seguridad guardada no es válida.');
            safetySettings = {
                groupLiveTrackingIntervalMs: safetyNormalizeGroupTrackingInterval(
                    parsedSettings.groupLiveTrackingIntervalMs
                ),
                primaryContactPhone: safetyNormalizePhone(parsedSettings.primaryContactPhone) || ''
            };
        }
        if (!safetyContacts.some(contact => contact.phone === safetySettings.primaryContactPhone)) {
            safetySettings.primaryContactPhone = safetyContacts[0]?.phone || '';
        }
    } catch (error) {
        console.error('No se pudo cargar la configuración de seguridad:', error);
        safetyShowStatus('No se pudieron leer todos los datos guardados. Revisa el almacenamiento local de esta aplicación.', 'error');
    }
    safetyClearLegacySession();
}

// Limpia una protección temporizada que hubiera quedado guardada de versiones anteriores.
function safetyClearLegacySession() {
    let pending = false;
    try { pending = localStorage.getItem(SAFETY_LEGACY_SESSION_KEY) !== null; }
    catch (error) { return; }
    if (!pending) return;
    const capacitor = typeof window !== 'undefined' ? window.Capacitor : null;
    const native = Boolean(capacitor && typeof capacitor.isNativePlatform === 'function' && capacitor.isNativePlatform());
    const plugin = capacitor && capacitor.Plugins && capacitor.Plugins.LocalNotifications;
    const forget = () => {
        try { localStorage.removeItem(SAFETY_LEGACY_SESSION_KEY); }
        catch (error) { console.warn('No se pudo borrar la protección antigua guardada:', error); }
    };
    // Fuera de la app nativa no hay avisos programados que cancelar.
    if (!native) { forget(); return; }
    // En la app se conserva la marca hasta cancelar el aviso, para reintentarlo en el próximo arranque.
    if (!plugin || typeof plugin.cancel !== 'function') return;
    Promise.resolve(plugin.cancel({ notifications: [{ id: SAFETY_LEGACY_NOTIFICATION_ID }] }))
        .then(forget)
        .catch(error => console.warn('No se pudo cancelar el aviso antiguo de seguridad:', error));
}

// Los contactos viajan con las preferencias privadas de la cuenta (cloud-preferences.js).
function safetySetContacts(contacts) {
    safetyContacts = safetyNormalizeContacts(contacts);
    if (!safetyContacts.some(contact => contact.phone === safetySettings.primaryContactPhone)) {
        safetySettings.primaryContactPhone = safetyContacts[0]?.phone || '';
    }
    safetySaveJson(SAFETY_CONTACTS_KEY, safetyContacts);
    safetyRenderContacts();
}

const SAFETY_CONTACTS_UNSYNCED_KEY = 'mtb_pro_safety_contacts_unsynced';

function safetyClearDeletedAccountData(server, uid, options = {}) {
    if (!server || !uid) throw new Error('account-delete-identity-required');
    const trackingInterval = safetyGroupTrackingIntervalMs();
    const offlineKey = `${SAFETY_CONTACTS_OFFLINE_PREFIX}${encodeURIComponent(`${server}\n${uid}`)}`;
    localStorage.removeItem(offlineKey);
    if (!options.preserveGlobal) {
        localStorage.removeItem(SAFETY_CONTACTS_KEY);
        localStorage.removeItem(SAFETY_CONTACTS_UNSYNCED_KEY);
        safetyContacts = [];
        safetySettings = {
            groupLiveTrackingIntervalMs: trackingInterval,
            primaryContactPhone: ''
        };
        safetySaveJson(SAFETY_SETTINGS_KEY, safetySettings);
        safetyRenderContacts();
    }
    return true;
}

function safetyReadContactList(key) {
    try { return safetyNormalizeContacts(JSON.parse(localStorage.getItem(key) || '[]')); }
    catch (error) { return []; }
}

// Sin sesión, las altas se asignan al próximo inicio de sesión; las ediciones y bajas de una cuenta
// conocida se guardan en una instantánea aislada para su propietario original.
function safetyTrackSignedOutContacts(change = {}, ownerScope = '') {
    const currentByPhone = new Map(safetyContacts.map(contact => [contact.phone, contact]));
    const added = safetyReadContactList(SAFETY_CONTACTS_UNSYNCED_KEY)
        .filter(contact => currentByPhone.has(contact.phone))
        .map(contact => currentByPhone.get(contact.phone));
    if (change.replacedPhone) {
        const markedIndex = added.findIndex(contact => contact.phone === change.replacedPhone);
        const replacement = currentByPhone.get(change.contactPhone);
        if (markedIndex >= 0) {
            if (replacement) added[markedIndex] = replacement;
            else added.splice(markedIndex, 1);
        }
    } else if (change.contactPhone) {
        const addedContact = currentByPhone.get(change.contactPhone);
        if (addedContact && !added.some(contact => contact.phone === addedContact.phone)) added.push(addedContact);
    }
    if (added.length) safetySaveJson(SAFETY_CONTACTS_UNSYNCED_KEY, added);
    else localStorage.removeItem(SAFETY_CONTACTS_UNSYNCED_KEY);
    if (ownerScope && (change.replacedPhone || change.deletedPhone)) {
        localStorage.setItem(
            `${SAFETY_CONTACTS_OFFLINE_PREFIX}${encodeURIComponent(ownerScope)}`,
            JSON.stringify(safetyContacts)
        );
    }
}

// Con sesión no se apuntan altas nuevas, pero un contacto borrado deja de estar pendiente de subir.
function safetyForgetDeletedSignedOutContacts() {
    const marked = safetyReadContactList(SAFETY_CONTACTS_UNSYNCED_KEY);
    if (!marked.length) return;
    const current = new Set(safetyContacts.map(contact => contact.phone));
    const kept = marked.filter(contact => current.has(contact.phone));
    if (kept.length) safetySaveJson(SAFETY_CONTACTS_UNSYNCED_KEY, kept);
    else localStorage.removeItem(SAFETY_CONTACTS_UNSYNCED_KEY);
}

function safetyPersistContactState(previousContacts, previousSettings, change = {}) {
    const keys = [SAFETY_CONTACTS_KEY, SAFETY_SETTINGS_KEY, SAFETY_CONTACTS_UNSYNCED_KEY];
    const previousValues = new Map();
    try {
        const signedOut = !safetyAccountReady();
        const ownerScope = signedOut ? localStorage.getItem('mtb_pro_preferences_owner') || '' : '';
        const offlineKey = ownerScope && (change.replacedPhone || change.deletedPhone)
            ? `${SAFETY_CONTACTS_OFFLINE_PREFIX}${encodeURIComponent(ownerScope)}`
            : '';
        if (offlineKey) keys.push(offlineKey);
        keys.forEach(key => previousValues.set(key, localStorage.getItem(key)));
        safetySaveJson(SAFETY_CONTACTS_KEY, safetyContacts);
        safetySaveJson(SAFETY_SETTINGS_KEY, safetySettings);
        if (signedOut) safetyTrackSignedOutContacts(change, ownerScope);
        else safetyForgetDeletedSignedOutContacts();
    } catch (error) {
        safetyContacts = previousContacts;
        safetySettings = previousSettings;
        for (const [key, value] of previousValues) {
            try {
                if (value === null) localStorage.removeItem(key);
                else localStorage.setItem(key, value);
            } catch (restoreError) {
                console.error(`No se pudo restaurar ${key} tras un fallo al guardar contactos:`, restoreError);
            }
        }
        safetyRenderContacts();
        throw error;
    }
    if (safetyAccountReady() && typeof queueCloudPreferencesSync === 'function') {
        try { queueCloudPreferencesSync(); }
        catch (error) {
            console.error('No se pudo preparar la sincronización de contactos:', error);
            safetyShowStatus('Los contactos se guardaron en este dispositivo, pero no se pudo preparar la sincronización.', 'error');
        }
    }
}

function safetyContactsSavedMessage(action) {
    return safetyAccountReady()
        ? `${action}. Se sincroniza con tu cuenta.`
        : `${action} en este móvil. Inicia sesión para guardarlo en tu cuenta.`;
}

function safetyRenderStorageNote() {
    const note = safetyElement('safety-contacts-storage');
    if (!note) return;
    note.textContent = safetyAccountReady()
        ? 'Se guardan en tu cuenta: al iniciar sesión en otro móvil los tendrás disponibles.'
        : 'Sin sesión se guardan solo en este móvil. Inicia sesión para guardarlos en tu cuenta.';
}

function safetyPersistSettings() {
    safetySaveJson(SAFETY_SETTINGS_KEY, safetySettings);
}

function safetyCurrentGroupTrackingScope() {
    if (typeof groupJoined === 'undefined' || !groupJoined
        || typeof Cloud === 'undefined' || typeof Cloud.loggedIn !== 'function' || !Cloud.loggedIn()
        || !Cloud.server || !Cloud.uid || !Cloud.groupCode) return '';
    return `${Cloud.server}|${Cloud.uid}|${Cloud.groupCode}`;
}

function safetyGroupTrackingIntervalMs() {
    return safetyNormalizeGroupTrackingInterval(safetySettings.groupLiveTrackingIntervalMs);
}

function safetySetGroupTrackingInterval(value) {
    const interval = safetyNormalizeGroupTrackingInterval(value);
    const previous = safetySettings.groupLiveTrackingIntervalMs;
    safetySettings.groupLiveTrackingIntervalMs = interval;
    try {
        safetyPersistSettings();
    } catch (error) {
        safetySettings.groupLiveTrackingIntervalMs = previous;
        console.error('No se pudo guardar la frecuencia de ubicación en directo:', error);
        safetyUpdateGroupStatus();
        const status = safetyElement('safety-group-status');
        if (status) status.textContent = 'No se pudo guardar la frecuencia de actualización.';
        return false;
    }
    safetyUpdateGroupStatus();
    return true;
}

function safetyUpdateGroupStatus() {
    const status = safetyElement('safety-group-status');
    const intervalSelect = safetyElement('safety-group-sharing-interval');
    const sharingEnabled = typeof recordingLiveLocationAllowed === 'function'
        && recordingLiveLocationAllowed();
    if (intervalSelect) intervalSelect.value = String(safetyGroupTrackingIntervalMs());
    if (!status) return;
    const joined = typeof groupJoined !== 'undefined' && groupJoined
        && typeof Cloud !== 'undefined' && typeof Cloud.loggedIn === 'function' && Cloud.loggedIn();
    if (!joined) {
        status.textContent = 'La ubicación no se comparte. Puedes usar tus rutas y estadísticas personales sin unirte a un grupo.';
    } else if (typeof isRecording !== 'undefined' && isRecording
        && typeof isPaused !== 'undefined' && !isPaused && sharingEnabled) {
        status.textContent = `Activa para esta actividad. Tu posición se comparte cada ${safetyGroupTrackingIntervalMs() / 1000} segundos.`;
    } else if (typeof isRecording !== 'undefined' && isRecording) {
        status.textContent = 'La ubicación no se comparte en esta actividad. Puedes consultar el grupo igualmente.';
    } else {
        status.textContent = 'Por defecto no se comparte. Elige si transmitir la ubicación al iniciar una actividad.';
    }
}

function safetyRenderContacts() {
    const list = safetyElement('safety-contact-list');
    const select = safetyElement('safety-sos-contact');
    if (!list || !select) return;
    const form = safetyElement('safety-contact-form');
    const addButton = safetyElement('safety-add-contact');
    const formOpen = safetyContactFormOpen || safetyContacts.length === 0;
    if (form) form.hidden = !formOpen;
    if (addButton) {
        addButton.hidden = formOpen || safetyContacts.length >= SAFETY_MAX_CONTACTS;
        addButton.setAttribute('aria-expanded', String(formOpen));
    }
    list.replaceChildren();
    select.replaceChildren();
    const primarySelect = safetyElement('safety-primary-contact');
    if (primarySelect) primarySelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = safetyContacts.length ? 'Selecciona un contacto' : 'Añade un contacto primero';
    select.append(placeholder);
    if (primarySelect) {
        const primaryPlaceholder = document.createElement('option');
        primaryPlaceholder.value = '';
        primaryPlaceholder.textContent = 'Selecciona el contacto principal';
        primarySelect.append(primaryPlaceholder);
    }
    safetyContacts.forEach((contact, index) => {
        const item = document.createElement('li');
        item.className = 'safety-contact-item';
        const label = document.createElement('span');
        label.textContent = `${contact.name} · ${contact.phone}`;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.dataset.contactIndex = String(index);
        remove.textContent = 'Eliminar';
        remove.setAttribute('aria-label', `Eliminar contacto ${contact.name}`);
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.dataset.editContactIndex = String(index);
        edit.textContent = 'Editar';
        edit.setAttribute('aria-label', `Editar contacto ${contact.name}`);
        const makePrimary = document.createElement('button');
        makePrimary.type = 'button';
        makePrimary.dataset.primaryContactIndex = String(index);
        makePrimary.textContent = contact.phone === safetySettings.primaryContactPhone || (!safetySettings.primaryContactPhone && index === 0) ? 'Principal' : 'Hacer principal';
        makePrimary.disabled = makePrimary.textContent === 'Principal';
        item.append(label, makePrimary, edit, remove);
        list.append(item);

        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = contact.name;
        select.append(option);
        if (primarySelect) {
            const primaryOption = document.createElement('option');
            primaryOption.value = contact.phone;
            primaryOption.textContent = contact.name;
            primarySelect.append(primaryOption);
        }
    });
    const primaryContact = safetyContacts.find(contact => contact.phone === safetySettings.primaryContactPhone) || safetyContacts[0] || null;
    if (primarySelect) primarySelect.value = primaryContact ? primaryContact.phone : '';
    const selectedContact = safetyContacts.find(contact => contact.phone === (select.dataset.selectedPhone || '')) || primaryContact;
    select.value = selectedContact ? String(safetyContacts.indexOf(selectedContact)) : '';
    const callLink = safetyElement('safety-call-contact');
    const defaultContact = primaryContact;
    if (callLink) {
        callLink.hidden = !defaultContact;
        if (defaultContact) {
            callLink.href = `tel:${defaultContact.phone}`;
            callLink.textContent = `Llamar a ${defaultContact.name}`;
            callLink.setAttribute('aria-label', `Llamar al contacto predeterminado ${defaultContact.name}, ${defaultContact.phone}`);
        } else {
            callLink.removeAttribute('href');
            callLink.textContent = 'Llamar al contacto predeterminado';
            callLink.removeAttribute('aria-label');
        }
    }
    const sendButton = safetyElement('safety-send-sos');
    const smsButton = safetyElement('safety-send-sms');
    if (sendButton) sendButton.disabled = safetyContacts.length === 0;
    if (smsButton) smsButton.disabled = safetyContacts.length === 0;
}

function safetyHandleBackButton() {
    const form = safetyElement('safety-contact-form');
    if (!safetyContactFormOpen || !safetyContacts.length || !form || form.hidden) return false;
    safetyContactFormOpen = false;
    safetyEditingContactPhone = '';
    if (safetyElement('safety-contact-name')) safetyElement('safety-contact-name').value = '';
    if (safetyElement('safety-contact-phone')) safetyElement('safety-contact-phone').value = '';
    if (safetyElement('safety-contact-submit')) safetyElement('safety-contact-submit').textContent = 'Guardar contacto';
    safetyRenderContacts();
    return true;
}

function safetyGetLocation() {
    const lat = typeof lastLat !== 'undefined' ? lastLat : null;
    const lon = typeof lastLon !== 'undefined' ? lastLon : null;
    return {
        lat,
        lon,
        updatedAt: typeof lastPositionAt !== 'undefined' ? lastPositionAt : null,
        accuracy: typeof lastAccuracy !== 'undefined' ? lastAccuracy : null
    };
}

function safetyRenderLocation() {
    const label = safetyElement('safety-last-location');
    const link = safetyElement('safety-location-link');
    if (!label || !link) return;
    const location = safetyGetLocation();
    if (Number.isFinite(location.lat) && Number.isFinite(location.lon)
        && location.lat >= -90 && location.lat <= 90
        && location.lon >= -180 && location.lon <= 180) {
        const updated = Number.isFinite(location.updatedAt) && location.updatedAt > 0
            ? new Date(location.updatedAt).toLocaleString('es-ES')
            : 'hora desconocida';
        const accuracy = Number.isFinite(location.accuracy) && location.accuracy > 0
            ? ` · precisión ±${Math.round(location.accuracy)} m`
            : '';
        label.textContent = `Última ubicación conocida: ${location.lat.toFixed(5)}, ${location.lon.toFixed(5)} · ${updated}${accuracy}.`;
        link.href = `https://maps.google.com/?q=${location.lat},${location.lon}`;
        link.hidden = false;
    } else {
        label.textContent = 'Última ubicación conocida: no disponible.';
        link.removeAttribute('href');
        link.hidden = true;
    }
}

function safetyUpdateQuickButton() {
    const button = safetyElement('safety-quick-sos');
    if (!button) return;
    const active = (typeof isRecording !== 'undefined' && Boolean(isRecording))
        || (typeof followedRoute !== 'undefined' && Boolean(followedRoute));
    button.hidden = !active;
}

function safetyRender() {
    if (typeof document === 'undefined') return;
    safetyRenderStorageNote();
    safetyUpdateGroupStatus();
    safetyRenderLocation();
    safetyUpdateQuickButton();
}

// La grabación avisa al empezar y terminar; solo se refresca el estado visible.
async function safetyOnRecordingStarted() {
    safetyRender();
}

async function safetyOnRecordingStopped() {
    safetyRender();
}

function safetyOpenWorkspace() {
    toolsOpenWorkspace('safety-workspace');
    safetyRender();
}

function safetyCloseWorkspace() {
    toolsCloseWorkspaces();
    if (typeof toolsScrollToTop === 'function') toolsScrollToTop();
}

function safetySelectedContact() {
    const select = safetyElement('safety-sos-contact');
    const selectedIndex = select && select.value !== '' ? Number(select.value) : -1;
    return Number.isInteger(selectedIndex) ? safetyContacts[selectedIndex] || null : null;
}

function safetyGetFreshLocation(timeoutMs = 7000) {
    if (typeof navigator === 'undefined' || !navigator.geolocation
        || typeof navigator.geolocation.getCurrentPosition !== 'function') return Promise.resolve(null);
    return new Promise(resolve => {
        let settled = false;
        const finish = value => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
        const timer = setTimeout(() => finish(null), timeoutMs);
        try {
            navigator.geolocation.getCurrentPosition(position => {
                const coords = position && position.coords;
                if (!coords || !Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) return finish(null);
                finish({ lat: coords.latitude, lon: coords.longitude, updatedAt: Number(position.timestamp) || Date.now(), accuracy: Number(coords.accuracy) || null });
            }, () => finish(null), { enableHighAccuracy: true, maximumAge: 10000, timeout: timeoutMs });
        } catch (_) { finish(null); }
    });
}

async function safetyPrepareSOS(channel = 'whatsapp') {
    const contact = safetySelectedContact();
    if (!contact) {
        if (typeof safetyOpenWorkspace === 'function') safetyOpenWorkspace();
        safetyShowStatus('Añade y selecciona un contacto de emergencia antes de preparar el SOS.', 'error');
        return;
    }
    safetyShowStatus('Actualizando ubicación…', '');
    // Abrir una ventana dentro del gesto del usuario evita que el navegador bloquee la acción tras esperar al GPS.
    let popup = null;
    try { popup = window.open('about:blank', '_blank'); } catch (_) {}
    const locationConsent = typeof gpsEnsureLocationDisclosure === 'function'
        && await gpsEnsureLocationDisclosure();
    const freshLocation = locationConsent ? await safetyGetFreshLocation() : null;
    const location = freshLocation || safetyGetLocation();
    const message = safetyBuildSOSMessage(location);
    const url = channel === 'sms'
        ? `sms:${contact.phone}?body=${encodeURIComponent(message)}`
        : safetyBuildWhatsAppUrl(contact, message);
    try {
        if (popup) {
            popup.location.href = url;
            popup.opener = null;
        } else {
            window.location.href = url;
        }
        const locationStatus = freshLocation
            ? 'Ubicación actualizada.'
            : locationConsent
                ? 'No se pudo actualizar el GPS; se incluye la última ubicación conocida, si existe.'
                : 'No se solicitó una ubicación nueva; se incluye la última ubicación conocida, si existe.';
        safetyShowStatus(`${channel === 'sms' ? 'Mensajes' : 'WhatsApp'} se ha abierto. Revisa el texto y pulsa Enviar. ${locationStatus}`, 'success');
    } catch (error) {
        console.error('No se pudo preparar el mensaje SOS:', error);
        safetyShowStatus(`No se pudo preparar el mensaje SOS: ${error.message}`, 'error');
    }
}

function safetySendSOS() { return safetyPrepareSOS('whatsapp'); }
function safetySendSMS() { return safetyPrepareSOS('sms'); }

function safetyBindUI() {
    const groupInterval = safetyElement('safety-group-sharing-interval');
    if (groupInterval) {
        groupInterval.value = String(safetyGroupTrackingIntervalMs());
        groupInterval.addEventListener('change', () => safetySetGroupTrackingInterval(groupInterval.value));
    }

    safetyElement('safety-sos-contact')?.addEventListener('change', event => {
        const contact = safetyContacts[Number(event.target.value)];
        event.target.dataset.selectedPhone = contact ? contact.phone : '';
    });

    safetyElement('safety-add-contact')?.addEventListener('click', () => {
        safetyEditingContactPhone = '';
        safetyElement('safety-contact-name').value = '';
        safetyElement('safety-contact-phone').value = '';
        safetyElement('safety-contact-submit').textContent = 'Guardar contacto';
        safetyContactFormOpen = true;
        safetyRenderContacts();
        safetyElement('safety-contact-name')?.focus();
    });

    safetyElement('safety-contact-form')?.addEventListener('submit', event => {
        event.preventDefault();
        const nameInput = safetyElement('safety-contact-name');
        const phoneInput = safetyElement('safety-contact-phone');
        const name = nameInput.value.trim();
        const phone = safetyNormalizePhone(phoneInput.value);
        if (!name || !phone) {
            safetyShowStatus('Escribe un nombre y un teléfono internacional válido (por ejemplo, +34600123456).', 'error');
            return;
        }
        const editingPhone = safetyEditingContactPhone;
        const editingIndex = editingPhone
            ? safetyContacts.findIndex(contact => contact.phone === editingPhone)
            : -1;
        if (editingPhone && editingIndex < 0) {
            safetyShowStatus('Este contacto cambió mientras lo editabas. Vuelve a abrirlo antes de guardar.', 'error');
            return;
        }
        if (!editingPhone && safetyContacts.length >= SAFETY_MAX_CONTACTS) {
            safetyShowStatus(`Puedes guardar hasta ${SAFETY_MAX_CONTACTS} contactos.`, 'error');
            return;
        }
        const previousContacts = safetyContacts.slice();
        const previousSettings = { ...safetySettings };
        if (safetyContacts.some((contact, index) => index !== editingIndex && contact.phone === phone)) {
            safetyShowStatus('Ese teléfono ya está guardado.', 'error');
            return;
        }
        if (editingIndex >= 0 && editingIndex < safetyContacts.length) safetyContacts[editingIndex] = { name, phone };
        else safetyContacts.push({ name, phone });
        try {
            if (!safetySettings.primaryContactPhone || safetySettings.primaryContactPhone === editingPhone) safetySettings.primaryContactPhone = phone;
            safetyPersistContactState(previousContacts, previousSettings, editingPhone
                ? { replacedPhone: editingPhone, contactPhone: phone }
                : { contactPhone: phone });
            nameInput.value = '';
            phoneInput.value = '';
            safetyContactFormOpen = false;
            safetyEditingContactPhone = '';
            safetyElement('safety-contact-submit').textContent = 'Guardar contacto';
            safetyRenderContacts();
            safetyShowStatus(safetyContactsSavedMessage(editingIndex >= 0 ? 'Contacto actualizado' : 'Contacto guardado'), 'success');
        } catch (error) {
            console.error('No se pudo guardar el contacto:', error);
            safetyShowStatus('No se pudo guardar el contacto en este dispositivo.', 'error');
        }
    });

    safetyElement('safety-primary-contact')?.addEventListener('change', event => {
        const phone = safetyNormalizePhone(event.target.value);
        const previousSettings = { ...safetySettings };
        safetySettings.primaryContactPhone = phone || '';
        try {
            safetyPersistSettings();
            safetyRenderContacts();
            safetyShowStatus('Contacto principal actualizado.', 'success');
        } catch (error) {
            safetySettings = previousSettings;
            console.error('No se pudo guardar el contacto principal:', error);
            safetyRenderContacts();
            safetyShowStatus('No se pudo guardar el contacto principal.', 'error');
        }
    });

    safetyElement('safety-contact-list')?.addEventListener('click', event => {
        const editButton = event.target.closest('[data-edit-contact-index]');
        if (editButton) {
            const index = Number(editButton.dataset.editContactIndex);
            if (!Number.isInteger(index) || !safetyContacts[index]) return;
            safetyEditingContactPhone = safetyContacts[index].phone;
            safetyContactFormOpen = true;
            safetyElement('safety-contact-name').value = safetyContacts[index].name;
            safetyElement('safety-contact-phone').value = safetyContacts[index].phone;
            safetyElement('safety-contact-submit').textContent = 'Guardar cambios';
            safetyRenderContacts();
            return;
        }
        const primaryButton = event.target.closest('[data-primary-contact-index]');
        if (primaryButton) {
            const index = Number(primaryButton.dataset.primaryContactIndex);
            if (!Number.isInteger(index) || !safetyContacts[index]) return;
            const previousSettings = { ...safetySettings };
            safetySettings.primaryContactPhone = safetyContacts[index].phone;
            try {
                safetyPersistSettings();
                safetyRenderContacts();
                safetyShowStatus('Contacto principal actualizado.', 'success');
            } catch (error) {
                safetySettings = previousSettings;
                console.error('No se pudo guardar el contacto principal:', error);
                safetyRenderContacts();
                safetyShowStatus('No se pudo guardar el contacto principal.', 'error');
            }
            return;
        }
        const button = event.target.closest('[data-contact-index]');
        if (!button) return;
        const index = Number(button.dataset.contactIndex);
        if (!Number.isInteger(index) || index < 0 || index >= safetyContacts.length) return;
        const previousContacts = safetyContacts.slice();
        const previousSettings = { ...safetySettings };
        const removed = safetyContacts.splice(index, 1)[0];
        if (removed.phone === safetySettings.primaryContactPhone) safetySettings.primaryContactPhone = safetyContacts[0]?.phone || '';
        try {
            safetyPersistContactState(previousContacts, previousSettings, { deletedPhone: removed.phone });
            safetyRenderContacts();
            safetyShowStatus(safetyContactsSavedMessage(`Contacto ${removed.name} eliminado`), 'success');
        } catch (error) {
            console.error('No se pudo eliminar el contacto:', error);
            safetyShowStatus('No se pudo actualizar la lista de contactos.', 'error');
        }
    });

    safetyElement('safety-back')?.addEventListener('click', safetyCloseWorkspace);
    safetyElement('safety-send-sos')?.addEventListener('click', safetySendSOS);
    safetyElement('safety-send-sms')?.addEventListener('click', safetySendSMS);
    safetyElement('safety-quick-sos')?.addEventListener('click', safetySendSOS);

    safetyRenderContacts();
    safetyRender();
    window.addEventListener('load', safetyRender, { once: true });

    // El estado se actualiza al abrir este espacio y con los cambios de estado
    // de grabación/grupo; no hace falta despertarlo cada 5 s en toda la app.
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { safetyNormalizePhone, safetyNormalizeContacts, safetyBuildWhatsAppUrl, safetyBuildSOSMessage };
}

if (typeof document !== 'undefined') {
    safetyLoadState();
    document.addEventListener('DOMContentLoaded', safetyBindUI, { once: true });
}
