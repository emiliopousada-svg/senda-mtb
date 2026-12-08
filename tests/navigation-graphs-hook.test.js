'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadHook(graphsDir = '') {
    let route;
    const roots = [];
    const context = vm.createContext({
        __hooks: '/pb/pb_hooks',
        $os: {
            getenv(name) { return name === 'MTB_GRAPHS_DIR' ? graphsDir : ''; },
            dirFS(value) { roots.push(value); return { root: value }; }
        },
        routerAdd(method, routePath, handler) {
            route = { method, path: routePath, handler };
        }
    });
    const file = path.join(__dirname, '..', 'pb_hooks', 'navigation-graphs.pb.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    return { route, roots };
}

function request(pathValue) {
    const responseHeaders = {};
    return {
        responseHeaders,
        response: {
            header() {
                return {
                    set(name, value) { responseHeaders[name] = value; }
                };
            }
        },
        request: { pathValue: () => pathValue },
        fileFS(root, filename) {
            return { status: 200, root: root.root, filename };
        },
        json(status, body) { return { status, body }; }
    };
}

test('graph hook serves only catalog and published graph file paths from a private directory', () => {
    const { route, roots } = loadHook();
    const root = '/pb/pb_hooks/../pb_graphs';

    assert.equal(route.method, 'GET');
    assert.equal(route.path, '/api/mtb/navigation/graphs/{path...}');
    const catalogRequest = request('catalog.json');
    assert.deepEqual(route.handler(catalogRequest), {
        status: 200,
        root,
        filename: 'catalog.json'
    });
    assert.equal(catalogRequest.responseHeaders['Cache-Control'], 'no-cache');
    const manifestRequest = request('galicia/2026-06/manifest.json');
    assert.deepEqual(route.handler(manifestRequest), {
        status: 200,
        root,
        filename: 'galicia/2026-06/manifest.json'
    });
    assert.equal(manifestRequest.responseHeaders['Cache-Control'], 'no-cache');
    assert.deepEqual(route.handler(request('galicia/2026-06/valhalla.json')), {
        status: 200,
        root,
        filename: 'galicia/2026-06/valhalla.json'
    });
    const tileRequest = request('galicia/2026-06/tiles/0/003/107.gph');
    assert.deepEqual(route.handler(tileRequest), {
        status: 200,
        root,
        filename: 'galicia/2026-06/tiles/0/003/107.gph'
    });
    assert.equal(tileRequest.responseHeaders['Cache-Control'], 'public, max-age=31536000, immutable');
    assert.deepEqual(roots, [root, root, root, root]);
});

test('graph hook rejects traversal and unsupported files', () => {
    const { route, roots } = loadHook();

    for (const pathValue of [
        '../secrets.json',
        'galicia/2026-06/../../secrets.json',
        'galicia/2026-06/private.json',
        'galicia/2026-06/tiles/0/003/107.txt'
    ]) {
        assert.equal(route.handler(request(pathValue)).status, 404, pathValue);
    }
    assert.deepEqual(roots, []);
});

test('graph hook supports an explicitly configured private graph directory', () => {
    const { route, roots } = loadHook('/volume1/docker/mtbpro/pb_graphs');
    assert.deepEqual(route.handler(request('catalog.json')), {
        status: 200,
        root: '/volume1/docker/mtbpro/pb_graphs',
        filename: 'catalog.json'
    });
    assert.deepEqual(roots, ['/volume1/docker/mtbpro/pb_graphs']);
});
