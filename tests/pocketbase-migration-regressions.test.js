'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadMigration(fileName) {
    let up;
    let down;
    const context = vm.createContext({
        TextField: class {
            constructor(definition) { Object.assign(this, definition); }
            type() { return 'text'; }
        },
        AutodateField: class {
            constructor(definition) { Object.assign(this, definition); }
            type() { return 'autodate'; }
        },
        Collection: class {
            constructor(definition) { Object.assign(this, definition); }
        },
        NumberField: class {
            constructor(definition) { Object.assign(this, definition); }
            type() { return 'number'; }
        },
        SelectField: class {
            constructor(definition) { Object.assign(this, definition); }
            type() { return 'select'; }
        },
        BoolField: class {
            constructor(definition) { Object.assign(this, definition); }
            type() { return 'bool'; }
        },
        RelationField: class {
            constructor(definition) { Object.assign(this, definition); }
            type() { return 'relation'; }
        },
        DateField: class {
            constructor(definition) { Object.assign(this, definition); }
            type() { return 'date'; }
        },
        migrate(upCallback, downCallback) {
            up = upCallback;
            down = downCallback;
        }
    });
    const file = path.join(__dirname, '..', 'pb_migrations', fileName);
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    return { up, down };
}

test('map POI type migration preserves existing types and adds new categories idempotently', () => {
    const migration = loadMigration('1796300000_expand_map_poi_types.js');
    const field = { type: 'select', values: ['fountain', 'bar', 'food'] };
    const collection = { fields: { getByName: () => field } };
    const app = { findCollectionByNameOrId: () => collection, save() {} };
    migration.up(app);
    migration.up(app);
    assert.deepEqual(Array.from(field.values), ['fountain', 'bar', 'food', 'repair', 'viewpoint', 'hospital', 'pharmacy', 'church', 'shelter']);
});

test('sourcePath index migration permits multiple existing empty paths', () => {
    const migration = loadMigration('1794835006_add_community_route_source_path.js');
    const fields = [];
    const collection = {
        indexes: [],
        fields: {
            getByName(name) { return fields.find(field => field.name === name) || null; },
            add(field) { fields.push(field); },
            removeById(id) {
                const index = fields.findIndex(field => field.id === id);
                if (index >= 0) fields.splice(index, 1);
            }
        }
    };
    const app = { findCollectionByNameOrId() { return collection; }, save() {} };

    migration.up(app);

    assert.equal(fields[0].name, 'sourcePath');
    assert.match(collection.indexes[0], /UNIQUE INDEX .* WHERE sourcePath != ''$/);

    migration.down(app);
    assert.equal(fields.length, 0);
    assert.equal(collection.indexes.length, 0);
});

test('import state creation declares typed fields before its index', () => {
    const migration = loadMigration('1794836004_create_community_route_import_state.js');
    let saved;
    migration.up({ findAllCollections: () => [], save(collection) { saved = collection; } });
    assert.deepEqual(Array.from(saved.fields, field => [field.name, field.type]), [
        ['sourcePath', 'text'], ['signature', 'text']
    ]);
    assert.match(saved.indexes[0], /\(sourcePath\)/);
});

test('challenge migration rollback preserves a collection that existed before migration', () => {
    const migration = loadMigration('1794836000_create_group_challenges.js');
    const fields = [];
    const ranking = {
        name: 'mtb_group_ranking_entries',
        fields: {
            getByName(name) { return fields.find(field => field.name === name) || null; },
            add(field) { fields.push(field); }
        }
    };
    const existingChallenges = { name: 'mtb_group_challenges', records: [{ id: 'existing-challenge' }] };
    const collections = [existingChallenges];
    const deleted = [];
    const app = {
        findCollectionByNameOrId(name) {
            if (name === ranking.name) return ranking;
            return { id: `${name}_id`, name };
        },
        findAllCollections() { return collections; },
        save() {},
        delete(collection) { deleted.push(collection); }
    };

    migration.up(app);
    migration.down(app);

    assert.ok(collections.includes(existingChallenges));
    assert.deepEqual(existingChallenges.records, [{ id: 'existing-challenge' }]);
    assert.deepEqual(deleted, []);
});

