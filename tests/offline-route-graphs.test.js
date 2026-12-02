'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'offline-route-graphs.js'), 'utf8');

function graphContext({ fetch = async () => new Response('fresh') } = {}) {
    const context = vm.createContext({
        URL,
        Response,
        Uint8Array,
        crypto: crypto.webcrypto,
        location: { origin: 'https://example.test' },
        document: { baseURI: 'https://example.test/' },
        window: {},
        REGION_BOUNDS: { galicia: [{ west: -10, east: -5, south: 40, north: 45 }] },
        fetch
    });
    vm.runInContext(source, context);
    return vm.runInContext('({ validateRoutingGraphCatalog, routingGraphCacheFile, routingGraphCachedFileMatches, routingGraphFilesToFetch, routingGraphCleanupFailedAttempt, routingGraphAwaitWorkers })', context);
}

test('graph catalog accepts only versioned manifests under the approved PocketBase API', () => {
    const { validateRoutingGraphCatalog } = graphContext();
    const catalog = validateRoutingGraphCatalog({
        schema: 1,
        regions: {
            galicia: {
                release: 'galicia-2026-06',
                manifest: 'galicia/galicia-2026-06/manifest.json'
            },
            external: {
                release: 'release-1',
                manifest: 'https://other.example/manifest.json'
            }
        }
    });

    assert.deepEqual(JSON.parse(JSON.stringify(catalog.regions.galicia)), {
        release: 'galicia-2026-06',
        manifest: 'galicia/galicia-2026-06/manifest.json',
        manifestUrl: 'https://example.test/api/mtb/navigation/graphs/galicia/galicia-2026-06/manifest.json'
    });
    assert.equal(Object.hasOwn(catalog.regions, 'external'), false);
});

test('graph installer rejects a corrupt cached file and replaces it only with matching bytes', async () => {
    const expectedBytes = 'trusted graph tile';
    const expectedHash = crypto.createHash('sha256').update(expectedBytes).digest('hex');
    let cachedResponse = new Response('corrupt cached tile');
    let deleted = false;
    let stored = false;
    const cache = {
        async match() { return cachedResponse; },
        async delete() { deleted = true; cachedResponse = undefined; },
        async put(_url, response) {
            stored = (await response.text()) === expectedBytes;
        }
    };
    const { routingGraphCacheFile } = graphContext({
        fetch: async () => new Response(expectedBytes)
    });

    const downloaded = await routingGraphCacheFile(
        cache,
        'https://example.test/api/mtb/navigation/graphs/galicia/r1/tiles/0/001/001.gph',
        expectedHash,
        new AbortController().signal
    );

    assert.equal(downloaded, true);
    assert.equal(deleted, true);
    assert.equal(stored, true);
});

test('graph installer accepts uppercase SHA-256 values for cached and downloaded files', async () => {
    const expectedBytes = 'trusted graph tile';
    const expectedHash = crypto.createHash('sha256').update(expectedBytes).digest('hex').toUpperCase();
    const { routingGraphCacheFile } = graphContext({
        fetch: async () => new Response(expectedBytes)
    });
    const cached = {
        async match() { return new Response(expectedBytes); },
        async delete() { assert.fail('A matching cached file should be retained.'); },
        async put() { assert.fail('A matching cached file should not be downloaded again.'); }
    };
    const missing = {
        async match() { return undefined; },
        async put(_url, response) {
            assert.equal(await response.text(), expectedBytes);
        }
    };

    assert.equal(await routingGraphCacheFile(
        cached,
        'https://example.test/cached.gph',
        expectedHash,
        new AbortController().signal
    ), false);
    assert.equal(await routingGraphCacheFile(
        missing,
        'https://example.test/download.gph',
        expectedHash,
        new AbortController().signal
    ), true);
});

test('graph download plans from valid cached hashes and the remaining byte count', async () => {
    const hashes = {
        valid: crypto.createHash('sha256').update('valid').digest('hex'),
        corrupt: crypto.createHash('sha256').update('expected').digest('hex')
    };
    const cachedFiles = new Map([
        ['https://example.test/valid.gph', new Response('valid')],
        ['https://example.test/corrupt.gph', new Response('corrupt')]
    ]);
    const cache = { async match(url) { return cachedFiles.get(url); } };
    const { routingGraphFilesToFetch } = graphContext();
    const plan = await routingGraphFilesToFetch(cache, [
        { url: 'https://example.test/valid.gph', sha256: hashes.valid, size: 100 },
        { url: 'https://example.test/corrupt.gph', sha256: hashes.corrupt, size: 200 },
        { url: 'https://example.test/missing.gph', sha256: hashes.valid, size: 300 }
    ]);

    assert.deepEqual(
        JSON.parse(JSON.stringify(plan.filesToFetch.map(file => file.url))),
        ['https://example.test/corrupt.gph', 'https://example.test/missing.gph']
    );
    assert.equal(plan.pendingBytes, 500);
});

test('failed graph cleanup removes only attempted files when the installed release differs', async () => {
    const deleted = [];
    const cache = { async delete(url) { deleted.push(url); } };
    const { routingGraphCleanupFailedAttempt } = graphContext();
    const attempted = ['https://example.test/new/config.json', 'https://example.test/new/tile.gph'];
    const oldInstallation = { manifestUrl: 'https://example.test/old/manifest.json' };

    assert.equal(await routingGraphCleanupFailedAttempt(
        cache,
        attempted,
        oldInstallation,
        'https://example.test/new/manifest.json'
    ), true);
    assert.deepEqual(deleted, attempted);

    assert.equal(await routingGraphCleanupFailedAttempt(
        cache,
        attempted,
        { manifestUrl: 'https://example.test/new/manifest.json' },
        'https://example.test/new/manifest.json'
    ), false);
    assert.deepEqual(deleted, attempted);
});

test('graph download aborts and settles sibling workers after a worker fails', async () => {
    const { routingGraphAwaitWorkers } = graphContext();
    const controller = new AbortController();
    let siblingSettled = false;
    const failure = new Error('worker failed');
    const sibling = new Promise(resolve => {
        controller.signal.addEventListener('abort', () => {
            siblingSettled = true;
            resolve();
        }, { once: true });
    });

    await assert.rejects(
        routingGraphAwaitWorkers([Promise.reject(failure), sibling], controller),
        failure
    );
    assert.equal(controller.signal.aborted, true);
    assert.equal(siblingSettled, true);
});
