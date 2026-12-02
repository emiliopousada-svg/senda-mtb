'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createDevServer, resolveStaticPath } = require('../scripts/dev-server');

test('development server serves compiled files and rejects paths outside its root', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'senda-mtb-dev-'));
    fs.writeFileSync(path.join(root, 'index.html'), '<h1>development</h1>');
    fs.mkdirSync(path.join(root, 'lib'));
    fs.writeFileSync(path.join(root, 'lib', 'worker.js'), 'self.onmessage = () => {};');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.equal(resolveStaticPath(root, '/index.html'), path.join(root, 'index.html'));
    assert.equal(resolveStaticPath(root, '/%2e%2e%2fsecret.txt'), null);
    assert.equal(resolveStaticPath(root, '/%00'), null);

    const server = createDevServer(root);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    }));

    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '<h1>development</h1>');
    assert.equal(response.headers.get('cache-control'), 'no-store');

    const workerResponse = await fetch(`http://127.0.0.1:${address.port}/lib/worker.js`);
    assert.equal(workerResponse.status, 200);
    assert.match(workerResponse.headers.get('content-security-policy'), /wasm-unsafe-eval/);

    const nullPathResponse = await fetch(`http://127.0.0.1:${address.port}/%00`);
    assert.equal(nullPathResponse.status, 404);
    const afterNullPathResponse = await fetch(`http://127.0.0.1:${address.port}/`);
    assert.equal(afterNullPathResponse.status, 200);
});
