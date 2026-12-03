'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { safetyNormalizePhone, safetyNormalizeContacts, safetyBuildWhatsAppUrl, safetyBuildSOSMessage } = require('../app/safety.js');

function loadSafetyUi(initialContacts = []) {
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
        focus() {}
    }

    const elements = new Map();
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, new FakeElement());
        return elements.get(id);
    };
    const storage = new Map();
    if (initialContacts.length) {
        storage.set('mtb_pro_safety_contacts', JSON.stringify(initialContacts));
    }
    const openedUrls = [];
    const documentListeners = [];
    const context = {
        console,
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
            setItem: (key, value) => storage.set(key, value),
            removeItem: key => storage.delete(key)
        },
        module: { exports: {} },
        window: {
            addEventListener() {},
            setInterval() {},
            open: url => {
                openedUrls.push(url);
                return {};
            },
            Capacitor: null
        }
    };
    const source = fs.readFileSync(path.join(__dirname, '../app/safety.js'), 'utf8');
    vm.runInNewContext(source, context);
    documentListeners.forEach(listener => listener());
    return { getElement, openedUrls, handleBack: context.safetyHandleBackButton, context, storage };
}

test('emergency phone numbers are normalized to international format', () => {
    assert.equal(safetyNormalizePhone('+34 (600) 123-456'), '+34600123456');
    assert.equal(safetyNormalizePhone('0600123456'), null);
    assert.equal(safetyNormalizePhone('not a phone'), null);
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

test('group live-location opt-in appears with the active group, not in general settings', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    const settingsStart = html.indexOf('id="misc-settings-workspace"');
    const settingsEnd = html.indexOf('id="garage-workspace"', settingsStart);
    const groupPrivacyHint = html.indexOf('Los grupos son opcionales:');
    const connectedStart = html.indexOf('id="group-connected"');
    const sharingStart = html.indexOf('id="group-sharing-controls"', connectedStart);
    const adminStart = html.indexOf('id="group-admin-panel"', connectedStart);
    const safetyStart = html.indexOf('<h3 id="safety-active-title">Emergencias</h3>');
    const safetyEnd = html.indexOf('</section>', safetyStart);

    assert.ok(settingsStart >= 0 && settingsEnd > settingsStart);
    assert.doesNotMatch(html.slice(settingsStart, settingsEnd), /id="safety-group-sharing"/);
    assert.ok(connectedStart >= 0 && sharingStart > connectedStart && adminStart > sharingStart);
    assert.match(html.slice(sharingStart, adminStart), /id="safety-group-sharing"/);
    assert.match(html.slice(sharingStart, adminStart), /id="safety-group-sharing-interval"/);
    assert.ok(groupPrivacyHint >= 0);
    assert.match(html.slice(groupPrivacyHint, groupPrivacyHint + 250), /estadísticas personales sin unirte a uno/);
    assert.ok(safetyStart >= 0 && safetyEnd > safetyStart);
    assert.doesNotMatch(html.slice(safetyStart, safetyEnd), /id="safety-group-sharing"/);
    assert.doesNotMatch(html.slice(safetyStart, safetyEnd), /safety-group-status|safety-last-location|safety-location-link/);
});

test('live location sharing is off by default and legacy default-on settings do not grant permission', () => {
    const { getElement, context, storage } = loadSafetyUi();
    assert.equal(getElement('safety-group-sharing').checked, false);

    storage.set('mtb_pro_safety_settings', JSON.stringify({ groupLiveTracking: true }));
    context.safetyLoadState();

    assert.equal(context.safetyGroupTrackingEnabled(), false);
    assert.equal(getElement('safety-group-sharing').checked, false);
});

test('live-location permission is explicit and scoped to the current account and group', async () => {
    const { getElement, context, storage } = loadSafetyUi();
    const publishCalls = [];
    context.Cloud = {
        server: 'https://example.test',
        uid: 'user-1',
        groupCode: 'group-1',
        loggedIn() { return true; }
    };
    context.groupJoined = true;
    context.isRecording = true;
    context.isPaused = false;
    context.publishMyLocation = async force => publishCalls.push(force);

    await context.safetySetGroupTracking(true);

    assert.equal(context.safetyGroupTrackingEnabled(), true);
    assert.equal(getElement('safety-group-sharing').checked, true);
    assert.deepEqual(publishCalls, [true]);
    assert.equal(JSON.parse(storage.get('mtb_pro_safety_settings')).groupLiveTrackingScope,
        'https://example.test|user-1|group-1');

    context.Cloud.groupCode = 'group-2';
    context.safetyRender();
    assert.equal(context.safetyGroupTrackingEnabled(), false);
    assert.equal(getElement('safety-group-sharing').checked, false);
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

test('stopping live-location sharing revokes its scope and removes the current location', async () => {
    const { context, getElement } = loadSafetyUi();
    let removed = 0;
    context.Cloud = {
        server: 'https://example.test',
        uid: 'user-1',
        groupCode: 'group-1',
        loggedIn() { return true; }
    };
    context.groupJoined = true;
    context.removeMyLiveLocation = async () => { removed++; };

    await context.safetySetGroupTracking(true);
    await context.safetySetGroupTracking(false);

    assert.equal(context.safetyGroupTrackingEnabled(), false);
    assert.equal(getElement('safety-group-sharing').checked, false);
    assert.equal(removed, 1);
});

test('emergency form preselects the first saved contact for WhatsApp SOS', () => {
    const { getElement, openedUrls } = loadSafetyUi([
        { name: 'Ana', phone: '+34600123456' },
        { name: 'Luis', phone: '+34611222333' }
    ]);

    assert.equal(getElement('safety-sos-contact').value, '0');
    getElement('safety-send-sos').listeners.click();

    assert.match(openedUrls[0], /^https:\/\/wa\.me\/34600123456\?text=/);
    assert.match(getElement('safety-status').textContent, /pulsa Enviar/);
});
