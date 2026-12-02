'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'group-duels.js'), 'utf8');

test('duel roster cache is invalidated when the active group changes', async () => {
    const calls = [];
    const resolvers = [];
    const Cloud = {
        server: 'https://example.test',
        uid: 'user-1',
        groupCode: 'group-a',
        loggedIn: () => true
    };
    const context = vm.createContext({
        Cloud,
        cloudApi(...args) {
            calls.push(args);
            return new Promise(resolve => resolvers.push(resolve));
        }
    });
    vm.runInContext(source, context);

    const groupARequest = context.groupDuelLoadRoster();
    resolvers.shift()({ members: [{ userId: 'member-a' }] });
    await groupARequest;

    Cloud.groupCode = 'group-b';
    const firstGroupBRequest = context.groupDuelLoadRoster();
    const secondGroupBRequest = context.groupDuelLoadRoster();
    resolvers.shift()({ members: [{ userId: 'member-b' }] });
    const [firstRoster, secondRoster] = await Promise.all([firstGroupBRequest, secondGroupBRequest]);

    assert.equal(calls.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(firstRoster)), [{ userId: 'member-b' }]);
    assert.deepEqual(JSON.parse(JSON.stringify(secondRoster)), [{ userId: 'member-b' }]);
});
