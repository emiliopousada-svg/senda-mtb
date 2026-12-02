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
