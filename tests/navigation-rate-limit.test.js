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

    for (let client = 0; client < 9998; client++) {
        assert.equal(isNavigationRequestAllowed(`client-${client}`, now + 20), true);
    }
    assert.equal(isNavigationRequestAllowed('overflow-client', now + 20), false);
    assert.equal(isNavigationRequestAllowed('overflow-client-2', now + 60_000), false);
    assert.equal(isNavigationRequestAllowed('overflow-client-3', now + 60_021), true);
    assert.equal(isNavigationRequestAllowed('', now + 60_022), false);
    assert.equal(isNavigationRequestAllowed('a'.repeat(65), now + 60_022), false);
});
