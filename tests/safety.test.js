'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { safetyNormalizePhone, safetyNormalizeContacts, safetyBuildWhatsAppUrl, safetyBuildSOSMessage } = require('../app/safety.js');

function loadSafetyUi(initialContacts = [], { initialStorage = {}, failSetItemOnce = '' } = {}) {
    class FakeElement {
        constructor() {
            this.children = [];
            this.dataset = {};
            this.listeners = {};
            this.attributes = {};
            this.hidden = false;
        }

        addEventListener(type, listener) { this.listeners[type] = listener; }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        setAttribute(name, value) { this.attributes[name] = value; }
        removeAttribute(name) { delete this.attributes[name]; }
        closest(selector) {
            const key = {
                '[data-edit-contact-index]': 'editContactIndex',
                '[data-primary-contact-index]': 'primaryContactIndex',
                '[data-contact-index]': 'contactIndex'
            }[selector];
            return key && Object.prototype.hasOwnProperty.call(this.dataset, key) ? this : null;
        }
        focus() {}
    }

    const elements = new Map();
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, new FakeElement());
        return elements.get(id);
    };
    const storage = new Map(Object.entries(initialStorage));
    if (initialContacts.length) {
        storage.set('mtb_pro_safety_contacts', JSON.stringify(initialContacts));
    }
    const openedUrls = [];
    const documentListeners = [];
    const context = {
        console: { error() {}, warn() {} },
        document: {
            getElementById: getElement,
            createElement: () => new FakeElement(),
            querySelector: () => new FakeElement(),
            addEventListener: (type, listener) => {
                if (type === 'DOMContentLoaded') documentListeners.push(listener);
            }
        },
        localStorage: {
            getItem: key => storage.has(key) ? storage.get(key) : null,
            setItem: (key, value) => {
                if (key === failSetItemOnce) {
                    failSetItemOnce = '';
                    throw new Error('storage-write-failed');
                }
                storage.set(key, value);
            },
            removeItem: key => storage.delete(key)
        },
        module: { exports: {} },
        window: {
            addEventListener() {},
            setInterval() {},
            open: url => {
                openedUrls.push(url);
                return { location: { set href(value) { openedUrls.push(value); } } };
            },
            Capacitor: null
        },
        toolsCloseWorkspaces() { context.closedToolWorkspaces++; },
        toolsScrollToTop() { context.toolScrollCalls++; },
        closedToolWorkspaces: 0,
        toolScrollCalls: 0
    };
    const source = fs.readFileSync(path.join(__dirname, '../app/safety.js'), 'utf8');
    vm.runInNewContext(source, context);
    documentListeners.forEach(listener => listener());
    return { getElement, openedUrls, handleBack: context.safetyHandleBackButton, context, storage };
}

test('quick SOS remains available without an active recording or route', () => {
    const { getElement, context } = loadSafetyUi();
    const button = getElement('safety-quick-sos');

    assert.equal(button.hidden, false);
    context.isRecording = true;
    context.followedRoute = true;
    context.safetyRender();
    assert.equal(button.hidden, false);
});

test('closing safety returns to the tools hub without scrolling the horizontal carousel', () => {
    const { context } = loadSafetyUi();

    context.safetyCloseWorkspace();

    assert.equal(context.closedToolWorkspaces, 1);
    assert.equal(context.toolScrollCalls, 1);
});

test('emergency phone numbers are normalized to international format', () => {
    assert.equal(safetyNormalizePhone('+34 (600) 123-456'), '+34600123456');
    assert.equal(safetyNormalizePhone('0600123456'), null);
    assert.equal(safetyNormalizePhone('not a phone'), null);
});

