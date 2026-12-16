'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function pendingAvatarKey(server, uid = 'user-1') {
    return `mtb_pro_avatar_pending_${JSON.stringify([server, uid])}`;
}

function pendingAvatarBlobKey(server, uid = 'user-1') {
    return `mtb_pro_avatar_idb_pending_${JSON.stringify([server, uid])}`;
}

function avatarIdentity(server, uid = 'user-1') {
    return JSON.stringify([server, uid]);
}

function avatarCacheKey(server, uid = 'user-1') {
    return `mtb_pro_avatar_${encodeURIComponent(avatarIdentity(server, uid))}`;
}

function avatarRemoteKey(server, uid = 'user-1') {
    return `mtb_pro_avatar_remote_${encodeURIComponent(avatarIdentity(server, uid))}`;
}

function avatarDbCacheKey(server, uid = 'user-1') {
    return `avatar-cache:${avatarIdentity(server, uid)}`;
}

function avatarDbStub() {
    const values = new Map();
    return {
        values,
        DB: {
            run(_store, _mode, operation) {
                return Promise.resolve(operation({
                    get(key) { return values.get(key); },
                    put(value, key) { values.set(key, value); },
                    delete(key) { values.delete(key); }
                }));
            }
        }
    };
}

function accountProfileContext({ pendingValue = null, warnings = [] } = {}) {
    const inputs = {
        'acc-profile-weight': { value: '' },
        'acc-profile-age': { value: '' }
    };
    const appliedLocations = [];
    const context = vm.createContext({
        Cloud: { uid: 'user-1', server: 'server-1' },
        document: { activeElement: null },
        $: id => inputs[id] || null,
        localStorage: { getItem: () => pendingValue },
        console: { warn(...args) { warnings.push(args); } },
        profileApplyAccountLocation: record => appliedLocations.push(record.homeLocation || ''),
        statsApplyAccountProfile() {}
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );
    return { context, inputs, appliedLocations };
}

test('account profile treats PocketBase zero defaults as unset', () => {
    const { context, inputs } = accountProfileContext();

    context.renderAccountProfile({ weightKg: 0, age: 0 });
    assert.equal(inputs['acc-profile-weight'].value, '');
    assert.equal(inputs['acc-profile-age'].value, '');

    context.renderAccountProfile({ weightKg: 72.5, age: 34 }, true);
    assert.equal(inputs['acc-profile-weight'].value, '72.5');
    assert.equal(inputs['acc-profile-age'].value, '34');
});

test('account profile applies the saved locality even without performance fields', () => {
    const { context, inputs, appliedLocations } = accountProfileContext();
    context.renderAccountProfile({ homeLocation: 'Ponte Caldelas, Galicia' });
    assert.deepEqual(appliedLocations, ['Ponte Caldelas, Galicia']);
    assert.equal(inputs['acc-profile-weight'].value, '');
    assert.equal(inputs['acc-profile-age'].value, '');
});

test('account profile restores the avatar public-consent setting', () => {
    const { context, inputs } = accountProfileContext();
    inputs['acc-avatar-public'] = { checked: false };

    context.renderAccountProfile({ avatarPublic: true });

    assert.equal(inputs['acc-avatar-public'].checked, true);
});

test('corrupt pending account profile falls back to server data and reports the read error', () => {
    const warnings = [];
    const { context, inputs } = accountProfileContext({ pendingValue: '{invalid', warnings });

    context.renderAccountProfile({ weightKg: 72, age: 34 });

    assert.equal(inputs['acc-profile-weight'].value, '72');
    assert.equal(inputs['acc-profile-age'].value, '34');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][0], /perfil pendiente/);
});

