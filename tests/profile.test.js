'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const {
    profileBuildBadges,
    profileFormatDuration,
    profileNormalizeLocation,
    profileReadPerformance
} = require('../app/profile.js');

test('profile location is trimmed and limited to 80 characters', () => {
    assert.equal(profileNormalizeLocation('  Ponte Caldelas, Galicia  '), 'Ponte Caldelas, Galicia');
    assert.equal(profileNormalizeLocation(' x '.repeat(50)).length, 80);
    assert.equal(profileNormalizeLocation(null), '');
});

test('profile accepts the app icon as a safe default avatar', () => {
    const context = vm.createContext({});
    vm.runInContext(fs.readFileSync(path.join(root, 'app', 'profile.js'), 'utf8'), context);

    assert.equal(context.profileSafeImageSource('icon-512.png'), 'icon-512.png');
    assert.equal(context.profileSafeImageSource('javascript:alert(1)'), '');
});

test('profile account status reflects automatic sync progress and pending work', () => {
    const status = { textContent: '' };
    let online = true;
    let outbox = { inFlight: false, pendingCount: 0, lastError: '' };
    let appStateListener;
    const context = vm.createContext({
        document: { getElementById: id => id === 'profile-account-status' ? status : null },
        navigator: { get onLine() { return online; } },
        Cloud: {
            loggedIn: () => true,
            getSessionValue: () => '0'
        },
        syncOutboxStatus: () => outbox,
        appStateSubscribe(listener) { appStateListener = listener; }
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'app', 'profile.js'), 'utf8'), context);

    context.profileUpdateAccountStatus();
    assert.equal(status.textContent, 'Conectada · sincronización automática activa');

    outbox = { inFlight: true, pendingCount: 1, lastError: '' };
    appStateListener({ syncOutbox: outbox });
    assert.equal(status.textContent, 'Sincronizando automáticamente…');

    outbox = { inFlight: false, pendingCount: 1, lastError: 'network unavailable' };
    appStateListener({ syncOutbox: outbox });
    assert.equal(status.textContent, 'Conectada · sincronización automática pendiente');

    online = false;
    appStateListener({ syncOutbox: outbox });
    assert.equal(status.textContent, 'Conectada · se sincronizará al recuperar conexión');
});

test('profile garage card always shows the primary bike, its photo and its own ride distance', () => {
    const elements = new Map();
    const storage = new Map([
        ['mtb_pro_garage_photo', 'data:image/jpeg;base64,photo'],
        ['mtb_pro_garage_account_owner', 'account-a'],
        ['mtb_pro_garage_legacy_owner', 'legacy-a']
    ]);
    const context = vm.createContext({
        document: {
            activeElement: null,
            getElementById(id) {
                if (!elements.has(id)) elements.set(id, {
                    textContent: '', hidden: false, value: '',
                    set src(value) { this.imageSource = value; },
                    removeAttribute(name) { if (name === 'src') this.imageSource = ''; },
                    replaceChildren() {}, setAttribute() {}, addEventListener() {}, querySelector() { return null; }
                });
                return elements.get(id);
            }
        },
        localStorage: {
            getItem: key => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, String(value)),
            removeItem: key => storage.delete(key)
        },
        Cloud: { nickname: 'Rider', loggedIn: () => false },
        savedRoutes: [{ id: 1 }, { id: 2 }],
        garageFleet: { bikes: [
            { id: 'default', bikeName: 'Principal' },
            { id: 'bike-2', bikeName: 'Secundaria' }
        ] },
        garageState: { id: 'bike-2', bikeName: 'Secundaria' },
        GARAGE_PHOTO_KEY: 'mtb_pro_garage_photo',
        garageRoutesForBike(routes, bikeId, owner, legacyOwner) {
            assert.equal(bikeId, 'default');
            assert.equal(owner, 'account-a');
            assert.equal(legacyOwner, 'legacy-a');
            return routes.slice(0, 1);
        },
        garageSummary(bike, routes) {
            assert.equal(bike.id, 'default');
            assert.equal(routes.length, 1);
            return { totalKm: 42 };
        },
        garageFormatKm: km => `${km}`,
        statsRangeRides: () => [],
        statsAggregate: () => ({ distanceKm: 0, ascentSampleCount: 0, ascentM: 0, movingTimeSec: 0, rideCount: 0 }),
        statsAnalyzeRoute: () => ({})
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'app', 'profile.js'), 'utf8'), context);

    context.profileRender();

    assert.equal(elements.get('profile-bike-name').textContent, 'Principal');
    assert.equal(elements.get('profile-bike-distance').textContent, '42 km');
    assert.equal(elements.get('profile-bike-image').imageSource, 'data:image/jpeg;base64,photo');
    assert.equal(elements.get('profile-bike-image').hidden, false);
});

