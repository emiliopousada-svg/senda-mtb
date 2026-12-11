'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'native-gps-diagnostic.mjs'),
    'utf8'
);

test('native GPS diagnostic session IDs use cryptographic randomness', () => {
    assert.match(source, /cryptoApi\.getRandomValues\(new Uint8Array\(16\)\)/);
    assert.doesNotMatch(source, /Math\.random\s*\(/);
});
