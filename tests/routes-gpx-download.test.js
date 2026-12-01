'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'config.js'), 'utf8');
const start = source.indexOf('async function download(');
const end = source.indexOf('\n// ============================================================', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);

test('native GPX download delegates to the Capacitor file-sharing bridge', async () => {
    const sharedFiles = [];
    let anchorCreated = false;
    const context = vm.createContext({
        window: {
            MTBNativeApp: {
                isNativePlatform: () => true,
                async shareFile(...args) { sharedFiles.push(args); }
            }
        },
        document: {
            createElement() {
                anchorCreated = true;
                return {};
            }
        },
        toast() {},
        console
    });
    vm.runInContext(source.slice(start, end), context);

    await context.download('Bosque.gpx', '<gpx/>', 'application/gpx+xml');

    assert.deepEqual(sharedFiles, [['Bosque.gpx', '<gpx/>']]);
    assert.equal(anchorCreated, false);
});

test('web GPX download still uses a downloadable blob link', async () => {
    const anchors = [];
    const revokedUrls = [];
    const anchor = {
        click() { this.clicked = true; },
        remove() { this.removed = true; }
    };
    const context = vm.createContext({
        window: {},
        URL: {
            createObjectURL(blob) {
                assert.equal(blob.type, 'application/gpx+xml');
                return 'blob:route';
            },
            revokeObjectURL(url) { revokedUrls.push(url); }
        },
        Blob,
        document: {
            createElement() { return anchor; },
            body: { appendChild(element) { anchors.push(element); } }
        },
        setTimeout(callback) { callback(); },
        toast() {},
        console
    });
    vm.runInContext(source.slice(start, end), context);

    await context.download('Bosque.gpx', '<gpx/>', 'application/gpx+xml');

    assert.equal(anchors.length, 1);
    assert.equal(anchor.href, 'blob:route');
    assert.equal(anchor.download, 'Bosque.gpx');
    assert.equal(anchor.clicked, true);
    assert.equal(anchor.removed, true);
    assert.deepEqual(revokedUrls, ['blob:route']);
});
