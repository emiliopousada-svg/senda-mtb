'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { isNavigationRequestAllowed } = require('../pb_hooks/navigation-rate-limit.js');

globalThis.DynamicModel = class {
    constructor(values) { Object.assign(this, values); }
};

function createRateLimitApp() {
    const events = [];
    let lockAcquired = false;
    return {
        events,
        get lockAcquired() { return lockAcquired; },
        runInTransaction(callback) {
            lockAcquired = false;
            callback({
                db() {
                    return {
                        newQuery(sql) {
                            let parameters = {};
                            return {
                                bind(values) {
                                    parameters = values;
                                    return this;
                                },
                                execute() {
                                    if (sql.includes('UPDATE mtb_navigation_rate_limit_lock')) {
                                        lockAcquired = true;
                                        return;
                                    }
                                    if (sql.includes('DELETE FROM')) {
                                        const remaining = events.filter(event =>
                                            event.timestampMs > parameters.cutoff
                                            && event.timestampMs <= parameters.now);
                                        events.splice(0, events.length, ...remaining);
                                        return;
                                    }
                                    if (!sql.includes('INSERT INTO')) {
                                        throw new Error(`Unexpected query: ${sql}`);
                                    }
                                    const active = events.filter(event =>
                                        event.timestampMs > parameters.cutoff
                                        && event.timestampMs <= parameters.now);
                                    const clientCount = active.filter(event =>
                                        event.clientIp === parameters.clientIp).length;
                                    const globalWork = active.reduce((sum, event) =>
                                        sum + event.workUnits, 0);
                                    if (clientCount < parameters.maxClientRequests
                                        && globalWork + parameters.workUnits <= parameters.maxGlobalWork) {
                                        events.push({
                                            id: parameters.requestId,
                                            clientIp: parameters.clientIp,
                                            timestampMs: parameters.now,
                                            workUnits: parameters.workUnits
                                        });
                                    }
                                },
                                one(model) {
                                    model.accepted = events.filter(event =>
                                        event.id === parameters.requestId).length;
                                }
                            };
                        }
                    };
                }
            });
        }
    };
}

test('database-backed navigation rate limit is shared per IP and resets after its time window', () => {
    const app = createRateLimitApp();
    const now = 1_800_000_000_000;
    let requestId = 0;
    const allow = (ip, at, workUnits = 1) => isNavigationRequestAllowed(
        app,
        ip,
        workUnits,
        `request-${String(++requestId).padStart(16, '0')}`,
        () => {
            assert.equal(app.lockAcquired, true);
            return at;
        }
    );
    for (let request = 0; request < 20; request++) {
        assert.equal(allow('203.0.113.1', now + request), true);
    }

    assert.equal(allow('203.0.113.1', now + 20), false);
    assert.equal(allow('203.0.113.2', now + 20), true);
    assert.equal(allow('203.0.113.1', now + 60_001), true);
    assert.equal(allow('', now + 60_022), false);
    assert.equal(allow('a'.repeat(65), now + 60_022), false);
});

test('navigation rate limit caps Valhalla work across client IPs and charges maneuvers by segment', () => {
    const app = createRateLimitApp();
    const now = 1_800_000_200_000;
    let requestId = 0;
    const allow = (ip, at, workUnits = 1) => isNavigationRequestAllowed(
        app,
        ip,
        workUnits,
        `request-${String(++requestId).padStart(16, '0')}`,
        () => {
            assert.equal(app.lockAcquired, true);
            return at;
        }
    );
    for (let request = 0; request < 100; request++) {
        assert.equal(allow(`recalculate-${request}`, now, 1), true);
    }
    for (let request = 0; request < 5; request++) {
        assert.equal(allow(`maneuvers-${request}`, now, 4), true);
    }

    assert.equal(allow('another-client', now, 1), false);
    assert.equal(allow('poi-client', now, 0), true);
    assert.equal(allow('another-client', now, 1), false);
    assert.equal(allow('another-client', now + 60_001, 1), true);
});