test('account deletion clears personal safety contacts but retains the general tracking interval', () => {
    const server = 'https://server.example';
    const uid = 'user-1';
    const deletedOfflineKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(`${server}\n${uid}`)}`;
    const otherOfflineKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(`${server}\nuser-2`)}`;
    const { context, storage } = loadSafetyUi(
        [{ name: 'Emergency', phone: '+34600123456' }],
        {
            initialStorage: {
                mtb_pro_safety_settings: JSON.stringify({
                    groupLiveTrackingIntervalMs: 60000,
                    primaryContactPhone: '+34600123456'
                }),
                mtb_pro_safety_contacts_unsynced: JSON.stringify([{ name: 'Emergency', phone: '+34600123456' }]),
                [deletedOfflineKey]: '[]',
                [otherOfflineKey]: '[]'
            }
        }
    );

    assert.equal(context.safetyClearDeletedAccountData(server, uid), true);

    assert.equal(storage.has('mtb_pro_safety_contacts'), false);
    assert.equal(storage.has('mtb_pro_safety_contacts_unsynced'), false);
    assert.equal(storage.has(deletedOfflineKey), false);
    assert.equal(storage.has(otherOfflineKey), true);
    assert.deepEqual(JSON.parse(storage.get('mtb_pro_safety_settings')), {
        groupLiveTrackingIntervalMs: 60000,
        primaryContactPhone: ''
    });
});

