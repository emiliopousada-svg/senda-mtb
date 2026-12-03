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
const routesSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'routes.js'), 'utf8');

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

    assert.equal(await context.download('Bosque.gpx', '<gpx/>', 'application/gpx+xml'), true);

    assert.deepEqual(sharedFiles, [['Bosque.gpx', '<gpx/>']]);
    assert.equal(anchorCreated, false);
});

test('native GPX sharing writes a file attachment with a save/share dialog title', async () => {
    const nativeSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'native-app.mjs'), 'utf8');
    const start = nativeSource.indexOf('export async function shareFile(');
    assert.notEqual(start, -1);
    const calls = [];
    const context = vm.createContext({
        Directory: { Cache: 'cache' },
        Encoding: { UTF8: 'utf8' },
        Filesystem: {
            async mkdir(options) { calls.push(['mkdir', options]); },
            async writeFile(options) {
                calls.push(['writeFile', options]);
                return { uri: 'file:///cache/share/Bosque.gpx' };
            }
        },
        Share: { async share(options) { calls.push(['share', options]); } }
    });
    vm.runInContext(
        `${nativeSource.slice(start).replace('export async function', 'async function')}\n` +
        'globalThis.testShareFile = shareFile;',
        context
    );

    await context.testShareFile('Bosque.gpx', '<gpx/>');

    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
        ['mkdir', { path: 'share', directory: 'cache', recursive: true }],
        ['writeFile', {
            path: 'share/Bosque.gpx',
            data: '<gpx/>',
            directory: 'cache',
            encoding: 'utf8'
        }],
        ['share', {
            title: 'Bosque.gpx',
            files: ['file:///cache/share/Bosque.gpx'],
            dialogTitle: 'Guardar o compartir'
        }]
    ]);
});

test('native GPX sharing reuses an existing cache directory and propagates other errors', async () => {
    const nativeSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'native-app.mjs'), 'utf8');
    const nativeStart = nativeSource.indexOf('export async function shareFile(');
    const calls = [];
    let mkdirError = { code: 'OS-PLUG-FILE-0010' };
    const context = vm.createContext({
        Directory: { Cache: 'cache' },
        Encoding: { UTF8: 'utf8' },
        Filesystem: {
            async mkdir() { throw mkdirError; },
            async writeFile(options) { calls.push(options.path); return { uri: 'file:///cache/share/Bosque.gpx' }; }
        },
        Share: { async share(options) { calls.push(options.files[0]); } }
    });
    vm.runInContext(nativeSource.slice(nativeStart).replace('export async function', 'async function'), context);

    await context.shareFile('Bosque.gpx', '<gpx/>');
    assert.deepEqual(calls, ['share/Bosque.gpx', 'file:///cache/share/Bosque.gpx']);

    mkdirError = new Error('Storage unavailable');
    await assert.rejects(context.shareFile('Bosque.gpx', '<gpx/>'), /Storage unavailable/);
    assert.equal(calls.length, 2);
});

test('saved GPX export safely handles missing route names', async () => {
    const helperStart = routesSource.indexOf('function routeGpxFilename(route) {');
    const helperEnd = routesSource.indexOf('\nasync function shareSavedRoute(route)', helperStart);
    assert.notEqual(helperStart, -1);
    assert.notEqual(helperEnd, -1);
    const calls = [];
    const messages = [];
    const context = vm.createContext({
        routeToGpx: () => '<gpx/>',
        routeToTcx: () => '<TrainingCenterDatabase/>',
        async download(...args) { calls.push(args); return true; },
        toast(message) { messages.push(message); },
        console
    });
    vm.runInContext(routesSource.slice(helperStart, helperEnd), context);

    await context.exportSavedRouteGpx({ name: null });

    assert.deepEqual(calls, [['ruta.gpx', '<gpx/>', 'application/gpx+xml']]);
    assert.deepEqual(messages, ['Preparando archivo GPX para guardar o compartir...']);
});

test('saved TCX export uses a safe filename and the TCX media type', async () => {
    const helperStart = routesSource.indexOf('function routeGpxFilename(route) {');
    const helperEnd = routesSource.indexOf('\nasync function shareSavedRoute(route)', helperStart);
    const calls = [];
    const messages = [];
    const context = vm.createContext({
        routeToGpx: () => '<gpx/>',
        routeToTcx: () => '<TrainingCenterDatabase/>',
        async download(...args) { calls.push(args); return true; },
        toast(message) { messages.push(message); },
        console
    });
    vm.runInContext(routesSource.slice(helperStart, helperEnd), context);

    await context.exportSavedRouteTcx({ name: 'Bosque.gpx' });

    assert.deepEqual(calls, [[
        'Bosque.tcx', '<TrainingCenterDatabase/>', 'application/vnd.garmin.tcx+xml'
    ]]);
    assert.deepEqual(messages, ['Preparando archivo TCX para guardar o compartir...']);
});

test('saved TCX export explains missing times and does not download', async () => {
    const helperStart = routesSource.indexOf('function routeGpxFilename(route) {');
    const helperEnd = routesSource.indexOf('\nasync function shareSavedRoute(route)', helperStart);
    const messages = [];
    const downloads = [];
    const context = vm.createContext({
        routeToTcx() {
            const error = new Error('Esta ruta no tiene tiempos válidos en todos sus puntos. Expórtala como GPX.');
            error.code = 'TCX_MISSING_TIME';
            throw error;
        },
        async download(...args) { downloads.push(args); },
        toast(message) { messages.push(message); },
        console: { warn() {} }
    });
    vm.runInContext(routesSource.slice(helperStart, helperEnd), context);

    await context.exportSavedRouteTcx({ name: 'Bosque' });

    assert.deepEqual(downloads, []);
    assert.equal(messages.at(-1), 'Esta ruta no tiene tiempos válidos en todos sus puntos. Expórtala como GPX.');
});

test('native GPX cancellation is not reported as a successful download', async () => {
    const context = vm.createContext({
        window: {
            MTBNativeApp: {
                isNativePlatform: () => true,
                async shareFile() {
                    const error = new Error('share canceled');
                    error.name = 'AbortError';
                    throw error;
                }
            }
        },
        console: { warn() {} },
        toast() {}
    });
    vm.runInContext(source.slice(start, end), context);

    assert.equal(await context.download('Bosque.gpx', '<gpx/>', 'application/gpx+xml'), false);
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

    assert.equal(await context.download('Bosque.gpx', '<gpx/>', 'application/gpx+xml'), true);

    assert.equal(anchors.length, 1);
    assert.equal(anchor.href, 'blob:route');
    assert.equal(anchor.download, 'Bosque.gpx');
    assert.equal(anchor.clicked, true);
    assert.equal(anchor.removed, true);
    assert.deepEqual(revokedUrls, ['blob:route']);
});
