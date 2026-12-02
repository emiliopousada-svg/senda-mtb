'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mainActivity = fs.readFileSync(
    path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'emiliopousada', 'sendamtb', 'MainActivity.java'),
    'utf8'
);

test('MainActivity uses the AndroidX back dispatcher and bounds WebView back checks', () => {
    assert.match(mainActivity, /getOnBackPressedDispatcher\(\)\.addCallback\(this/);
    assert.match(mainActivity, /private void handleHardwareBack\(\)/);
    assert.match(mainActivity, /BACK_CHECK_TIMEOUT_MS/);
    assert.doesNotMatch(mainActivity, /@Override\s+public void onBackPressed\(\)/);
});