test('opening the garage from profile waits for its lazy-loaded tools domain', async () => {
    let openGarageCalls = 0;
    let resolveTools;
    const toolsLoaded = new Promise(resolve => { resolveTools = resolve; });
    const button = { addEventListener(_type, handler) { this.click = handler; } };
    const context = vm.createContext({
        document: {
            getElementById(id) { return id === 'profile-open-garage' ? button : null; }
        },
        currentPage: 4,
        loadAppDomain(domain) {
            assert.equal(domain, 'tools');
            return toolsLoaded.then(() => {
                context.toolsOpenWorkspace = id => {
                    assert.equal(id, 'garage-workspace');
                    openGarageCalls++;
                };
            });
        },
        console: { error() {} },
        toast() {}
    });
    context.goToPage = page => { context.currentPage = page; };
    context.garageOpenWorkspace = () => {
        assert.equal(typeof context.toolsOpenWorkspace, 'function');
        context.toolsOpenWorkspace('garage-workspace');
    };
    vm.runInContext(fs.readFileSync(path.join(root, 'app', 'profile.js'), 'utf8'), context);

    button.click();
    assert.equal(context.currentPage, 7);
    assert.equal(openGarageCalls, 0);
    resolveTools();
    await toolsLoaded;
    await Promise.resolve();

    assert.equal(openGarageCalls, 1);
});

function profileLocationContext({ initialStorage = {}, response = null } = {}) {
    const storage = new Map(Object.entries(initialStorage));
    const listeners = new Map();
    const saveButton = { disabled: false };
    const editor = {
        hidden: false,
        addEventListener: (type, handler) => listeners.set(`editor-${type}`, handler),
        querySelector: () => saveButton
    };
    const elements = new Map([
        ['profile-editor', editor],
        ['profile-account-details', { open: false }],
        ['profile-location', { textContent: '' }],
        ['profile-location-input', { value: '' }],
        ['profile-editor-note', { textContent: '' }],
        ['profile-bike-category', { value: '' }],
        ['profile-skill-level', { value: '' }]
    ]);
    const calls = [];
    const context = vm.createContext({
        Cloud: {
            uid: 'user-1',
            token: 'token',
            server: 'https://old.example',
            authGeneration: 1,
            groupCode: 'group-current',
            loggedIn() { return true; },
            setSession(record) { this.record = record; }
        },
        document: {
            activeElement: null,
            getElementById: id => elements.get(id) || null
        },
        localStorage: {
            getItem: key => storage.has(key) ? storage.get(key) : null,
            setItem: (key, value) => storage.set(key, String(value)),
            removeItem: key => storage.delete(key)
        },
        navigator: { onLine: true },
        savedRoutes: [],
        statsRangeRides: () => [],
        statsAggregate: () => ({ distanceKm: 0, ascentSampleCount: 0, ascentM: 0, movingTimeSec: 0, rideCount: 0 }),
        statsAnalyzeRoute: () => ({}),
        garageState: null,
        garageFormatKm: value => String(value),
        cloudApi: async (url, method, body) => {
            calls.push({ url, method, body });
            return response || { homeLocation: body.homeLocation, id: 'user-1' };
        },
        console: { warn() {} },
        toast() {}
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'app', 'profile.js'), 'utf8'), context);
    return { context, elements, storage, calls, listeners, saveButton };
}

