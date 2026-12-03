'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('live group endpoint returns only current members with positions newer than two minutes', () => {
    const handlers = new Map();
    const now = Date.now();
    const pocketBaseTimestamp = timestamp => new Date(timestamp).toISOString().replace('T', ' ');
    const memberships = [
        { getString: field => field === 'user' ? 'member-1' : 'group-a' },
        { getString: field => field === 'user' ? 'member-2' : 'group-a' }
    ];
    const location = (id, owner, groupCode, updated) => ({
        id,
        getString(field) {
            return ({ owner, groupCode, updated, name: owner })[field] || '';
        },
        getFloat() { return 1; }
    });
    const locations = [
        location('fresh', 'member-1', 'group-a', pocketBaseTimestamp(now - 30_000)),
        location('former-member', 'member-3', 'group-a', pocketBaseTimestamp(now - 30_000)),
        location('stale', 'member-2', 'group-a', pocketBaseTimestamp(now - 180_000)),
        location('other-group', 'member-2', 'group-b', pocketBaseTimestamp(now - 30_000))
    ];
    let locationFilter = '';
    let locationParams;
    const utils = {
        requireSafeValue(value) { return value; },
        safeMembership(groupId, userId) {
            return groupId === 'group-a' && userId === 'member-1' ? [memberships[0]] : [];
        },
        findAllRecordsByFilter(collection, filter, _sort, _app, params) {
            if (collection === 'mtb_group_members') return memberships;
            locationFilter = filter;
            locationParams = params;
            return locations.filter(item => item.getString('groupCode') === params.group
                && item.getString('updated') >= params.cutoff);
        },
        findRecordsByIds(_app, collection, ids) {
            assert.equal(collection, 'users');
            return ids.map(id => ({
                id,
                getString: () => '',
                getBool: () => false
            }));
        }
    };
    const context = vm.createContext({
        __hooks: 'hooks',
        routerAdd(_method, route, handler) { handlers.set(route, handler); },
        $apis: { requireAuth() { return {}; } },
        require() { return utils; },
        $app: {
            findRecordById(collection, id) {
                assert.equal(collection, 'users');
                assert.equal(id, 'member-1');
                return { id, getString: field => field === 'groupCode' ? 'group-a' : '' };
            }
        }
    });
    const source = fs.readFileSync(path.join(__dirname, '..', 'pb_hooks', 'groups.pb.js'), 'utf8');
    const start = source.indexOf('routerAdd("GET", "/api/mtb/groups/live"');
    const end = source.indexOf('\nrouterAdd(', start + 1);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(source.slice(start, end), context);

    let response;
    handlers.get('/api/mtb/groups/live')({
        auth: { id: 'member-1' },
        json(status, body) {
            response = { status, body };
            return response;
        }
    });

    assert.match(locationFilter, /updated >= \{:cutoff\}/);
    assert.match(locationParams.cutoff, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.ok(Date.parse(locationParams.cutoff) <= now - 119_000);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.items.map(item => item.id), ['fresh']);
});
