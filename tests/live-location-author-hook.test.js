'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadHandlers(nickname = 'Rider', memberships = [{ group: 'group-1', user: 'user123' }]) {
    const handlers = {};
    const context = vm.createContext({
        BadRequestError: class BadRequestError extends Error {},
        $app: {
            findRecordById(collection, id) {
                assert.equal(collection, 'users');
                assert.equal(id, 'user123');
                return { getString: name => name === 'nickname' ? nickname : '' };
            },
            findRecordsByFilter(_collection, _filter, _sort, _limit, _offset, params) {
                return memberships.filter(item => item.group === params.group && item.user === params.user);
            }
        },
        onRecordCreateRequest(handler, name) { handlers[`create:${name}`] = handler; },
        onRecordUpdateRequest(handler, name) { handlers[`update:${name}`] = handler; }
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'pb_hooks', 'live_locations_author.pb.js'), 'utf8'),
        context
    );
    return handlers;
}

test('live location create and update hooks use the authenticated account nickname', () => {
    const handlers = loadHandlers();
    for (const action of ['create', 'update']) {
        const values = { owner: 'user123', groupCode: 'group-1', name: 'Impersonated' };
        let nextCalled = false;
        handlers[`${action}:live_locations`]({
            hasSuperuserAuth: () => false,
            auth: { id: 'user123' },
            record: {
                getString: name => values[name] || '',
                set(name, value) { values[name] = value; }
            },
            next() { nextCalled = true; }
        });
        assert.equal(values.name, 'Rider');
        assert.equal(nextCalled, true);
    }
});

test('live location hook rejects a record owned by another account', () => {
    const handlers = loadHandlers();
    assert.throws(() => handlers['create:live_locations']({
        hasSuperuserAuth: () => false,
        auth: { id: 'user123' },
        record: { getString: () => 'another-user' },
        next() {}
    }), /propietario de la posición no coincide/);
});

test('live location hook requires membership in the exact group being published to', () => {
    const handlers = loadHandlers('Rider', [{ group: 'group-b', user: 'user123' }]);
    const values = { owner: 'user123', groupCode: 'group-a', name: 'Rider' };

    assert.throws(() => handlers['create:live_locations']({
        hasSuperuserAuth: () => false,
        auth: { id: 'user123' },
        record: {
            getString: name => values[name] || '',
            set(name, value) { values[name] = value; }
        },
        next() { throw new Error('Membership mismatch must stop the write.'); }
    }), /grupo al que perteneces/);
});