test('group ranking migration adds route binding and trusted activity date idempotently', () => {
    const migration = loadMigration('1794836012_bind_group_rankings_to_verified_routes.js');
    const fields = [];
    const ranking = {
        name: 'mtb_group_ranking_entries',
        fields: {
            getByName(name) { return fields.find(field => field.name === name) || null; },
            add(field) {
                field.id = field.name;
                fields.push(field);
            },
            removeById(id) {
                const index = fields.findIndex(field => field.id === id);
                if (index >= 0) fields.splice(index, 1);
            }
        }
    };
    const routes = { name: 'routes', id: 'routes-id' };
    let saves = 0;
    const app = {
        findCollectionByNameOrId(name) {
            if (name === ranking.name) return ranking;
            if (name === routes.name) return routes;
            throw new Error(`Unexpected collection: ${name}`);
        },
        save() { saves++; }
    };

    migration.up(app);
    migration.up(app);

    assert.equal(fields.length, 2);
    assert.equal(fields.find(field => field.name === 'route').collectionId, routes.id);
    assert.equal(fields.find(field => field.name === 'route').cascadeDelete, true);
    assert.equal(fields.find(field => field.name === 'routeSyncedAt').type(), 'date');
    assert.equal(saves, 1);
});

test('group ranking activity date migration adds an idempotent date field', () => {
    const migration = loadMigration('1794837001_add_group_ranking_activity_date.js');
    const fields = [];
    const ranking = {
        fields: {
            getByName(name) { return fields.find(field => field.name === name) || null; },
            add(field) { fields.push(field); }
        }
    };
    let saves = 0;
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'mtb_group_ranking_entries');
            return ranking;
        },
        save() { saves++; }
    };

    migration.up(app);
    migration.up(app);

    assert.equal(fields.length, 1);
    assert.equal(fields[0].name, 'activityAt');
    assert.equal(fields[0].type(), 'date');
    assert.equal(saves, 1);
});

