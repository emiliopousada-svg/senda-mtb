'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadHook() {
    let route;
    const roots = [];
    const readPaths = [];
    const context = vm.createContext({
        __hooks: '/pb/pb_hooks',
        $os: {
            dirFS(value) { roots.push(value); return { root: value }; },
            readFile(value) {
                readPaths.push(value);
                return JSON.stringify({
                    archive: { etag: '"graph-etag"' },
                    tiles: {
                        tile: {
                            path: '0/003/107.gph',
                            sha256: 'a'.repeat(64),
                            size: 128
                        }
                    }
                });
            }
        },
        routerAdd(method, routePath, handler) {
            route = { method, path: routePath, handler };
        }
    });
    const file = path.join(__dirname, '..', 'pb_hooks', 'navigation-graphs.pb.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    return { route, roots, readPaths };
}

function request(pathValue) {
    const headers = {};
    return {
        headers,
        response: {
            header() {
                return { set(name, value) { headers[name] = value; } };
            }
        },
        request: { pathValue: () => pathValue },
        fileFS(root, filename) {
            return { status: 200, root: root.root, filename };
        },
        json(status, body) { return { status, body }; }
    };
}

test('graph hook serves only catalog, graph, and POI package files from its public data directory', () => {
    const { route, roots, readPaths } = loadHook();
    const root = '/pb/pb_hooks/../pb_public/routing-graphs';

    assert.equal(route.method, 'GET');
    assert.equal(route.path, '/api/mtb/navigation/graphs/{path...}');
    assert.deepEqual(route.handler(request('catalog.json')), {
        status: 200,
        root,
        filename: 'catalog.json'
    });
    const manifestRequest = request('galicia/2026-06/manifest.json');
    const manifestResponse = route.handler(manifestRequest);
    assert.equal(manifestResponse.status, 200);
    assert.equal(manifestResponse.body.tiles.tile.size, '128');
    assert.deepEqual(route.handler(request('galicia/2026-06/valhalla.json')), {
        status: 200,
        root,
        filename: 'galicia/2026-06/valhalla.json'
    });
    assert.deepEqual(route.handler(request('galicia/2026-06/pois.json')), {
        status: 200,
        root,
        filename: 'galicia/2026-06/pois.json'
    });
    const tileRequest = request('galicia/2026-06/tiles/0/003/107.gph');
    assert.deepEqual(route.handler(tileRequest), {
        status: 200,
        root,
        filename: 'galicia/2026-06/tiles/0/003/107.gph'
    });
    assert.equal(tileRequest.headers.ETag, `"${'a'.repeat(64)}"`);
    assert.equal(tileRequest.headers['Access-Control-Expose-Headers'],
        'ETag, Content-Length, Content-Range, Content-Encoding, Last-Modified');
    const archiveRequest = request('galicia/2026-06/graph.tar');
    assert.deepEqual(route.handler(archiveRequest), {
        status: 200,
        root,
        filename: 'galicia/2026-06/graph.tar'
    });
    assert.equal(archiveRequest.headers.ETag, '"graph-etag"');
    assert.equal(roots.length, 6);
    assert.equal(readPaths.length, 3);
});

test('graph hook rejects traversal and unsupported files', () => {
    const { route, roots } = loadHook();

    for (const pathValue of [
        '../secrets.json',
        'galicia/2026-06/../../secrets.json',
        'galicia/2026-06/private.json',
        'galicia/2026-06/pois-extra.json',
        'galicia/2026-06/tiles/0/003/107.txt'
    ]) {
        assert.equal(route.handler(request(pathValue)).status, 404, pathValue);
    }
    assert.deepEqual(roots, []);
});
