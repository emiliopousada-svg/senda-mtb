'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const migrationPath = path.join(__dirname, '..', 'pb_migrations', '1794837002_add_private_bike_photo.js');

function runMigration(existingField = null) {
    let migrateUp;
    let migrateDown;
    let saveCount = 0;
    const fields = existingField ? [existingField] : [];
    const fieldCollection = {
        getByName(name) { return fields.find(field => field.name === name) || null; },
        add(field) { fields.push(field); },
        removeById(id) {
            const index = fields.findIndex(field => field.id === id);
            if (index >= 0) fields.splice(index, 1);
        }
    };
    const users = { fields: fieldCollection };
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'users');
            return users;
        },
        save(collection) {
            assert.equal(collection, users);
            saveCount++;
        }
    };
    class FakeFileField {
        constructor(definition) {
            Object.assign(this, definition);
            this.id = 'bike-photo-field';
        }
        type() { return 'file'; }
    }
    const context = vm.createContext({
        FileField: FakeFileField,
        migrate(up, down) {
            migrateUp = up;
            migrateDown = down;
        }
    });
    vm.runInContext(fs.readFileSync(migrationPath, 'utf8'), context);
    migrateUp(app);
    return {
        app,
        fields,
        get saveCount() { return saveCount; },
        rollback: () => migrateDown(app)
    };
}

test('bike photo migration adds a protected JPEG file field and rolls it back', () => {
    const migration = runMigration();
    const [field] = migration.fields;
    assert.deepEqual({
        name: field.name,
        maxSelect: field.maxSelect,
        maxSize: field.maxSize,
        mimeTypes: Array.from(field.mimeTypes),
        protected: field.protected
    }, {
        name: 'bikePhoto',
        maxSelect: 1,
        maxSize: 460800,
        mimeTypes: ['image/jpeg'],
        protected: true
    });
    assert.equal(migration.saveCount, 1);

    migration.rollback();
    assert.equal(migration.fields.length, 0);
    assert.equal(migration.saveCount, 2);
});

test('bike photo migration repairs a compatible existing file field and rejects other types', () => {
    const existing = {
        id: 'existing-bike-photo',
        name: 'bikePhoto',
        maxSelect: 2,
        maxSize: 1024,
        mimeTypes: ['image/png'],
        protected: false,
        type() { return 'file'; }
    };
    const migration = runMigration(existing);
    assert.equal(migration.fields[0], existing);
    assert.equal(existing.maxSelect, 1);
    assert.equal(existing.maxSize, 460800);
    assert.deepEqual(Array.from(existing.mimeTypes), ['image/jpeg']);
    assert.equal(existing.protected, true);
    assert.equal(migration.saveCount, 1);

    assert.throws(
        () => runMigration({ name: 'bikePhoto', type() { return 'text'; } }),
        /users\.bikePhoto must be a file field/
    );
});