test('account avatar URL works before cloud.js defines Cloud', () => {
    const storage = {
        mtb_pro_server: 'server-1',
        mtb_pro_uid: 'user-1',
        [avatarCacheKey('server-1')]: 'data:image/jpeg;base64,avatar'
    };
    const context = vm.createContext({
        document: { activeElement: null },
        $: () => null,
        localStorage: { getItem: key => storage[key] ?? null }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );
    assert.equal(context.getAccountAvatarUrl(), 'data:image/jpeg;base64,avatar');
});

test('account avatar uses the app icon when no uploaded avatar exists', () => {
    const context = vm.createContext({
        Cloud: { uid: 'user-1' },
        localStorage: { getItem: () => null }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );

    assert.equal(context.getAccountAvatarUrl(), 'icon-512.png');
    context.Cloud.uid = '';
    assert.equal(context.getAccountAvatarUrl(), 'icon-512.png');
});

test('pending account avatar remains pending while the device is offline', async () => {
    const context = vm.createContext({
        Cloud: { uid: 'user-1' },
        navigator: { onLine: false },
        localStorage: { getItem() { return null; } }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );

    assert.equal(await context.syncPendingAccountAvatar(), false);
});

test('avatar image processing caps the encoded image at 256 pixels', async () => {
    let canvasSize;
    const context = vm.createContext({
        createImageBitmap: async () => ({
            width: 1024,
            height: 512,
            close() {}
        }),
        document: {
            createElement() {
                return {
                    getContext: () => ({ drawImage() {} }),
                    toBlob(callback) {
                        callback(new Blob(['avatar'], { type: 'image/jpeg' }));
                    },
                    set width(value) { this._width = value; },
                    get width() { return this._width; },
                    set height(value) {
                        this._height = value;
                        canvasSize = [this._width, value];
                    },
                    get height() { return this._height; }
                };
            }
        },
        Blob
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );

    await context.accountAvatarToJpeg({ type: 'image/jpeg', size: 100 });

    assert.deepEqual(canvasSize, [256, 128]);
});

test('account avatar preview URLs are recreated and revoked with the account page lifecycle', () => {
    const input = { files: [{ name: 'avatar.jpg' }] };
    const image = { src: '', hidden: false };
    const placeholder = { hidden: true };
    const created = [];
    const revoked = [];
    let urlId = 0;
    const storage = new Map([
        ['mtb_pro_uid', 'user-1'],
        ['mtb_pro_server', 'server-1'],
        [avatarCacheKey('server-1'), 'cached-avatar']
    ]);
    const context = vm.createContext({
        Cloud: { uid: 'user-1', server: 'server-1' },
        URL: {
            createObjectURL() {
                const url = `blob:avatar-${++urlId}`;
                created.push(url);
                return url;
            },
            revokeObjectURL(url) { revoked.push(url); }
        },
        window: { addEventListener() {} },
        document: { activeElement: null },
        $: id => id === 'acc-avatar-file' ? input
            : id === 'acc-avatar-image' ? image
                : id === 'acc-avatar-placeholder' ? placeholder : null,
        localStorage: {
            getItem(key) { return storage.get(key) || null; }
        }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );

    context.accountAvatarRestorePreview();
    assert.equal(image.src, 'blob:avatar-1');
    context.accountAvatarDisposePreview();
    assert.deepEqual(revoked, ['blob:avatar-1']);
    assert.equal(image.src, 'cached-avatar');
    context.accountAvatarRestorePreview();
    assert.equal(image.src, 'blob:avatar-2');
    assert.deepEqual(created, ['blob:avatar-1', 'blob:avatar-2']);
});

test('deleting an account clears only its avatar cache when another server has the same UID', async () => {
    const db = avatarDbStub();
    db.values.set(avatarDbCacheKey('server-1'), 'data:image/jpeg;base64,deleted');
    db.values.set(avatarDbCacheKey('server-2'), 'data:image/jpeg;base64,other-server');
    const storage = new Map([
        ['mtb_pro_avatar_last_identity', avatarIdentity('server-1')],
        [avatarCacheKey('server-1'), 'data:image/jpeg;base64,deleted'],
        [avatarRemoteKey('server-1'), 'avatar.jpg'],
        [avatarCacheKey('server-2'), 'data:image/jpeg;base64,other-server'],
        [avatarRemoteKey('server-2'), 'other-server.jpg'],
        [pendingAvatarKey('server-1'), '{"avatar":"pending"}'],
        [pendingAvatarKey('server-2'), '{"avatar":"other-server"}'],
    ]);
    const image = { src: '', hidden: false };
    const placeholder = { hidden: true };
    const context = vm.createContext({
        Cloud: { uid: 'user-1', server: 'server-1' },
        DB: db.DB,
        document: { activeElement: null },
        $: id => id === 'acc-avatar-image' ? image : id === 'acc-avatar-placeholder' ? placeholder : null,
        localStorage: {
            getItem(key) { return storage.get(key) || null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );
    vm.runInContext(
        `accountAvatarUrlCache.set(${JSON.stringify(avatarIdentity('server-2'))}, 'data:image/jpeg;base64,other-server')`,
        context
    );

    await context.clearDeletedAccountAvatar('user-1');

    assert.equal(storage.has('mtb_pro_avatar_last_identity'), false);
    assert.equal(storage.has(avatarCacheKey('server-1')), false);
    assert.equal(storage.has(avatarRemoteKey('server-1')), false);
    assert.equal(storage.has(avatarCacheKey('server-2')), true);
    assert.equal(storage.has(avatarRemoteKey('server-2')), true);
    assert.equal(db.values.has(avatarDbCacheKey('server-1')), false);
    assert.equal(db.values.has(avatarDbCacheKey('server-2')), true);
    assert.equal(storage.has(pendingAvatarKey('server-1')), false);
    assert.equal(storage.has(pendingAvatarKey('server-2')), true);
    assert.equal(vm.runInContext(
        `accountAvatarUrlCache.has(${JSON.stringify(avatarIdentity('server-2'))})`,
        context
    ), true);
    assert.equal(context.getAccountAvatarUrl(), 'icon-512.png');
});

test('physical profile can still be saved when the avatar editor is absent', async () => {
    const storage = new Map();
    const save = {
        disabled: false,
        addEventListener(type, listener) {
            if (type === 'click') this.onClick = listener;
        }
    };
    const inputs = {
        'acc-profile-save': save,
        'acc-profile-weight': { value: '72' },
        'acc-profile-height': { value: '178' },
        'acc-profile-age': { value: '34' }
    };
    const context = vm.createContext({
        Cloud: { uid: 'user-1', server: 'server-1' },
        $: id => inputs[id] || null,
        document: { activeElement: null },
        localStorage: {
            getItem(key) { return storage.get(key) || null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        },
        navigator: { onLine: false },
        renderAccountAvatar() {},
        statsApplyAccountProfile() {},
        toast() {},
        console: { warn() {} }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );
    context.initAccountAvatar();

    await save.onClick();

    const pending = JSON.parse(storage.get(pendingAvatarKey('server-1')));
    assert.equal(pending.avatarStored, false);
    assert.equal(pending.weightKg, '72');
    assert.equal(pending.heightCm, '178');
    assert.equal(pending.age, '34');
    assert.equal(pending.server, 'server-1');
    assert.equal(save.disabled, false);
});

test('profile save records explicit public-avatar consent and reuses the local image', async () => {
    const storage = new Map([
        [pendingAvatarKey('server-a'), JSON.stringify({ server: 'server-a', avatar: 'other-server-avatar' })]
    ]);
    const db = avatarDbStub();
    db.values.set(avatarDbCacheKey('server-1'), 'data:image/jpeg;base64,private-avatar');
    const save = {
        disabled: false,
        addEventListener(type, listener) {
            if (type === 'click') this.onClick = listener;
        }
    };
    const inputs = {
        'acc-profile-save': save,
        'acc-profile-weight': { value: '' },
        'acc-profile-height': { value: '' },
        'acc-profile-age': { value: '' },
        'acc-avatar-public': { checked: true }
    };
    const context = vm.createContext({
        Cloud: { uid: 'user-1', server: 'server-1' },
        DB: db.DB,
        $: id => inputs[id] || null,
        document: { activeElement: null },
        localStorage: {
            getItem(key) { return storage.get(key) || null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        },
        navigator: { onLine: false },
        renderAccountAvatar() {},
        statsApplyAccountProfile() {},
        toast() {},
        console: { warn() {} }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );
    context.initAccountAvatar();

    await save.onClick();

    const pending = JSON.parse(storage.get(pendingAvatarKey('server-1')));
    assert.equal(pending.avatarStored, true);
    assert.equal(db.values.get(`avatar-pending:${JSON.stringify(['server-1', 'user-1'])}`),
        'data:image/jpeg;base64,private-avatar');
    assert.equal(storage.has(pendingAvatarBlobKey('server-1')), false);
    assert.equal(pending.avatarPublic, true);
    assert.equal(pending.server, 'server-1');
    assert.equal(storage.has(pendingAvatarKey('server-a')), true);
});

test('avatar sync uploads public copies only with consent and removes them after opt-out', async () => {
    for (const avatarPublic of [true, false]) {
        const db = avatarDbStub();
        db.values.set(`avatar-pending:${JSON.stringify(['server-1', 'user-1'])}`,
            'data:image/jpeg;base64,avatar');
        const storage = new Map([
            [
                pendingAvatarKey('server-1'),
                JSON.stringify({ server: 'server-1', avatarStored: true, avatarPublic })
            ],
            [
                pendingAvatarKey('server-a'),
                JSON.stringify({ server: 'server-a', avatar: 'data:image/jpeg;base64,other' })
            ]
        ]);
        let upload;
        const context = vm.createContext({
            Blob,
            Cloud: { uid: 'user-1', server: 'server-1' },
            DB: db.DB,
            FormData,
            localStorage: {
                getItem(key) { return storage.get(key) || null; },
                setItem(key, value) { storage.set(key, String(value)); },
                removeItem(key) { storage.delete(key); }
            },
            navigator: { onLine: true },
            fetch: async () => ({ async blob() { return new Blob(['avatar'], { type: 'image/jpeg' }); } }),
            async cloudApi(_url, _method, body) {
                upload = body;
                return { avatar: 'private.jpg' };
            },
            renderAccountProfile() {}
        });
        vm.runInContext(
            fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
            context
        );

        await context.syncPendingAccountAvatarNow();

        assert.equal(upload.get('avatar').name, 'avatar.jpg');
        assert.equal(upload.get('avatarPublic'), String(avatarPublic));
        if (avatarPublic) {
            assert.equal(upload.get('publicAvatar').name, 'avatar.jpg');
            assert.equal(upload.get('publicAvatar-'), null);
        } else {
            assert.equal(upload.get('publicAvatar'), null);
            assert.equal(upload.get('publicAvatar-'), '');
        }
        assert.equal(storage.has(pendingAvatarKey('server-1')), false);
        assert.equal(db.values.has(`avatar-pending:${JSON.stringify(['server-1', 'user-1'])}`), false);
        assert.equal(storage.has(pendingAvatarKey('server-a')), true);
    }
});

test('an unowned legacy avatar does not block remote avatars or cross server boundaries', async () => {
    const storage = new Map([[
        pendingAvatarKey('server-a'),
        JSON.stringify({ server: 'server-a', avatar: 'data:image/jpeg;base64,private-avatar' })
    ], [
        'mtb_pro_avatar_pending_user-1',
        JSON.stringify({ avatar: 'data:image/jpeg;base64,unowned-legacy-avatar' })
    ], [
        avatarCacheKey('server-b'),
        'cached-remote-avatar'
    ], [
        avatarRemoteKey('server-b'),
        'avatar.jpg:version-1'
    ]]);
    let apiCalls = 0;
    const context = vm.createContext({
        Cloud: { uid: 'user-1', server: 'server-b', authGeneration: 1 },
        localStorage: {
            getItem(key) { return storage.get(key) || null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        },
        navigator: { onLine: true },
        async cloudApi() { apiCalls++; return {}; }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );

    assert.equal(await context.syncPendingAccountAvatarNow({ avatar: 'avatar.jpg', updated: 'version-1' }), true);
    assert.equal(apiCalls, 0);
    assert.equal(storage.has(pendingAvatarKey('server-a')), true);
    assert.equal(storage.has('mtb_pro_avatar_pending_user-1'), true);
});

test('pending avatar signal is regenerated only for its active server and account', () => {
    const storage = new Map([[
        pendingAvatarKey('server-a'),
        JSON.stringify({ server: 'server-a', avatar: 'data:image/jpeg;base64,avatar' })
    ]]);
    const enqueued = [];
    const context = vm.createContext({
        Cloud: { uid: 'user-1', server: 'server-a', loggedIn: () => true },
        localStorage: { getItem(key) { return storage.get(key) || null; } },
        syncOutboxEnqueue: item => enqueued.push(item)
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );

    assert.equal(context.enqueueActiveAccountAvatarIfPending(), true);
    context.Cloud.server = 'server-b';
    assert.equal(context.enqueueActiveAccountAvatarIfPending(), false);
    assert.deepEqual(enqueued.map(item => item.key), [JSON.stringify(['server-a', 'user-1'])]);
});

test('private legacy avatar downloads use a PocketBase file token', async () => {
    const storage = new Map();
    const db = avatarDbStub();
    let requestOptions;
    const requestUrls = [];
    const tokenRequests = [];
    const context = vm.createContext({
        AbortController,
        Blob,
        Cloud: {
            uid: 'user-1',
            server: 'https://server.example',
        },
        DB: db.DB,
        FileReader: class {
            readAsDataURL() {
                this.result = 'data:image/jpeg;base64,private-avatar';
                this.onload();
            }
        },
        document: { activeElement: null },
        $: () => null,
        localStorage: {
            getItem(key) { return storage.get(key) || null; },
            setItem(key, value) { storage.set(key, String(value)); },
            removeItem(key) { storage.delete(key); }
        },
        async cloudApi(url, method, body, options) {
            tokenRequests.push({ url, method, body, options });
            return { token: `file-token-${tokenRequests.length}` };
        },
        async fetch(url, options) {
            requestUrls.push(url);
            requestOptions = options;
            return {
                ok: true,
                async blob() { return new Blob(['avatar'], { type: 'image/jpeg' }); }
            };
        },
        async accountAvatarDataUrl() { return 'data:image/jpeg;base64,private-avatar'; },
        updateGpsAvatarMarkers() {},
        dashboardUpdateGreeting() {},
        setTimeout,
        clearTimeout
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'account-avatar.js'), 'utf8'),
        context
    );

    await context.cacheRemoteAccountAvatar({ avatar: 'private.jpg', updated: 'version-1' });
    await context.cacheRemoteAccountAvatar({ avatar: 'private.jpg', updated: 'version-2' });

    assert.deepEqual(tokenRequests.map(request => [request.url, request.method, request.options.server]), [
        ['/api/files/token', 'POST', 'https://server.example'],
        ['/api/files/token', 'POST', 'https://server.example']
    ]);
    assert.equal(requestUrls.length, 2);
    assert.equal(new URL(requestUrls[0]).searchParams.get('thumb'), '256x256');
    assert.equal(new URL(requestUrls[0]).searchParams.get('token'), 'file-token-1');
    assert.equal(new URL(requestUrls[1]).searchParams.get('token'), 'file-token-2');
    assert.equal(requestOptions.headers, undefined);
    assert.equal(storage.get(avatarRemoteKey('https://server.example')), 'private.jpg:version-2');
    assert.equal(storage.has(avatarCacheKey('https://server.example')), false);
    assert.equal(db.values.get(avatarDbCacheKey('https://server.example')), 'data:image/jpeg;base64,private-avatar');
});
