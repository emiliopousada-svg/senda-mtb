'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { isNavigationRequestAllowed } = require('../pb_hooks/navigation-rate-limit.js');

test('navigation rate limit is shared per IP and resets after its time window', () => {
    const now = 1_800_000_000_000;
    for (let request = 0; request < 20; request++) {
        assert.equal(isNavigationRequestAllowed('203.0.113.1', now + request), true);
    }

    assert.equal(isNavigationRequestAllowed('203.0.113.1', now + 20), false);
    assert.equal(isNavigationRequestAllowed('203.0.113.2', now + 20), true);
    assert.equal(isNavigationRequestAllowed('203.0.113.1', now + 60_001), true);
    assert.equal(isNavigationRequestAllowed('', now + 60_022), false);
    assert.equal(isNavigationRequestAllowed('a'.repeat(65), now + 60_022), false);
});

test('navigation rate limit caps Valhalla work across client IPs and charges maneuvers by segment', () => {
    const now = 1_800_000_200_000;
    for (let request = 0; request < 100; request++) {
        assert.equal(isNavigationRequestAllowed(`recalculate-${request}`, now, 1), true);
    }
    for (let request = 0; request < 5; request++) {
        assert.equal(isNavigationRequestAllowed(`maneuvers-${request}`, now, 4), true);
    }

    assert.equal(isNavigationRequestAllowed('another-client', now, 1), false);
    assert.equal(isNavigationRequestAllowed('another-client', now + 60_001, 1), true);
});
