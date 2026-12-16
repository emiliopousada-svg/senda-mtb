'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const migrationPath = path.join(__dirname, '..', 'pb_migrations', '1797360001_allow_unverified_segment_effort_reads.js');

function loadMigration() {
    let up, down, saves = 0;
    const collection = {
        listRule: '@request.auth.id != "" && verified = true && segment.route.published = true',
        viewRule: '@request.auth.id != "" && verified = true && segment.route.published = true'
    };
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'community_segment_efforts');
            return collection;
        },
        save(value) { assert.equal(value, collection); saves++; }
    };
    vm.runInContext(fs.readFileSync(migrationPath, 'utf8'), vm.createContext({
        migrate(apply, rollback) { up = apply; down = rollback; }
    }));
    return { app, collection, up: () => up(app), down: () => down(app), saves: () => saves };
}

test('segment effort ranking exposes unverified times only to signed-in users on published routes', () => {
    const migration = loadMigration();
    migration.up();

    const expected = '@request.auth.id != "" && segment.route.published = true';
    assert.equal(migration.collection.listRule, expected);
    assert.equal(migration.collection.viewRule, expected);
    assert.equal(migration.saves(), 1);

    migration.up();
    assert.equal(migration.saves(), 1, 'migration is idempotent');
});

test('rollback restores the verified-only segment effort rules', () => {
    const migration = loadMigration();
    migration.up();
    migration.down();

    const verifiedOnly = '@request.auth.id != "" && verified = true && segment.route.published = true';
    assert.equal(migration.collection.listRule, verifiedOnly);
    assert.equal(migration.collection.viewRule, verifiedOnly);
});
