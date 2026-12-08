'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { isNavigationRequestAllowed } = require('../pb_hooks/navigation-rate-limit.js');

test('navigation requests are limited per IP and reset after the time window', () => {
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

test('navigation global work is capped independently from elevation', () => {
    const now = 1_800_000_200_000;
    for (let request = 0; request < 100; request++) {
        assert.equal(isNavigationRequestAllowed(`recalculate-${request}`, now, 1, 'navigation'), true);
    }
    for (let request = 0; request < 5; request++) {
        assert.equal(isNavigationRequestAllowed(`maneuvers-${request}`, now, 4, 'navigation'), true);
    }

    assert.equal(isNavigationRequestAllowed('another-navigation-client', now, 1, 'navigation'), false);
    assert.equal(isNavigationRequestAllowed('another-navigation-client', now + 60_001, 1, 'navigation'), true);
});

test('elevation is charged one unit per request and has an independent budget', () => {
    const now = 1_800_000_400_000;
    for (let request = 0; request < 60; request++) {
        assert.equal(isNavigationRequestAllowed(`elevation-${request}`, now, 1, 'elevation'), true);
    }

    assert.equal(isNavigationRequestAllowed('elevation-over-limit', now, 1, 'elevation'), false);
    assert.equal(isNavigationRequestAllowed('navigation-remains-available', now, 1, 'navigation'), true);
});

test('per-IP request caps are independent between elevation and navigation', () => {
    const now = 1_800_000_600_000;
    for (let request = 0; request < 20; request++) {
        assert.equal(isNavigationRequestAllowed('203.0.113.9', now + request, 1, 'elevation'), true);
    }
    assert.equal(isNavigationRequestAllowed('203.0.113.9', now + 20, 1, 'elevation'), false);
    assert.equal(isNavigationRequestAllowed('203.0.113.9', now + 20, 1, 'navigation'), true);
});