test('account cleanup preserves another active account global safety data', () => {
    const server = 'https://server.example';
    const uid = 'user-1';
    const deletedOfflineKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(`${server}\n${uid}`)}`;
    const { context, storage } = loadSafetyUi(
        [{ name: 'Current account', phone: '+34600123456' }],
        {
            initialStorage: {
                mtb_pro_safety_settings: JSON.stringify({
                    groupLiveTrackingIntervalMs: 60000,
                    primaryContactPhone: '+34600123456'
                }),
                mtb_pro_safety_contacts_unsynced: JSON.stringify([
                    { name: 'Current account', phone: '+34600123456' }
                ]),
                [deletedOfflineKey]: '[]'
            }
        }
    );

    assert.equal(context.safetyClearDeletedAccountData(server, uid, { preserveGlobal: true }), true);

    assert.equal(storage.has(deletedOfflineKey), false);
    assert.equal(storage.has('mtb_pro_safety_contacts'), true);
    assert.equal(storage.has('mtb_pro_safety_contacts_unsynced'), true);
    assert.equal(storage.has('mtb_pro_safety_settings'), true);
});

test('WhatsApp composer URL encodes the SOS message and validates its recipient', () => {
    const url = safetyBuildWhatsAppUrl(
        { phone: '+34600123456' },
        'Necesito ayuda\nUbicación: https://maps.google.com/?q=40.1,-3.2'
    );
    assert.match(url, /^https:\/\/wa\.me\/34600123456\?text=/);
    assert.match(decodeURIComponent(url), /Necesito ayuda/);
    assert.throws(() => safetyBuildWhatsAppUrl({ phone: '123' }, 'SOS'), /formato internacional/);
});

test('SOS message labels the last known location and handles a missing fix', () => {
    const withLocation = safetyBuildSOSMessage({
        lat: 40.1,
        lon: -3.2,
        updatedAt: Date.now(),
        accuracy: 18
    });
    assert.match(withLocation, /Última ubicación conocida/);
    assert.match(withLocation, /maps\.google\.com\/\?q=40\.1,-3\.2/);
    assert.match(withLocation, /precisión aproximada ±18 m/);

    const withoutLocation = safetyBuildSOSMessage({});
    assert.match(withoutLocation, /no dispone de una ubicación conocida/);
    assert.doesNotMatch(withoutLocation, /maps\.google\.com/);

    const nullLocation = safetyBuildSOSMessage({ lat: null, lon: null });
    assert.match(nullLocation, /no dispone de una ubicación conocida/);
    assert.doesNotMatch(nullLocation, /maps\.google\.com/);
});

test('SOS respects declined location disclosure and does not request a fresh fix', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'safety.js'), 'utf8');
    const start = source.indexOf('function safetyGetFreshLocation(');
    const end = source.indexOf('\nfunction safetySendSOS()', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const calls = [];
    const context = vm.createContext({
        navigator: {
            geolocation: {
                getCurrentPosition() { calls.push('getCurrentPosition'); }
            }
        },
        window: {
            open() {
                return { location: {}, opener: null };
            }
        },
        gpsEnsureLocationDisclosure: async () => false,
        safetySelectedContact: () => ({ phone: '+34600123456' }),
        safetyShowStatus: message => calls.push(message),
        safetyGetLocation: () => ({ lat: 40.1, lon: -3.2 }),
        safetyBuildSOSMessage: location => JSON.stringify(location),
        safetyBuildWhatsAppUrl: (_contact, message) => `https://wa.me/?text=${encodeURIComponent(message)}`,
        console
    });
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.testSafetyPrepareSOS = safetyPrepareSOS;`,
        context
    );

    await context.testSafetyPrepareSOS();

    assert.equal(calls.includes('getCurrentPosition'), false);
    assert.ok(calls.some(message => String(message).includes('No se solicitó una ubicación nueva')));
});

test('emergency contact lists drop invalid entries, duplicates and extras', () => {
    assert.deepEqual(safetyNormalizeContacts(null), []);
    assert.deepEqual(safetyNormalizeContacts([
        { name: ' Ana ', phone: '+34 600 123 456' },
        { name: 'Otra', phone: '+34600123456' },
        { name: 'Sin teléfono', phone: '' },
        { name: 'Luis', phone: '34611222333' }
    ]), [
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ]);
    const many = Array.from({ length: 8 }, (_, i) => ({ name: `C${i}`, phone: `+3460000000${i}` }));
    assert.equal(safetyNormalizeContacts(many).length, 5);
});

test('emergency contact form collapses after saving and can be reopened', () => {
    const { getElement, handleBack } = loadSafetyUi();
    const form = getElement('safety-contact-form');
    const addButton = getElement('safety-add-contact');
    const callLink = getElement('safety-call-contact');
    const list = getElement('safety-contact-list');

    assert.equal(form.hidden, false);
    assert.equal(addButton.hidden, true);
    assert.equal(callLink.hidden, true);
    getElement('safety-contact-name').value = 'Ana';
    getElement('safety-contact-phone').value = '+34 600 123 456';
    form.listeners.submit({ preventDefault() {} });

    assert.equal(form.hidden, true);
    assert.equal(addButton.hidden, false);
    assert.equal(callLink.hidden, false);
    assert.equal(callLink.href, 'tel:+34600123456');
    assert.match(callLink.textContent, /Ana/);
    assert.match(list.children[0].children[0].textContent, /Ana · \+34600123456/);

    addButton.listeners.click();
    assert.equal(form.hidden, false);
    assert.equal(addButton.hidden, true);

    assert.equal(handleBack(), true);
    assert.equal(form.hidden, true);
    assert.equal(addButton.hidden, false);
});

test('hardware back preserves the required form when no emergency contacts exist', () => {
    const { getElement, handleBack } = loadSafetyUi();

    assert.equal(handleBack(), false);
    assert.equal(getElement('safety-contact-form').hidden, false);
});

test('live-location sharing is chosen per activity and the destination is one member group', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    const settingsStart = html.indexOf('id="misc-settings-workspace"');
    const settingsEnd = html.indexOf('id="garage-workspace"', settingsStart);
    const groupPrivacyHint = html.indexOf('Los grupos son opcionales:');
    const connectedStart = html.indexOf('id="group-connected"');
    const sharingStart = html.indexOf('id="group-sharing-controls"', connectedStart);
    const adminStart = html.indexOf('id="group-admin-panel"', connectedStart);
    const activityDialogStart = html.indexOf('id="activity-type-dialog"');
    const activityDialogEnd = html.indexOf('</dialog>', activityDialogStart);
    const safetyStart = html.indexOf('<h3 id="safety-active-title">Emergencias</h3>');
    const safetyEnd = html.indexOf('</section>', safetyStart);

    assert.ok(settingsStart >= 0 && settingsEnd > settingsStart);
    assert.ok(connectedStart >= 0 && sharingStart > connectedStart && adminStart > sharingStart);
    assert.match(html.slice(sharingStart, adminStart), /id="safety-group-sharing-interval"/);
    assert.doesNotMatch(html.slice(connectedStart, adminStart), /id="safety-group-sharing"/);
    assert.ok(groupPrivacyHint >= 0);
    assert.match(html.slice(groupPrivacyHint, groupPrivacyHint + 250), /estadísticas personales sin unirte a uno/);
    assert.ok(safetyStart >= 0 && safetyEnd > safetyStart);
    assert.doesNotMatch(html.slice(safetyStart, safetyEnd), /safety-group-status|safety-last-location|safety-location-link/);
    assert.ok(activityDialogStart >= 0 && activityDialogEnd > activityDialogStart);
    const activityDialog = html.slice(activityDialogStart, activityDialogEnd);
    assert.match(activityDialog, /id="activity-live-sharing"[^>]*aria-pressed="false"[^>]*disabled/);
    assert.match(activityDialog, /id="activity-live-sharing-group"/);
    assert.match(activityDialog, /Solo para esta actividad/);
});

test('legacy group-wide sharing preferences do not activate per-activity sharing', () => {
    const { context, storage } = loadSafetyUi();
    context.Cloud = {
        server: 'https://example.test',
        uid: 'user-1',
        groupCode: 'group-1',
        loggedIn() { return true; }
    };
    context.groupJoined = true;
    storage.set('mtb_pro_safety_settings', JSON.stringify({
        groupLiveTracking: true,
        groupLiveTrackingScope: 'https://example.test|user-1|group-1'
    }));
    context.safetyLoadState();

    assert.equal(context.safetyCurrentGroupTrackingScope(), 'https://example.test|user-1|group-1');
    assert.equal(context.safetyGroupTrackingEnabled, undefined);
});

test('live-location cadence is local, bounded and survives safety settings reload', () => {
    const { getElement, context, storage } = loadSafetyUi();
    const interval = getElement('safety-group-sharing-interval');

    assert.equal(context.safetyGroupTrackingIntervalMs(), 30000);
    interval.value = '60000';
    interval.listeners.change();
    assert.equal(context.safetyGroupTrackingIntervalMs(), 60000);
    assert.equal(JSON.parse(storage.get('mtb_pro_safety_settings')).groupLiveTrackingIntervalMs, 60000);
    context.safetyLoadState();
    assert.equal(context.safetyGroupTrackingIntervalMs(), 60000);
    assert.equal(interval.value, '60000');
});

test('emergency form preselects the primary contact for WhatsApp SOS', async () => {
    const { getElement, openedUrls } = loadSafetyUi([
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ]);

    assert.equal(getElement('safety-sos-contact').value, '0');
    getElement('safety-send-sos').listeners.click();

    await new Promise(resolve => setImmediate(resolve));
    assert.ok(openedUrls.some(url => /^https:\/\/wa\.me\/34600123456\?text=/.test(url)));
    assert.match(getElement('safety-status').textContent, /pulsa Enviar/);
});


test('primary emergency contact is selectable and stored locally', () => {
    const { getElement, storage } = loadSafetyUi([
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ]);
    const primary = getElement('safety-primary-contact');
    assert.equal(primary.value, '+34600123456');
    primary.listeners.change({ target: { value: '+34611222333' } });
    assert.equal(JSON.parse(storage.get('mtb_pro_safety_settings')).primaryContactPhone, '+34611222333');
});

test('contact editing follows the contact when the list order changes', () => {
    const { getElement, context, storage } = loadSafetyUi([
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ]);
    const list = getElement('safety-contact-list');
    const editAna = list.children[0].children[2];
    list.listeners.click({ target: editAna });

    context.safetySetContacts([
        { name: 'Luis', phone: '+34611222333' },
        { name: 'Ana', phone: '+34600123456' }
    ]);
    getElement('safety-contact-name').value = 'Ana actualizada';
    getElement('safety-contact-phone').value = '+34600999888';
    getElement('safety-contact-form').listeners.submit({ preventDefault() {} });

    assert.deepEqual(JSON.parse(storage.get('mtb_pro_safety_contacts')), [
        { name: 'Luis', phone: '+34611222333' },
        { name: 'Ana actualizada', phone: '+34600999888' }
    ]);
});

test('editing a previous account contact offline keeps an owner-scoped snapshot without cross-account marker', () => {
    const ownerScope = 'https://old.example\nuser-1';
    const ownerKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(ownerScope)}`;
    const { getElement, storage } = loadSafetyUi([
        { name: 'Ana', phone: '+34600123456' }
    ], {
        initialStorage: { mtb_pro_preferences_owner: ownerScope }
    });
    const list = getElement('safety-contact-list');
    list.listeners.click({ target: list.children[0].children[2] });
    getElement('safety-contact-name').value = 'Ana nueva';
    getElement('safety-contact-phone').value = '+34600999888';
    getElement('safety-contact-form').listeners.submit({ preventDefault() {} });

    assert.equal(storage.has('mtb_pro_safety_contacts_unsynced'), false);
    assert.deepEqual(JSON.parse(storage.get(ownerKey)), [
        { name: 'Ana nueva', phone: '+34600999888' }
    ]);
});