test('verified-community migration gates every open community write rule and rolls back only its own guard', () => {
    const migration = loadMigration('1794837000_require_verified_community_writes.js');
    const names = [
        'live_locations',
        'community_routes',
        'community_segments',
        'community_route_efforts',
        'community_segment_efforts',
        'community_route_favorites',
        'community_route_ratings',
        'community_route_comments'
    ];
    const collections = names.map(name => ({
        name,
        createRule: '@request.auth.id != "" && @request.body.owner = @request.auth.id',
        updateRule: name === 'community_route_favorites' ? null : 'owner = @request.auth.id',
        deleteRule: '@request.auth.id != "" && owner = @request.auth.id'
    }));
    const existingGuard = '@request.auth.verified = true && @request.auth.id != ""';
    collections[0].createRule = existingGuard;
    collections[1].updateRule = null;
    const app = {
        findCollectionByNameOrId(name) {
            const collection = collections.find(item => item.name === name);
            if (!collection) throw new Error(`Missing collection: ${name}`);
            return collection;
        },
        save() {}
    };

    migration.up(app);

    collections.forEach((collection, index) => {
        assert.match(collection.createRule, /^\(@request\.auth\.verified = true\) && \(/);
        assert.match(collection.deleteRule, /^\(@request\.auth\.verified = true\) && \(/);
    });
    assert.match(collections[0].createRule, /^\(@request\.auth\.verified = true\) && \(/);
    assert.equal(collections[1].updateRule, null);

    migration.down(app);

    collections.forEach((collection, index) => {
        if (index !== 0) assert.equal(collection.createRule, '@request.auth.id != "" && @request.body.owner = @request.auth.id');
        assert.equal(collection.deleteRule, '@request.auth.id != "" && owner = @request.auth.id');
    });
    assert.equal(collections[0].createRule, existingGuard);
    assert.equal(collections[1].updateRule, null);
});

test('verified-community migration refuses an empty public write rule instead of leaving it open', () => {
    const migration = loadMigration('1794837000_require_verified_community_writes.js');
    const app = {
        findCollectionByNameOrId(name) {
            return {
                name,
                createRule: name === 'live_locations' ? '' : null,
                updateRule: null,
                deleteRule: null
            };
        },
        save() {}
    };

    assert.throws(() => migration.up(app), /empty write rule must be reviewed/);
});

test('community route metrics migration recalculates distance and clears unverified fields', () => {
    const migration = loadMigration('1794836013_recalculate_community_route_metrics.js');
    const records = [
        {
            id: 'user-route',
            values: {
                trackJson: JSON.stringify([[[0, 0], [0, 0.01]]]),
                distanceKm: 42.3,
                elevationGain: 500,
                movingTimeSec: 7200,
                sourcePath: '',
                owner: 'user123'
            },
            getString(name) { return this.values[name] || ''; },
            get(name) { return this.values[name]; },
            set(name, value) { this.values[name] = value; }
        },
        {
            id: 'official-route',
            values: {
                trackJson: JSON.stringify([[[0, 0], [0, 0.01, 20]]]),
                distanceKm: 99,
                elevationGain: 120,
                movingTimeSec: 3600,
                sourcePath: 'galicia/routes/example.gpx',
                owner: 'official'
            },
            getString(name) { return this.values[name] || ''; },
            get(name) { return this.values[name]; },
            set(name, value) { this.values[name] = value; }
        },
        {
            id: 'spoofed-source-route',
            values: {
                trackJson: JSON.stringify([[[0, 0], [0, 0.01]]]),
                distanceKm: 99,
                elevationGain: 600,
                movingTimeSec: 3600,
                sourcePath: 'galicia/routes/forged.gpx',
                owner: 'user123'
            },
            getString(name) { return this.values[name] || ''; },
            get(name) { return this.values[name]; },
            set(name, value) { this.values[name] = value; }
        }
    ];
    let saved = 0;
    const app = {
        findRecordById(collection, id) {
            assert.equal(collection, 'users');
            return { getString: name => name === 'nickname' && id === 'official' ? 'SENDA-MTB' : 'Rider' };
        },
        findRecordsByFilter(collection, filter, sort, limit, offset) {
            assert.equal(collection, 'community_routes');
            assert.equal(filter, 'id != ""');
            assert.equal(sort, 'id');
            assert.equal(limit, 200);
            return offset === 0 ? records : [];
        },
        save() { saved++; }
    };

    migration.up(app);

    for (const record of records) {
        assert.ok(record.values.distanceKm > 1.1 && record.values.distanceKm < 1.12);
        assert.equal(record.values.movingTimeSec, 0);
    }
    assert.equal(records[0].values.elevationGain, 0);
    assert.equal(records[1].values.elevationGain, 120);
    assert.equal(records[2].values.elevationGain, 0);
    assert.equal(saved, 3);
});

test('community route access migration requires an account and restores prior rules on rollback', () => {
    const migration = loadMigration('1794836010_require_auth_for_community_routes.js');
    const previousRules = {
        community_routes: 'published = true',
        community_segments: 'route.published = true',
        community_route_efforts: 'route.published = true',
        community_segment_efforts: 'segment.route.published = true',
        community_route_ratings: 'route.published = true',
        community_route_comments: 'route.published = true'
    };
    const collections = new Map(Object.entries(previousRules).map(([name, rule]) => [
        name, { name, listRule: rule, viewRule: rule }
    ]));
    const app = {
        findCollectionByNameOrId(name) {
            const collection = collections.get(name);
            if (!collection) throw new Error(`Missing collection: ${name}`);
            return collection;
        },
        save() {}
    };

    migration.up(app);

    for (const [name, collection] of collections) {
        assert.match(collection.listRule, /^@request\.auth\.id != "" && /, name);
        assert.equal(collection.viewRule, collection.listRule, name);
    }

    migration.down(app);

    for (const [name, collection] of collections) {
        assert.equal(collection.listRule, previousRules[name], name);
        assert.equal(collection.viewRule, previousRules[name], name);
    }
});

test('community route deletion migration keeps deletion restricted on rollback', () => {
    const migration = loadMigration('1794837003_restrict_community_route_deletion.js');
    const collection = {
        deleteRule: '(@request.auth.verified = true) && (@request.auth.id != "" && owner = @request.auth.id)'
    };
    let saves = 0;
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'community_routes');
            return collection;
        },
        save() { saves++; }
    };

    migration.up(app);
    assert.equal(collection.deleteRule, null);
    assert.equal(saves, 1);

    migration.down(app);
    assert.equal(collection.deleteRule, null);
    assert.equal(saves, 1);
});

test('published community route track migration creates a hidden persistent lock', () => {
    const migration = loadMigration('1794836014_lock_published_community_route_tracks.js');
    const fields = [];
    const collection = {
        fields: {
            getByName(name) { return fields.find(field => field.name === name) || null; },
            add(field) {
                field.id = field.name;
                fields.push(field);
            },
            removeById(id) {
                const index = fields.findIndex(field => field.id === id);
                if (index >= 0) fields.splice(index, 1);
            }
        }
    };
    const records = [
        {
            id: 'existing-route',
            locked: false,
            getBool(name) { return name === 'trackLocked' && this.locked; },
            set(name, value) { if (name === 'trackLocked') this.locked = value; }
        }
    ];
    let collectionSaves = 0;
    let recordSaves = 0;
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'community_routes');
            return collection;
        },
        findRecordsByFilter(name, filter, sort, limit, offset) {
            assert.equal(name, 'community_routes');
            assert.equal(filter, 'id != ""');
            return offset === 0 ? records : [];
        },
        save(value) {
            if (value === collection) collectionSaves++;
            else recordSaves++;
        }
    };

    migration.up(app);

    assert.equal(fields.length, 1);
    assert.equal(fields[0].name, 'trackLocked');
    assert.equal(fields[0].hidden, true);
    assert.equal(records[0].locked, true);
    assert.equal(collectionSaves, 1);
    assert.equal(recordSaves, 1);

    migration.down(app);
    assert.equal(fields.length, 0);
    assert.equal(collectionSaves, 2);
});