test('profile opens account details on the first visit when no locality has been saved', () => {
    const { context, elements, storage } = profileLocationContext();
    assert.equal(context.profileOpenEditorOnFirstVisit(), true);
    assert.equal(elements.get('profile-editor').hidden, false);
    assert.equal(elements.get('profile-account-details').open, true);
    assert.equal(storage.has('mtb_pro_profile_setup_complete'), false);
});

test('profile does not force the account dropdown open when locality already exists', () => {
    const { context, elements } = profileLocationContext({
        initialStorage: { mtb_pro_profile_location: 'Ponte Caldelas' }
    });
    assert.equal(context.profileOpenEditorOnFirstVisit(), false);
    assert.equal(elements.get('profile-editor').hidden, false);
    assert.equal(elements.get('profile-account-details').open, false);
});

test('saving the initial locality keeps its editor available in account details', async () => {
    const { context, elements, storage, listeners } = profileLocationContext();
    context.profileOpenEditorOnFirstVisit();
    context.profileRender = () => {};
    elements.get('profile-location-input').value = 'Ponte Caldelas';
    await listeners.get('editor-submit')({ preventDefault() {} });
    assert.equal(elements.get('profile-editor').hidden, false);
    assert.equal(storage.get('mtb_pro_profile_setup_complete'), 'true');
    assert.equal(context.profileOpenEditorOnFirstVisit(), false);
});

test('profile hydrates the account locality after login', () => {
    const { context, elements, storage } = profileLocationContext();
    context.profileApplyAccountLocation({ homeLocation: 'Ponte Caldelas, Galicia' });
    assert.equal(elements.get('profile-location').textContent, 'Ponte Caldelas, Galicia');
    assert.equal(elements.get('profile-location-input').value, 'Ponte Caldelas, Galicia');
    assert.equal(storage.get('mtb_pro_profile_location_user_user-1'), 'Ponte Caldelas, Galicia');
});

test('profile hydrates only supported competition category values', () => {
    const { context, elements } = profileLocationContext();

    context.profileApplyCompetitionCategories({ bikeCategory: 'e_mtb', skillLevel: 'advanced' });
    assert.equal(elements.get('profile-bike-category').value, 'e_mtb');
    assert.equal(elements.get('profile-skill-level').value, 'advanced');

    context.profileApplyCompetitionCategories({ bikeCategory: 'unknown', skillLevel: 'expert' });
    assert.equal(elements.get('profile-bike-category').value, '');
    assert.equal(elements.get('profile-skill-level').value, '');
});

test('profile syncs a queued locality to the signed-in account', async () => {
    const { context, elements, storage, calls } = profileLocationContext({
        initialStorage: { 'mtb_pro_profile_location_pending_user-1': 'Ponte Caldelas, Galicia' }
    });
    context.Cloud.groupCode = 'current-group';
    await context.profileSyncPendingLocation('user-1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/collections/users/records/user-1');
    assert.equal(calls[0].method, 'PATCH');
    assert.equal(calls[0].body.homeLocation, 'Ponte Caldelas, Galicia');
    assert.equal(storage.has('mtb_pro_profile_location_pending_user-1'), false);
    assert.equal(storage.get('mtb_pro_profile_location'), 'Ponte Caldelas, Galicia');
    assert.equal(elements.get('profile-location').textContent, 'Ponte Caldelas, Galicia');
    assert.equal(context.Cloud.record.groupCode, 'current-group');
});