test('deleting a contact offline stores the account snapshot without the removed contact', () => {
    const ownerScope = 'https://old.example\nuser-1';
    const ownerKey = `mtb_pro_safety_contacts_offline_${encodeURIComponent(ownerScope)}`;
    const { getElement, storage } = loadSafetyUi([
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ], {
        initialStorage: { mtb_pro_preferences_owner: ownerScope }
    });
    const list = getElement('safety-contact-list');
    list.listeners.click({ target: list.children[0].children[3] });

    assert.deepEqual(JSON.parse(storage.get(ownerKey)), [
        { name: 'Luis', phone: '+34611222333' }
    ]);
});

test('contact and settings persistence rolls back together when one write fails', () => {
    const settings = { groupLiveTrackingIntervalMs: 30000, primaryContactPhone: '' };
    const { getElement, storage } = loadSafetyUi([], {
        initialStorage: { mtb_pro_safety_settings: JSON.stringify(settings) },
        failSetItemOnce: 'mtb_pro_safety_settings'
    });
    getElement('safety-contact-name').value = 'Ana';
    getElement('safety-contact-phone').value = '+34600123456';
    getElement('safety-contact-form').listeners.submit({ preventDefault() {} });

    assert.equal(getElement('safety-contact-list').children.length, 0);
    assert.equal(storage.has('mtb_pro_safety_contacts'), false);
    assert.equal(storage.get('mtb_pro_safety_settings'), JSON.stringify(settings));
});

test('failed primary-contact persistence restores the prior selection', () => {
    const contacts = [
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ];
    const settings = { groupLiveTrackingIntervalMs: 30000, primaryContactPhone: '+34600123456' };
    const { getElement, storage } = loadSafetyUi(contacts, {
        initialStorage: { mtb_pro_safety_settings: JSON.stringify(settings) },
        failSetItemOnce: 'mtb_pro_safety_settings'
    });
    const primary = getElement('safety-primary-contact');
    primary.value = '+34611222333';
    primary.listeners.change({ target: primary });

    assert.equal(primary.value, '+34600123456');
    assert.equal(storage.get('mtb_pro_safety_settings'), JSON.stringify(settings));
});

test('SOS recipient selection survives contact list rerenders', () => {
    const { getElement, context } = loadSafetyUi([
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ]);
    const select = getElement('safety-sos-contact');
    select.value = '1';
    select.listeners.change({ target: select });
    context.safetyRenderContacts();

    assert.equal(select.value, '1');
});

test('emergency screen exposes direct 112 and SMS actions', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    assert.match(html, /href="tel:112"/);
    assert.match(html, /id="safety-send-sms"/);
    assert.match(html, /id="safety-primary-contact"/);
});
