'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const routeFilesSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-files.js'), 'utf8');
const start = routeFilesSource.indexOf('function isValidRoutePointGeo(');
const end = routeFilesSource.indexOf('\nfunction xmlLocalName(', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);

test('multi-route GPX export contains every route as a separate escaped track', () => {
    const context = vm.createContext({
        xmlEsc(value) {
            return String(value).replace(/[<>&'"]/g, character => ({
                '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'
            })[character]);
        }
    });
    vm.runInContext(routeFilesSource.slice(start, end), context);

    const gpx = context.routesToGpx([
        { name: 'Ridge & trail', points: [[40, -3, 100, null, null, null]] },
        { name: 'Forest', points: [[41, -4, 200, null, null, null]] }
    ]);

    assert.equal((gpx.match(/<trk>/g) || []).length, 2);
    assert.match(gpx, /<name>Ridge &amp; trail<\/name>/);
    assert.match(gpx, /<name>Forest<\/name>/);
    assert.equal((gpx.match(/<gpx\b/g) || []).length, 1);
    assert.equal((gpx.match(/<\/gpx>/g) || []).length, 1);
});

test('GPX export preserves track breaks and rejects invalid geographic ranges', () => {
    const context = vm.createContext({
        xmlEsc: String
    });
    vm.runInContext(routeFilesSource.slice(start, end), context);

    const gpx = context.routeToGpx({
        name: 'GPS route',
        points: [[40, -3, 100, null, null, null], null, [41, -4, 200, null, null, null]]
    });
    assert.doesNotMatch(gpx, /lat="null"|lon="null"/);
    assert.equal((gpx.match(/<trkseg>/g) || []).length, 2);

    assert.throws(
        () => context.routeToGpx({ name: 'Bad', points: [[91, -3, 100, null, null, null]] }),
        /coordenadas o altitudes no válidas/
    );
});

test('GPX export preserves heart-rate, cadence and power sensor values', () => {
    const context = vm.createContext({ xmlEsc: String });
    vm.runInContext(routeFilesSource.slice(start, end), context);
    const gpx = context.routeToGpx({
        name: 'Sensors',
        points: [[40, -3, 100, 1000, 145, null, 22, 90, 220]]
    });
    assert.match(gpx, /<gpxtpx:hr>145<\/gpxtpx:hr>/);
    assert.match(gpx, /<gpxtpx:cad>90<\/gpxtpx:cad>/);
    assert.match(gpx, /<gpxtpx:watts>220<\/gpxtpx:watts>/);
});

test('GPX export preserves zero cadence and omits invalid altitude', () => {
    const context = vm.createContext({ xmlEsc: String });
    vm.runInContext(routeFilesSource.slice(start, end), context);
    const gpx = context.routeToGpx({
        name: 'Sensor zero',
        points: [[40, -3, 9500, 1000, null, null, null, 0, 0]]
    });
    assert.match(gpx, /<gpxtpx:cad>0<\/gpxtpx:cad>/);
    assert.match(gpx, /<gpxtpx:watts>0<\/gpxtpx:watts>/);
    assert.doesNotMatch(gpx, /<ele>/);

    assert.throws(
        () => context.routeToGpx({ name: 'Invalid', points: [[null, -3, 100, null]] }),
        /coordenadas o altitudes no válidas/
    );
});

test('TCX course export escapes names, preserves track breaks and includes every time', () => {
    const context = vm.createContext({
        xmlEsc(value) {
            return String(value).replace(/[<>&'\"]/g, character => ({
                '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '\"': '&quot;'
            })[character]);
        }
    });
    vm.runInContext(routeFilesSource.slice(start, end), context);

    const tcx = context.routeToTcx({
        name: 'Ridge & trail',
        points: [
            [40, -3, 100, Date.parse('2026-01-02T03:04:05.000Z'), 150, null],
            null,
            [41, -4, 200, Date.parse('2026-01-02T03:05:05.000Z'), null, 1]
        ]
    });

    assert.match(tcx, /<Name>Ridge &amp; trail<\/Name>/);
    assert.equal((tcx.match(/<Track>/g) || []).length, 2);
    assert.equal((tcx.match(/<Trackpoint>/g) || []).length, 2);
    assert.match(tcx, /<Time>2026-01-02T03:04:05\.000Z<\/Time>/);
    assert.match(tcx, /<Time>2026-01-02T03:05:05\.000Z<\/Time>/);
    assert.equal((tcx.match(/<Time>/g) || []).length, 2);
    assert.match(tcx, /<AltitudeMeters>100<\/AltitudeMeters>/);
    assert.match(tcx, /<HeartRateBpm><Value>150<\/Value><\/HeartRateBpm>/);
});

test('TCX course export rejects missing or invalid times on GPS points', () => {
    const context = vm.createContext({ xmlEsc: String });
    vm.runInContext(routeFilesSource.slice(start, end), context);
    for (const time of [
        null, undefined, NaN, Infinity, 8640000000000001,
        Date.parse('0000-01-01T00:00:00.000Z'), Date.parse('+010000-01-01T00:00:00.000Z')
    ]) {
        assert.throws(
            () => context.routeToTcx({ points: [[40, -3, null, Date.now()], [41, -4, null, time]] }),
            error => error.code === 'TCX_MISSING_TIME' && /GPX/.test(error.message)
        );
    }
});

test('TCX course export rejects routes without valid GPS points', () => {
    const context = vm.createContext({ xmlEsc: String });
    vm.runInContext(routeFilesSource.slice(start, end), context);
    assert.throws(() => context.routeToTcx({ points: [null, [NaN, -3]] }), /no contiene puntos GPS/);
});
