'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'navigation.js'), 'utf8');
const assetsStart = source.indexOf('const appLibraryAssets = Object.freeze');
const globalsEnd = source.indexOf('\nconst swiper =', assetsStart);
const functionsStart = source.indexOf('function appLibraryIsLoaded(', globalsEnd);
const functionsEnd = source.indexOf('\nfunction loadAppDomain(', functionsStart);
assert.notEqual(assetsStart, -1);
assert.notEqual(globalsEnd, -1);
assert.notEqual(functionsStart, -1);
assert.notEqual(functionsEnd, -1);

function libraryLoaderContext() {
    const elements = [];
    const context = vm.createContext({
        window: {},
        URL,
        document: {
            baseURI: 'https://app.example/index.html',
            querySelector(selector) {
                const name = selector.match(/data-app-library="([^"]+)"/)?.[1];
                return elements.find(element => element.tagName === 'LINK'
                    && element.dataset.appLibrary === name) || null;
            },
            createElement(tagName) {
                return {
                    tagName: tagName.toUpperCase(),
                    dataset: {},
                    listeners: {},
                    attributes: {},
                    addEventListener(type, callback) { this.listeners[type] = callback; },
                    setAttribute(name, value) {
                        this.attributes[name] = value;
                        if (name === 'data-app-library') this.dataset.appLibrary = value;
                    },
                    remove() { this.removed = true; }
                };
            },
            head: {
                appendChild(element) {
                    elements.push(element);
                    Promise.resolve().then(() => {
                        if (element.tagName === 'LINK') {
                            element.listeners.load();
                            return;
                        }
                        if (element.src === 'lib/fit.js') {
                            context.MTBFit = { parseFitFile() {} };
                        } else {
                            context.window.maplibregl = {
                                workerUrl: '',
                                setWorkerUrl(url) { this.workerUrl = url; }
                            };
                        }
                        element.listeners.load();
                    });
                }
            }
        }
    });
    vm.runInContext(
        source.slice(assetsStart, globalsEnd) + source.slice(functionsStart, functionsEnd),
        context
    );
    return { context, elements };
}

test('MapLibre and FIT scripts are loaded once, only when requested', async () => {
    const { context, elements } = libraryLoaderContext();
    assert.equal(elements.length, 0);

    const firstLoad = context.loadAppLibrary('maplibre');
    const concurrentLoad = context.loadAppLibrary('maplibre');
    assert.equal(firstLoad, concurrentLoad);
    await firstLoad;
    await context.loadAppLibrary('fit');

    assert.deepEqual(elements.map(element => element.tagName), ['LINK', 'SCRIPT', 'SCRIPT']);
    assert.equal(elements.filter(element => element.src === 'lib/maplibre-gl.js').length, 1);
    assert.equal(elements.filter(element => element.src === 'lib/fit.js').length, 1);
    assert.equal(typeof context.window.maplibregl, 'object');
    assert.equal(context.window.maplibregl.workerUrl, 'https://app.example/lib/maplibre-gl-worker.mjs');
    assert.equal(typeof context.MTBFit.parseFitFile, 'function');
});

test('unknown libraries fail explicitly', async () => {
    const { context } = libraryLoaderContext();
    await assert.rejects(context.loadAppLibrary('unknown'), /Biblioteca de aplicación desconocida/);
    await assert.rejects(context.loadAppLibrary('toString'), /Biblioteca de aplicación desconocida/);
});
