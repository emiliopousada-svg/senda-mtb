'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'route-files.js'), 'utf8');
const start = source.indexOf('const MAX_IMPORTED_TRACK_POINTS =');
const end = source.indexOf('\nfunction parseTrackInWorker(', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);

function descendants(element) {
    return element.children.flatMap(child => [child, ...descendants(child)]);
}

class XmlElement {
    constructor(localName, textContent = '', attributes = {}) {
        this.localName = localName;
        this.nodeName = localName;
        this.textContent = textContent;
        this.attributes = attributes;
        this.children = [];
    }

    append(child) {
        this.children.push(child);
        return child;
    }

    getElementsByTagNameNS(_namespace, localName) {
        return descendants(this).filter(element =>
            localName === '*' || element.localName === localName
        );
    }

    getElementsByTagName(name) {
        return descendants(this).filter(element => element.nodeName === name);
    }

    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
            ? this.attributes[name]
            : null;
    }
}

test('GPX import preserves heart-rate, cadence and power extension values', () => {
    const root = new XmlElement('gpx');
    const track = root.append(new XmlElement('trk'));
    track.append(new XmlElement('name', 'Indoor'));
    const segment = track.append(new XmlElement('trkseg'));
    const point = segment.append(new XmlElement('trkpt', '', { lat: '40', lon: '-3' }));
    point.append(new XmlElement('ele', '100'));
    point.append(new XmlElement('time', '2026-12-04T10:00:00.000Z'));
    const extensions = point.append(new XmlElement('extensions'));
    const trackPointExtension = extensions.append(new XmlElement('TrackPointExtension'));
    trackPointExtension.append(new XmlElement('hr', '145'));
    trackPointExtension.append(new XmlElement('cad', '90'));
    trackPointExtension.append(new XmlElement('watts', '220'));
    const document = {
        documentElement: root,
        getElementsByTagName: name => root.getElementsByTagName(name),
        getElementsByTagNameNS: (namespace, name) => [
            root,
            ...descendants(root)
        ].filter(element => name === '*' || element.localName === name)
    };
    const context = vm.createContext({
        DOMParser: class {
            parseFromString() { return document; }
        }
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.parseTrack = parseTrack;`, context);

    const parsed = context.parseTrack('<gpx/>', 'sensors.gpx');
    const importedPoint = parsed.segs[0][0];
    assert.equal(importedPoint[4], 145);
    assert.equal(importedPoint[7], 90);
    assert.equal(importedPoint[8], 220);
});

test('GPX import preserves zero cadence and ignores empty power', () => {
    const root = new XmlElement('gpx');
    const track = root.append(new XmlElement('trk'));
    const segment = track.append(new XmlElement('trkseg'));
    const point = segment.append(new XmlElement('trkpt', '', { lat: '40', lon: '-3' }));
    const extensions = point.append(new XmlElement('extensions'));
    const trackPointExtension = extensions.append(new XmlElement('TrackPointExtension'));
    trackPointExtension.append(new XmlElement('cad', '0'));
    trackPointExtension.append(new XmlElement('watts', ''));
    const document = {
        documentElement: root,
        getElementsByTagName: name => root.getElementsByTagName(name),
        getElementsByTagNameNS: (namespace, name) => [
            root,
            ...descendants(root)
        ].filter(element => name === '*' || element.localName === name)
    };
    const context = vm.createContext({
        DOMParser: class {
            parseFromString() { return document; }
        }
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.parseTrack = parseTrack;`, context);

    const parsed = context.parseTrack('<gpx/>', 'zero.gpx');
    const importedPoint = parsed.segs[0][0];
    assert.equal(importedPoint[7], 0);
    assert.equal(importedPoint[8], null);
});

test('KML import recognizes the standard-cased LineString element', () => {
    const root = new XmlElement('kml');
    const documentElement = root.append(new XmlElement('Document'));
    const placemark = documentElement.append(new XmlElement('Placemark'));
    placemark.append(new XmlElement('name', 'Bosque'));
    const lineString = placemark.append(new XmlElement('LineString'));
    lineString.append(new XmlElement('coordinates', '-3.1,40.2,650 -3.2,40.3,655'));
    const document = {
        documentElement: root,
        getElementsByTagName: name => root.getElementsByTagName(name),
        getElementsByTagNameNS: (namespace, name) => [
            root,
            ...descendants(root)
        ].filter(element => name === '*' || element.localName === name)
    };
    const context = vm.createContext({
        DOMParser: class {
            parseFromString() { return document; }
        }
    });
    vm.runInContext(`${source.slice(start, end)}\nglobalThis.parseTrack = parseTrack;`, context);

    const parsed = context.parseTrack('<kml/>', 'trail.kml');

    assert.deepEqual(JSON.parse(JSON.stringify(parsed)), {
        name: 'Bosque',
        segs: [[[40.2, -3.1, 650, null], [40.3, -3.2, 655, null]]]
    });
});
