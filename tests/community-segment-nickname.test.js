'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('community segment publishing stops with profile guidance when the nickname is missing', async () => {
    const sourcePath = path.join(__dirname, '..', 'app', 'community-segments.js');
    const source = fs.readFileSync(sourcePath, 'utf8');
    const start = source.indexOf('async function communitySubmitSegment()');
    const end = source.indexOf('\nasync function communityDeleteSegment', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const elements = new Map();
    const calls = [];
    const makeElement = () => ({ value: 'Ridge segment', textContent: '', classList: { add() {} } });
    const context = vm.createContext({
        Cloud: { loggedIn: () => true, uid: 'user-1', nickname: '' },
        communityDetailRecord: { id: 'community-route-1' },
        communitySegmentGeometry: [[40, -3], [40.01, -3.01]],
        $: id => {
            if (!elements.has(id)) elements.set(id, makeElement());
            return elements.get(id);
        },
        async cloudApi(...args) { calls.push(args); },
        console: { warn() {} },
        toast() {}
    });
    vm.runInContext(source.slice(start, end), context, { filename: sourcePath });

    await context.communitySubmitSegment();

    assert.equal(calls.length, 0);
    assert.match(elements.get('community-segment-editor-status').textContent, /apodo/i);
});