test('profile leaves the former account pending value queued after an account switch', async () => {
    const pendingKey = 'mtb_pro_profile_location_pending_user-1';
    const { context, storage, calls } = profileLocationContext({
        initialStorage: { [pendingKey]: 'Girona' }
    });
    let finishRequest;
    context.cloudApi = (url, method, body) => {
        calls.push({ url, method, body });
        return new Promise(resolve => { finishRequest = resolve; });
    };

    const sync = context.profileSyncPendingLocation('user-1');
    context.Cloud.uid = 'user-2';
    finishRequest({ homeLocation: 'Girona', id: 'user-1' });
    assert.equal(await sync, null);
    assert.equal(calls.length, 1);
    assert.equal(storage.get(pendingKey), 'Girona');
});

test('profile keeps the pending locality when its server changes during the PATCH', async () => {
    const pendingKey = 'mtb_pro_profile_location_pending_user-1';
    const { context, storage, calls } = profileLocationContext({
        initialStorage: { [pendingKey]: 'Girona' }
    });
    let finishRequest;
    context.cloudApi = (url, method, body, options) => {
        calls.push({ url, method, body, options });
        return new Promise(resolve => { finishRequest = resolve; });
    };

    const sync = context.profileSyncPendingLocation('user-1');
    context.Cloud.server = 'https://new.example';
    context.Cloud.authGeneration++;
    finishRequest({ homeLocation: 'Girona', id: 'user-1' });

    assert.equal(await sync, null);
    assert.equal(calls[0].options.server, 'https://old.example');
    assert.equal(storage.get(pendingKey), 'Girona');
});

test('profile restores the pending account locality as the current stored location', () => {
    const pendingKey = 'mtb_pro_profile_location_pending_user-1';
    const { context, elements, storage } = profileLocationContext({
        initialStorage: {
            mtb_pro_profile_location: 'Vigo',
            mtb_pro_profile_location_owner: 'user-2',
            [pendingKey]: 'Girona'
        }
    });
    context.profileApplyAccountLocation({ homeLocation: '' });
    assert.equal(storage.get('mtb_pro_profile_location'), 'Girona');
    assert.equal(storage.get('mtb_pro_profile_location_owner'), 'user-1');
    assert.equal(storage.get(pendingKey), 'Girona');
    context.profileRender();
    assert.equal(elements.get('profile-location').textContent, 'Girona');
    assert.equal(elements.get('profile-location-input').value, 'Girona');
});

