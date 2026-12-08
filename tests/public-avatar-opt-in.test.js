'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const migrationPath = path.join(__dirname, '..', 'pb_migrations', '1794837006_add_public_avatar_opt_in.js');
const repairMigrationPath = path.join(__dirname, '..', 'pb_migrations', '1796400003_repair_public_avatar_permissions.js');
const consentHookPath = path.join(__dirname, '..', 'pb_hooks', 'public_avatar_consent.pb.js');
const groupsHookPath = path.join(__dirname, '..', 'pb_hooks', 'groups.pb.js');

function runMigration(existingAvatar = {
    id: 'avatar-field',
    name: 'avatar',
    protected: false,
    type() { return 'file'; }
}) {
    let migrateUp;
    let migrateDown;
    let saveCount = 0;
    const fields = [existingAvatar];
    const users = {
        fields: {
            getByName(name) { return fields.find(field => field.name === name) || null; },
            add(field) { fields.push(field); }
        }
    };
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
            this.protected = false;
        }
        type() { return 'file'; }
    }
    class FakeBoolField {
        constructor(definition) { Object.assign(this, definition); }
        type() { return 'bool'; }
    }
    const context = vm.createContext({
        BoolField: FakeBoolField,
        FileField: FakeFileField,
        migrate(up, down) {
            migrateUp = up;
            migrateDown = down;
        }
    });
    vm.runInContext(fs.readFileSync(migrationPath, 'utf8'), context);
    migrateUp(app);
    return {
        fields,
        users,
        app,
        get saveCount() { return saveCount; },
        runAgain() { migrateUp(app); },
        rollback() { migrateDown(app); }
    };
}

test('avatar opt-in migration protects legacy avatars and adds a separate public field', () => {
    const migration = runMigration();
    const consent = migration.fields.find(field => field.name === 'avatarPublic');
    const publicAvatar = migration.fields.find(field => field.name === 'publicAvatar');

    assert.equal(migration.fields[0].protected, true);
    assert.equal(consent.type(), 'bool');
    assert.equal(publicAvatar.protected, false);
    assert.equal(publicAvatar.maxSelect, 1);
    assert.equal(publicAvatar.maxSize, 262144);
    assert.deepEqual(Array.from(publicAvatar.mimeTypes), ['image/jpeg']);
    assert.deepEqual(Array.from(publicAvatar.thumbs), ['96x96', '256x256']);
    assert.equal(migration.saveCount, 1);

    migration.runAgain();
    assert.equal(migration.saveCount, 1);
    migration.rollback();
    assert.equal(migration.fields.length, 3);
    assert.equal(migration.fields[0].protected, true);
});

test('avatar opt-in migration rejects incompatible field types and repairs public field protection', () => {
    assert.throws(
        () => runMigration({ name: 'avatar', type() { return 'text'; } }),
        /users\.avatar must be a file field/
    );
    const migration = runMigration();
    migration.fields.find(field => field.name === 'publicAvatar').protected = true;
    migration.runAgain();
    assert.equal(migration.fields.find(field => field.name === 'publicAvatar').protected, false);
});

test('avatar permission repair protects the private field and makes the consented field public', () => {
    const fields = [
        { name: 'avatar', protected: false, type() { return 'file'; } },
        { name: 'publicAvatar', protected: true, type() { return 'file'; } }
    ];
    let saveCount = 0;
    let migrateUp;
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'users');
            return { fields: { getByName: name => fields.find(field => field.name === name) || null } };
        },
        save() { saveCount++; }
    };
    const context = vm.createContext({
        migrate(up) { migrateUp = up; }
    });

    vm.runInContext(fs.readFileSync(repairMigrationPath, 'utf8'), context);
    migrateUp(app);

    assert.equal(fields[0].protected, true);
    assert.equal(fields[1].protected, false);
    assert.equal(saveCount, 1);
});

