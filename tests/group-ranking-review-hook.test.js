'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadReviewHandlers({ isAdmin = true } = {}) {
    const values = {
        group: 'group-1',
        owner: 'rider-1',
        clientId: 42,
        activityAt: '2026-11-15T08:30:00.000Z',
        distanceKm: 300,
        maxSpeedKmh: 70,
        elevationGain: 1200,
        reviewStatus: 'pending',
        reviewReason: 'Distancia superior a 250 km'
    };
    const entry = {
        id: 'entry-1',
        values,
        getString(field) { return String(this.values[field] || ''); },
        getFloat(field) { return Number(this.values[field]) || 0; },
        set(field, value) { this.values[field] = value; }
    };
    const user = {
        id: 'admin-1',
        getString(field) { return field === 'groupCode' ? 'group-1' : 'Admin'; },
        getBool(field) { return field === 'verified'; }
    };
    const group = { getString: field => field === 'owner' && isAdmin ? 'admin-1' : 'someone-else' };
    const utils = {
        requireSafeValue(value) { return String(value); },
        safeMembership() { return [{}]; },
        findRecordsByIds(_app, collection, ids) {
            return collection === 'users' && ids.includes('rider-1')
                ? [{ id: 'rider-1', getString: () => 'Rider' }]
                : [];
        },
        requireVerifiedCommunityUser() {},
        bindGroupBody(event, body) { event.bindBody(body); },
        clientError(message, status = 400) {
            const error = new Error(message);
            error.status = status;
            error.clientMessage = message;
            return error;
        },
        groupsHandleError(event, error, fallback) {
            const status = Number.isInteger(error.status) ? error.status : 500;
            return event.json(status, { message: error.clientMessage || fallback });
        }
    };
    const app = {
        findRecordById(collection, id) {
            if (collection === 'users') return user;
            if (collection === 'mtb_groups') return group;
            if (collection === 'mtb_group_ranking_entries' && id === entry.id) return entry;
            throw new Error(`Unexpected record lookup: ${collection}/${id}`);
        },
        findRecordsByFilter(collection) {
            return collection === 'mtb_group_ranking_entries' ? [entry] : [];
        },
        runInTransaction(callback) { callback(this); },
        save() {}
    };
    const handlers = new Map();
    const context = vm.createContext({
        $app: app,
        $apis: { requireAuth() { return () => {}; } },
        __hooks: 'hooks',
        DynamicModel: class { constructor(shape) { Object.assign(this, shape); } },
        require(name) {
            if (name.endsWith('groups_utils.js')) return utils;
            throw new Error(`Unexpected module: ${name}`);
        },
        routerAdd(method, route, handler) { handlers.set(`${method} ${route}`, handler); }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'pb_hooks', 'groups.pb.js'), 'utf8'),
        context
    );
    return {
        entry,
        invoke(method, route, body = {}, userId = 'admin-1') {
            const handler = handlers.get(`${method} ${route}`);
            return handler({
                auth: { id: userId },
                bindBody(target) { Object.assign(target, body); },
                json(status, data) { return { status, data }; }
            });
        }
    };
}

test('group admin can approve a pending mark and it records reviewer and timestamp', () => {
    const context = loadReviewHandlers();
    const response = context.invoke('POST', '/api/mtb/groups/rankings/review', {
        entryId: 'entry-1',
        decision: 'approved'
    });

    assert.equal(response.status, 200);
    assert.equal(context.entry.values.reviewStatus, 'approved');
    assert.equal(context.entry.values.reviewedBy, 'admin-1');
    assert.ok(Number.isFinite(Date.parse(context.entry.values.reviewedAt)));
});

test('ranking review queue is limited to the active group administrator', () => {
    const context = loadReviewHandlers({ isAdmin: false });
    const response = context.invoke('GET', '/api/mtb/groups/rankings/review');
    assert.equal(response.status, 403);
});
