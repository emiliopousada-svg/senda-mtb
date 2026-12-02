'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { recordGroupDuelAttempt } = require('../pb_hooks/groups_utils.js');

function createDuel(id, challenger, opponent, startsAt, endsAt) {
    return {
        id,
        getString(field) {
            return ({
                challenger,
                opponent,
                startsAt: new Date(startsAt).toISOString(),
                endsAt: new Date(endsAt).toISOString()
            })[field] || '';
        }
    };
}

test('duel attempt capture stores one server-matched result per activity and participant', () => {
    const nowMs = Date.parse('2026-11-20T12:00:00.000Z');
    const startsAtMs = nowMs - 24 * 60 * 60 * 1000;
    const endsAtMs = nowMs + 6 * 24 * 60 * 60 * 1000;
    const duels = [
        createDuel('duel-1', 'user-1', 'user-2', startsAtMs, endsAtMs),
        createDuel('duel-2', 'user-1', 'user-3', startsAtMs, endsAtMs),
        createDuel('duel-expired', 'user-1', 'user-4', startsAtMs - 10 * 86400000, startsAtMs - 8 * 86400000)
    ];
    const attempts = [];
    class FakeRecord {
        constructor(collection) { this.collection = collection; this.values = {}; }
        set(field, value) { this.values[field] = value; }
    }
    const previousRecord = global.Record;
    global.Record = FakeRecord;
    const app = {
        findRecordsByFilter(collection, _filter, _sort, _limit, _offset, params = {}) {
            if (collection === 'mtb_group_duels') return duels;
            if (collection === 'mtb_group_duel_attempts') {
                return attempts.filter(attempt => attempt.values.duel === params.duel
                    && attempt.values.owner === params.owner
                    && attempt.values.sourceRoute === params.sourceRoute);
            }
            throw new Error(`Unexpected collection: ${collection}`);
        },
        findCollectionByNameOrId(name) { return name; },
        save(record) {
            record.id = `attempt-${attempts.length + 1}`;
            attempts.push(record);
        }
    };

    try {
        const details = {
            groupId: 'group-1',
            ownerId: 'user-1',
            segmentId: 'segment-1',
            sourceRouteId: 'route-1',
            activityAtMs: startsAtMs + 60_000,
            elapsedSeconds: 120,
            nowMs
        };
        assert.equal(recordGroupDuelAttempt(app, details), 2);
        assert.equal(recordGroupDuelAttempt(app, details), 0);
        assert.equal(attempts.length, 2);
        assert.ok(attempts.every(attempt => attempt.values.elapsedSeconds === 120));
        assert.equal(recordGroupDuelAttempt(app, {
            ...details,
            sourceRouteId: 'route-outside',
            activityAtMs: endsAtMs + 1
        }), 0);
    } finally {
        if (previousRecord === undefined) delete global.Record;
        else global.Record = previousRecord;
    }
});
