'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-photos.js'), 'utf8');
const start = source.indexOf('async function saveRoutePhotoToPhone(');
const end = source.indexOf('\nfunction routePoiPopupContent(', start);

test('Android route photo capture can resolve the camera and share its temporary picture', () => {
    const root = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const manifest = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    const filePaths = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'main', 'res', 'xml', 'file_paths.xml'), 'utf8');
    assert.match(html, /id="route-photo-input"[^>]*accept="image\/\*"[^>]*capture="environment"/);
    assert.match(manifest, /<queries>[\s\S]*?<action android:name="android\.media\.action\.IMAGE_CAPTURE"/);
    assert.match(filePaths, /<external-files-path\s+name="camera_photos"\s+path="Pictures\/"\s*\/>/);
    assert.match(filePaths, /<cache-path\s+name="shared_files"\s+path="share\/"\s*\/>/);
});

function createPhotoSaver(platform, filesystem) {
    const context = vm.createContext({
        crypto: webcrypto,
        window: {
            Capacitor: {
                isNativePlatform: () => true,
                getPlatform: () => platform,
                Plugins: { Filesystem: filesystem }
            }
        },
        FileReader: class {
            readAsDataURL() {
                this.result = 'data:image/jpeg;base64,dGVzdA==';
                this.onload();
            }
        },
        Date,
        Math
    });
    vm.runInContext(
        `${source.slice(start, end)}\nglobalThis.saveRoutePhotoToPhone = saveRoutePhotoToPhone;`,
        context
    );
    return context.saveRoutePhotoToPhone;
}

test('Android photo copy does not require legacy public storage permission', async () => {
    const calls = [];
    const savePhoto = createPhotoSaver('android', {
        async checkPermissions() {
            calls.push('check');
            return { publicStorage: 'denied' };
        },
        async requestPermissions() {
            calls.push('request');
            return { publicStorage: 'denied' };
        },
        async writeFile(options) {
            calls.push(['write', options.directory]);
        }
    });

    const filePath = await savePhoto(
        { name: 'poi.jpg', type: 'image/jpeg' },
        '2026-12-02T09:00:00.000Z',
        new Date('2026-12-02T09:30:00.000Z')
    );

    assert.match(filePath, /^MTB Camboya PRO\/Rutas\/2026-12-02\/foto-/);
    assert.deepEqual(calls, [['write', 'DOCUMENTS']]);
});

test('non-Android photo copy still requests denied storage permission', async () => {
    const calls = [];
    const savePhoto = createPhotoSaver('ios', {
        async checkPermissions() {
            calls.push('check');
            return { publicStorage: 'denied' };
        },
        async requestPermissions() {
            calls.push('request');
            return { publicStorage: 'denied' };
        },
        async writeFile() {
            calls.push('write');
        }
    });

    await assert.rejects(
        savePhoto(
            { name: 'poi.jpg', type: 'image/jpeg' },
            '2026-12-02T09:00:00.000Z',
            new Date('2026-12-02T09:30:00.000Z')
        ),
        /No se concedió permiso/
    );
    assert.deepEqual(calls, ['check', 'request']);
});