test('profile migrates a saved device locality to the first signed-in account', async () => {
    const { context, storage, calls } = profileLocationContext({
        initialStorage: { mtb_pro_profile_location: 'Ponte Caldelas, Galicia' }
    });
    context.profileApplyAccountLocation({ homeLocation: '' });
    await context.profileSyncPendingLocation('user-1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.homeLocation, 'Ponte Caldelas, Galicia');
    assert.equal(storage.get('mtb_pro_profile_location_owner'), 'user-1');
});

test('profile honors a remote clear for a locality already associated with this account', () => {
    const { context, elements, storage } = profileLocationContext({
        initialStorage: {
            mtb_pro_profile_location: 'Girona',
            mtb_pro_profile_location_owner: 'user-1',
            'mtb_pro_profile_location_user_user-1': 'Girona'
        }
    });
    context.profileApplyAccountLocation({ homeLocation: '' });
    assert.equal(storage.has('mtb_pro_profile_location'), false);
    assert.equal(storage.has('mtb_pro_profile_location_user_user-1'), false);
    assert.equal(storage.has('mtb_pro_profile_location_pending_user-1'), false);
    assert.equal(elements.get('profile-location').textContent, 'Añade tu localidad habitual');
});

test('profile does not carry a different account locality into a new account', () => {
    const { context, elements, storage, calls } = profileLocationContext({
        initialStorage: {
            mtb_pro_profile_location: 'Ponte Caldelas, Galicia',
            mtb_pro_profile_location_owner: 'user-2'
        }
    });
    context.profileApplyAccountLocation({ homeLocation: '' });
    assert.equal(elements.get('profile-location').textContent, 'Añade tu localidad habitual');
    assert.equal(storage.has('mtb_pro_profile_location_pending_user-1'), false);
    assert.equal(calls.length, 0);
});

test('profile keeps an unconfirmed locality queued when the server does not save it', async () => {
    const pendingKey = 'mtb_pro_profile_location_pending_user-1';
    const { context, storage } = profileLocationContext({
        initialStorage: { [pendingKey]: 'Ponte Caldelas, Galicia' },
        response: { homeLocation: '' }
    });
    await assert.rejects(context.profileSyncPendingLocation('user-1'), /no confirmó la localidad/);
    assert.equal(storage.get(pendingKey), 'Ponte Caldelas, Galicia');
});

test('profile achievements only unlock from recorded mileage and elevation', () => {
    assert.deepEqual(profileBuildBadges({ rideCount: 0, distanceKm: 0, ascentM: 0, ascentSampleCount: 0 }), []);
    assert.deepEqual(profileBuildBadges({ rideCount: 1, distanceKm: 100, ascentM: 9999, ascentSampleCount: 1 })
        .map(badge => badge.title), ['Primera ruta', '100 km']);
    assert.deepEqual(profileBuildBadges({ rideCount: 12, distanceKm: 1200, ascentM: 10000, ascentSampleCount: 1 })
        .map(badge => badge.title), ['Primera ruta', '100 km', '1.000 km', '10.000 m+']);
    assert.deepEqual(profileBuildBadges({ rideCount: 12, distanceKm: 1200, ascentM: 10000, ascentSampleCount: 1 })
        .map(badge => badge.id), ['first-ride', 'distance-100', 'distance-1000', 'ascent-10000']);
    assert.deepEqual(profileBuildBadges({ rideCount: 3, distanceKm: 20, ascentM: 15000, ascentSampleCount: 0 })
        .map(badge => badge.title), ['Primera ruta']);
});

test('profile performance uses only the age-based heart-rate estimate', () => {
    const values = new Map([
        ['mtb_pro_stats_age', '34'],
        ['mtb_pro_stats_hr_max', '200'],
        ['mtb_pro_stats_ftp', '250']
    ]);
    const storage = { getItem: key => values.has(key) ? values.get(key) : null };
    assert.deepEqual(profileReadPerformance(storage), { heartRateMax: 186, ftp: 250 });

    values.set('mtb_pro_stats_age', '101');
    values.set('mtb_pro_stats_hr_max', '99');
    values.set('mtb_pro_stats_ftp', '900');
    assert.deepEqual(profileReadPerformance(storage), { heartRateMax: null, ftp: null });

    values.set('mtb_pro_stats_age', '34');
    values.set('mtb_pro_stats_hr_max', '203');
    values.set('mtb_pro_stats_hr_max_custom', '1');
    assert.deepEqual(profileReadPerformance(storage), { heartRateMax: 186, ftp: null });
});

test('profile duration uses moving time as whole hours and minutes', () => {
    assert.equal(profileFormatDuration(0), '0 h 0 min');
    assert.equal(profileFormatDuration(3660), '1 h 1 min');
});

test('profile renders account identity without external social placeholders', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const source = fs.readFileSync(path.join(root, 'app', 'profile.js'), 'utf8');
    const navigation = fs.readFileSync(path.join(root, 'app', 'navigation.js'), 'utf8');
    const cloud = fs.readFileSync(path.join(root, 'app', 'cloud.js'), 'utf8');
    const dashboardStyles = fs.readFileSync(path.join(root, 'app', 'dashboard.css'), 'utf8');
    const worker = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const prepareWeb = fs.readFileSync(path.join(root, 'scripts', 'prepare-web.js'), 'utf8');
    const pageStart = html.indexOf('<div class="page content-panel" id="page-settings">');
    const pageEnd = html.indexOf('<!-- INICIO / DASHBOARD senda-mtb -->', pageStart);
    const profilePage = html.slice(pageStart, pageEnd);
    const metricsPosition = profilePage.indexOf('class="profile-stat-grid"');
    const medalsPosition = profilePage.indexOf('id="profile-achievements"');
    const bikePosition = profilePage.indexOf('class="profile-bike-card"');
    const accountStart = profilePage.indexOf('<details class="profile-account-details"');
    const accountEnd = profilePage.indexOf('</details>', accountStart);
    const profileEditor = profilePage.indexOf('<form class="profile-editor"');
    const localityEditorEnd = profilePage.indexOf('</form>', profileEditor) + '</form>'.length;
    const localityEditor = profilePage.slice(profileEditor, localityEditorEnd);

    for (const id of [
        'profile-avatar-image', 'profile-name', 'profile-location', 'profile-total-distance',
        'profile-total-ascent', 'profile-total-time', 'profile-bike-image', 'profile-achievements',
        'profile-account-details', 'profile-account-status'
    ]) assert.ok(profilePage.includes(`id="${id}"`), `${id} must be present in Profile`);
    assert.doesNotMatch(profilePage, /Zonas de rendimiento|profile-hr-max|profile-ftp/);
    assert.match(profilePage, /<h2 id="profile-achievements-title">- MEDALLAS-<\/h2>/);
    assert.match(dashboardStyles, /\.profile-stat-grid \{[^}]*width:min\(100%,520px\);/);
    assert.match(dashboardStyles, /\.profile-stat-card \{[^}]*min-height:78px;[^}]*border-radius:6px/);
    assert.match(dashboardStyles, /\.profile-stat-label,\.profile-stat-card strong \{[^}]*text-align:center/);
    for (const [metric, image] of [['distance', 'routes-hero-mountains.webp'], ['ascent', 'profile-hero.webp'], ['time', 'stats-hero.webp']]) {
        assert.ok(dashboardStyles.includes(`.profile-stat-${metric} { background-image:linear-gradient`));
        assert.ok(dashboardStyles.includes(`url("${image}")`));
    }
    assert.match(dashboardStyles, /\.profile-badge-icon::after/);
    assert.doesNotMatch(profilePage, /<h2[^>]*>Medallas conseguidas<\/h2>/);
    assert.ok(metricsPosition < medalsPosition && medalsPosition < bikePosition);
    assert.doesNotMatch(profilePage, /profile-social-title|Facebook|Instagram|TikTok/);
    assert.doesNotMatch(profilePage, /Strava|Herramientas → Social/);
    assert.doesNotMatch(profilePage, /SERVICIOS EXTERNOS|Garmin Connect|Komoot|Próximamente/);
    assert.match(profilePage, /Se guarda en tu cuenta si has iniciado sesión/);
    assert.match(profilePage, /<label for="profile-location-input">Localidad habitual<\/label>/);
    assert.doesNotMatch(profilePage, /id="profile-edit-button"|id="acc-home-location"/);
    assert.match(profilePage, /<div class="profile-server-controls">[\s\S]*id="acc-server-status"[\s\S]*<\/div>/);
    assert.match(dashboardStyles, /\.profile-server-controls \{[^}]*flex-direction:column;[^}]*align-items:flex-end;[^}]*margin-left:auto;/);
    assert.match(dashboardStyles, /\.profile-server-controls \.profile-server-status \{ min-width:104px; justify-content:center; \}/);
    assert.match(dashboardStyles, /\.profile-server-controls \.profile-server-status \{ margin:0; \}/);
    assert.match(dashboardStyles, /\.profile-manual-sync\.is-syncing/);
    assert.match(dashboardStyles, /\.profile-account-details > summary \{[^}]*border:1px solid rgba\(22,140,255,\.21\);[^}]*border-radius:10px;[^}]*background:rgba\(22,140,255,\.08\)/);
    assert.match(dashboardStyles, /\.profile-account-details > summary:hover/);
    assert.match(profilePage, /class="profile-sync-panel"[\s\S]*id="profile-manual-sync"/);
    assert.equal((profilePage.match(/id="profile-manual-sync"/g) || []).length, 1);
    assert.doesNotMatch(profilePage, /id="acc-sync"/);
    const authFormStart = profilePage.indexOf('<form id="acc-form"');
    const authFormEnd = profilePage.indexOf('</form>', authFormStart) + '</form>'.length;
    const authForm = profilePage.slice(authFormStart, authFormEnd);
    assert.match(authForm, /id="acc-email"/);
    assert.match(authForm, /id="acc-pass"/);
    assert.match(authForm, /id="acc-password-reset-request"/);
    assert.match(authForm, /id="acc-password-reset-request-status"[^>]*role="status"/);
    assert.match(profilePage, /id="acc-password-reset-confirm"[^>]*hidden/);
    assert.match(profilePage, /id="acc-password-reset-new"/);
    assert.match(profilePage, /id="acc-password-reset-confirmation"/);
    assert.doesNotMatch(authForm, /nickname|weight|height|age|avatar|profile-location/);
    assert.match(profilePage, /id="acc-avatar-file" accept="image\/jpeg,image\/png,image\/webp"/);
    assert.match(profilePage, /id="acc-avatar-public"/);
    assert.match(profilePage, /cualquiera que conozca la URL podrá verla y descargarla/);
    assert.doesNotMatch(profilePage, /acc-register-avatar/);
    assert.doesNotMatch(profilePage, /profile-account-edit|Editar datos físicos/);
    assert.match(localityEditor, /<label for="profile-location-input">Localidad habitual<\/label>/);
    assert.match(localityEditor, /id="profile-location-input" aria-label="Localidad habitual"/);
    assert.doesNotMatch(profilePage, /Seguidores|Seguidos|Rutas compartidas/);
    assert.match(source, /profileUpdateAccountStatus/);
    assert.doesNotMatch(source, /profileRefreshSharedRoutes/);
    assert.match(navigation, /profileRender\(\)/);
    assert.ok(profileEditor > accountStart && profileEditor < accountEnd);
    assert.match(profilePage, /profile-account-details[\s\S]*Cuenta y sincronización[\s\S]*profile-sync-panel[\s\S]*acc-form[\s\S]*acc-profile-editor[\s\S]*profile-editor/);
    assert.ok(profileEditor > accountStart && profileEditor > profilePage.indexOf('id="acc-form"') && profileEditor < accountEnd);
    assert.doesNotMatch(localityEditor, /\shidden(?:=|>)/);
    assert.match(profilePage, /id="profile-account-details" open/);
    assert.doesNotMatch(profilePage, /<details class="account-options"/);
    assert.match(cloud, /profileAccountDetails\.open = !on/);
    assert.match(cloud, /profileAccountDetailsSessionState !== on/);
    assert.match(profilePage, /id="acc-status"[^>]*role="status" hidden><\/p>/);
    assert.match(cloud, /accountStatus\.hidden = !on/);
    assert.doesNotMatch(cloud, /Sin sesión: tus rutas se guardan solo en este móvil/);
    const identity = profilePage.slice(profilePage.indexOf('class="profile-identity"'), profilePage.indexOf('class="profile-account-details"'));
    assert.match(identity, /id="acc-server-status"/);
    assert.doesNotMatch(profilePage.slice(profilePage.indexOf('class="profile-account-details"'), profileEditor), /acc-server-status/);
    assert.match(navigation, /profileOpenEditorOnFirstVisit\(\)/);
    assert.ok(prepareWeb.indexOf("'app/cloud.js'") < prepareWeb.indexOf("'app/profile.js'"));
    assert.match(worker, /'app\/core\.bundle\.js'/);
});