test('server clears public avatar files whenever the owner has not opted in', () => {
    const registrations = [];
    const context = vm.createContext({
        onRecordCreateRequest(handler, ...collections) {
            registrations.push({ phase: 'create', handler, collections });
        },
        onRecordUpdateRequest(handler, ...collections) {
            registrations.push({ phase: 'update', handler, collections });
        }
    });
    vm.runInContext(fs.readFileSync(consentHookPath, 'utf8'), context);

    assert.deepEqual(registrations.map(item => [item.phase, ...item.collections]), [
        ['create', 'users'],
        ['update', 'users']
    ]);
    for (const optedIn of [false, true]) {
        for (const registration of registrations) {
            let publicAvatar = 'public.jpg';
            let continued = false;
            const record = {
                getBool(field) {
                    assert.equal(field, 'avatarPublic');
                    return optedIn;
                },
                set(field, value) {
                    assert.equal(field, 'publicAvatar');
                    publicAvatar = value;
                }
            };
            registration.handler({
                record,
                next() { continued = true; }
            });

            assert.equal(publicAvatar, optedIn ? 'public.jpg' : '');
            assert.equal(continued, true);
        }
    }
});

function runLiveGroupEndpoint(avatarPublic) {
    const locations = [{
        id: 'location-1',
        getString(field) {
            return {
                owner: 'friend-1',
                groupCode: 'group-1',
                name: 'Rider',
                updated: new Date(Date.now() - 30 * 1000).toISOString()
            }[field] || '';
        },
        getFloat(field) { return field === 'lat' ? 45 : field === 'lon' ? -3 : 4; }
    }];
    const profile = {
        id: 'friend-1',
        getString(field) {
            return {
                nickname: 'Trail Rider',
                avatar: 'legacy-private.jpg',
                publicAvatar: 'public-consented.jpg'
            }[field] || '';
        },
        getBool(field) {
            assert.equal(field, 'avatarPublic');
            return avatarPublic;
        }
    };
    const currentUser = {
        id: 'viewer-1',
        getString(field) { return field === 'groupCode' ? 'group-1' : ''; }
    };
    const membership = {
        getString(field) {
            return { group: 'group-1', user: 'friend-1' }[field] || '';
        }
    };
    let handler;
    let response;
    const utils = {
        requireSafeValue: value => value,
        safeMembership: () => [{ id: 'membership-1' }],
        findRecordsByIds: () => [profile],
        findAllRecordsByFilter: collection => collection === 'mtb_group_members'
            ? [membership]
            : locations
    };
    const context = vm.createContext({
        __hooks: 'hooks',
        require: () => utils,
        $app: { findRecordById: () => currentUser },
        $apis: { requireAuth: () => null },
        routerAdd(_method, route, callback) {
            if (route === '/api/mtb/groups/live') handler = callback;
        }
    });
    const source = fs.readFileSync(groupsHookPath, 'utf8');
    const start = source.indexOf('routerAdd("GET", "/api/mtb/groups/live"');
    const end = source.indexOf('\nrouterAdd("GET", "/api/mtb/groups/rankings"', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    vm.runInContext(source.slice(start, end), context);
    handler({
        auth: { id: 'viewer-1' },
        json(status, body) {
            response = { status, body };
            return response;
        }
    });
    return response;
}

test('group live feed returns only public avatars with recorded consent', () => {
    const publicResponse = runLiveGroupEndpoint(true);
    const privateResponse = runLiveGroupEndpoint(false);

    assert.equal(publicResponse.status, 200);
    assert.equal(publicResponse.body.items[0].publicAvatar, 'public-consented.jpg');
    assert.equal('avatar' in publicResponse.body.items[0], false);
    assert.equal(privateResponse.status, 200);
    assert.equal(privateResponse.body.items[0].publicAvatar, '');
    assert.equal('avatar' in privateResponse.body.items[0], false);
    assert.notEqual(privateResponse.body.items[0].publicAvatar, 'legacy-private.jpg');
});
