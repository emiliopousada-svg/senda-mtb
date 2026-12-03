'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('live location access migration restricts direct reads to the owner and is idempotent', () => {
    let up;
    let saveCount = 0;
    const collection = { listRule: null, viewRule: null };
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'live_locations');
            return collection;
        },
        save() { saveCount++; }
    };
    const context = vm.createContext({ migrate(callback) { up = callback; } });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'pb_migrations', '1796240302_tighten_live_location_collection_access.js'), 'utf8'),
        context
    );

    up(app);
    const ownerRule = '@request.auth.id != "" && owner = @request.auth.id';
    assert.equal(collection.listRule, ownerRule);
    assert.equal(collection.viewRule, ownerRule);
    assert.equal(saveCount, 1);

    up(app);
    assert.equal(saveCount, 1);
});
