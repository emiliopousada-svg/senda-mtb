'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('keeps parsed FIT positions, altitude, time and heart rate', async () => {
    const { fitRecordsToSegments } = await import('../src/fit-parser.mjs');
    const lat = 40;
    const lon = -3;
    const timestamp = new Date('2026-01-01T00:00:00Z');
    const segments = fitRecordsToSegments([
        { position_lat: lat, position_long: lon, altitude: 650, timestamp, heart_rate: 120 },
        { position_lat: lat + 0.001, position_long: lon + 0.001, altitude: 655, timestamp: new Date(timestamp.getTime() + 10000), heart_rate: 130 }
    ]);

    assert.equal(segments.length, 1);
    assert.ok(Math.abs(segments[0][0][0] - 40) < 0.0001);
    assert.ok(Math.abs(segments[0][0][1] + 3) < 0.0001);
    assert.equal(segments[0][0][2], 650);
    assert.equal(segments[0][0][3], timestamp.getTime());
    assert.equal(segments[0][0][4], 120);
});

test('splits FIT tracks across long recording gaps and rejects invalid points', async () => {
    const { fitRecordsToSegments } = await import('../src/fit-parser.mjs');
    const start = new Date('2026-01-01T00:00:00Z');
    const points = [
        { position_lat: 1, position_long: 1, timestamp: start },
        { position_lat: 2, position_long: 2, timestamp: new Date(start.getTime() + 1000) },
        { position_lat: 3, position_long: 3, timestamp: new Date(start.getTime() + 6 * 60 * 1000) }
    ];

    const segments = fitRecordsToSegments(points);
    assert.equal(segments.length, 2);
    assert.deepEqual(segments.map(segment => segment.length), [2, 1]);
    assert.throws(() => fitRecordsToSegments([{ positionLat: 1, positionLong: 1 }]), /suficientes puntos/);
});

test('reports malformed FIT data as a readable error', async () => {
    const { parseFitFile } = await import('../src/fit-parser.mjs');
    await assert.rejects(
        parseFitFile(new ArrayBuffer(16)),
        /no se pudo leer el archivo FIT: Incorrect header size/
    );
});

test('FIT route parsing loads its library on demand', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-files.js'), 'utf8');
    const start = source.indexOf('async function parseFitTrack(');
    const end = source.indexOf('\nfunction buildImportedRoute(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const loads = [];
    let context;
    context = vm.createContext({
        async loadAppLibrary(name) {
            loads.push(name);
            context.MTBFit = { parseFitFile: buffer => buffer.byteLength };
        }
    });
    vm.runInContext(source.slice(start, end), context);

    assert.equal(await context.parseFitTrack(new ArrayBuffer(16)), 16);
    assert.equal(await context.parseFitTrack(new ArrayBuffer(8)), 8);
    assert.deepEqual(loads, ['fit']);
});

test('GPX parsing runs in a worker and terminates it after receiving the result', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-files.js'), 'utf8');
    const start = source.indexOf('function parseTrackInWorker(');
    const end = source.indexOf('\nasync function parseFitTrack(', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    let worker;
    class FakeWorker {
        constructor(url) {
            this.url = String(url);
            worker = this;
        }
        postMessage(message) {
            this.message = message;
            this.onmessage({ data: { parsed: { name: 'route', segs: [] } } });
        }
        terminate() { this.terminated = true; }
    }
    const context = vm.createContext({
        Worker: FakeWorker,
        URL,
        document: { baseURI: 'https://example.test/index.html' },
        console: { warn() {} },
        parseTrack() { throw new Error('Main-thread parser should not run.'); }
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.parseTrackInWorker = parseTrackInWorker;`, context);

    const result = await context.parseTrackInWorker('<gpx/>', 'route.gpx');

    assert.deepEqual(JSON.parse(JSON.stringify(result)), { name: 'route', segs: [] });
    assert.equal(worker.url, 'https://example.test/app/route-files-worker.js');
    assert.deepEqual(JSON.parse(JSON.stringify(worker.message)), { text: '<gpx/>', fname: 'route.gpx' });
    assert.equal(worker.terminated, true);
});

test('GPX parser falls back to the main thread if the worker has no DOMParser', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-files.js'), 'utf8');
    const start = source.indexOf('function parseTrackInWorker(');
    const end = source.indexOf('\nasync function parseFitTrack(', start);
    let fallbackUsed = false;
    class FakeWorker {
        postMessage() { this.onmessage({ data: { fallback: true } }); }
        terminate() { this.terminated = true; }
    }
    const context = vm.createContext({
        Worker: FakeWorker,
        URL,
        document: { baseURI: 'https://example.test/index.html' },
        console: { warn() {} },
        parseTrack(text, filename) {
            fallbackUsed = true;
            return { name: filename, segs: [[text]] };
        }
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.parseTrackInWorker = parseTrackInWorker;`, context);

    const result = await context.parseTrackInWorker('<gpx/>', 'route.gpx');

    assert.equal(fallbackUsed, true);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { name: 'route.gpx', segs: [['<gpx/>']] });
});

test('route parser falls back to the main thread when the worker fails to load', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-files.js'), 'utf8');
    const start = source.indexOf('function parseTrackInWorker(');
    const end = source.indexOf('\nasync function parseFitTrack(', start);
    let fallbackUsed = false;
    let worker;
    class FakeWorker {
        constructor() { worker = this; }
        postMessage() {
            this.onerror({ message: 'worker script unavailable' });
        }
        terminate() { this.terminated = true; }
    }
    const context = vm.createContext({
        Worker: FakeWorker,
        URL,
        document: { baseURI: 'https://example.test/index.html' },
        console: { warn() {} },
        parseTrack(text, filename) {
            fallbackUsed = true;
            return { name: filename, segs: [[text]] };
        }
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.parseTrackInWorker = parseTrackInWorker;`, context);

    const result = await context.parseTrackInWorker('<gpx/>', 'route.gpx');

    assert.equal(fallbackUsed, true);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { name: 'route.gpx', segs: [['<gpx/>']] });
    assert.equal(worker.terminated, true);
});