test('users auth token duration migration shortens sessions and restores the PocketBase default', () => {
    const migration = loadMigration('1796240295_set_users_auth_token_duration.js');
    const users = { authToken: { duration: 432000 } };
    let saves = 0;
    const app = {
        findCollectionByNameOrId(name) {
            assert.equal(name, 'users');
            return users;
        },
        save(collection) {
            assert.equal(collection, users);
            saves++;
        }
    };

    migration.up(app);
    assert.equal(users.authToken.duration, 43200);
    migration.up(app);
    assert.equal(saves, 1);

    migration.down(app);
    assert.equal(users.authToken.duration, 432000);
    assert.equal(saves, 2);
});

test('group ranking review migration adds optional categories and moderation fields idempotently', () => {
    const migration = loadMigration('1796240300_add_group_ranking_review_fields.js');
    const collection = name => ({
        id: name === 'users' ? 'users-id' : 'ranking-id',
        name,
        fields: {
            items: [],
            getByName(fieldName) { return this.items.find(field => field.name === fieldName) || null; },
            add(field) { this.items.push(field); }
        }
    });
    const users = collection('users');
    const ranking = collection('mtb_group_ranking_entries');
    const collections = { users, mtb_group_ranking_entries: ranking };
    const queries = [];
    let saves = 0;
    const app = {
        findCollectionByNameOrId(name) { return collections[name]; },
        save() { saves++; },
        db() {
            return {
                newQuery(query) {
                    return { execute() { queries.push(query); } };
                }
            };
        }
    };

    migration.up(app);
    migration.up(app);

    assert.deepEqual(users.fields.items.map(field => field.name), ['bikeCategory', 'skillLevel']);
    assert.deepEqual(ranking.fields.items.map(field => field.name), [
        'reviewStatus', 'reviewReason', 'reviewedAt', 'reviewedBy'
    ]);
    assert.deepEqual(Array.from(ranking.fields.items[0].values), ['pending', 'approved', 'rejected']);
    assert.equal(ranking.fields.items[3].collectionId, users.id);
    assert.equal(ranking.fields.items[3].cascadeDelete, false);
    assert.equal(saves, 2);
    assert.match(queries[0], /SET reviewStatus = 'approved'/);
});

test('group duels migration creates closed duel and attempt collections idempotently', () => {
    const migration = loadMigration('1796240301_create_group_duels.js');
    const collections = [
        { id: 'users-id', name: 'users' },
        { id: 'groups-id', name: 'mtb_groups' },
        { id: 'segments-id', name: 'community_segments' },
        { id: 'routes-id', name: 'routes' }
    ];
    const app = {
        findAllCollections() { return collections.slice(); },
        findCollectionByNameOrId(name) {
            const found = collections.find(collection => collection.name === name);
            if (!found) throw new Error(`Unknown collection: ${name}`);
            return found;
        },
        save(collection) {
            if (!collections.some(existing => existing.name === collection.name)) collections.push(collection);
        }
    };

    migration.up(app);
    migration.up(app);

    assert.equal(collections.filter(collection => collection.name === 'mtb_group_duels').length, 1);
    assert.equal(collections.filter(collection => collection.name === 'mtb_group_duel_attempts').length, 1);
    const duels = collections.find(collection => collection.name === 'mtb_group_duels');
    const attempts = collections.find(collection => collection.name === 'mtb_group_duel_attempts');
    assert.deepEqual(Array.from(duels.fields.map(field => field.name)), [
        'group', 'segment', 'challenger', 'opponent', 'status', 'startsAt', 'endsAt', 'created', 'updated'
    ]);
    assert.deepEqual(Array.from(attempts.fields.map(field => field.name)), [
        'duel', 'owner', 'sourceRoute', 'activityAt', 'elapsedSeconds', 'created'
    ]);
    assert.equal(duels.listRule, null);
    assert.match(attempts.indexes[0], /UNIQUE INDEX/);
});

