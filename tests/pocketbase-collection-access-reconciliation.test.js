'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const migrationPath = path.join(__dirname, '..', 'pb_migrations', '1794837005_reconcile_mtb_collection_access.js');
const collectionNames = [
    'routes',
    'map_pois',
    'mtb_groups',
    'mtb_group_members',
    'live_locations',
    'mtb_group_ranking_entries',
    'community_routes',
    'community_segments',
    'community_route_efforts',
    'community_segment_efforts',
    'community_route_favorites',
    'community_route_ratings',
    'community_route_comments',
    'community_route_import_state',
    'mtb_group_challenges'
];

function createField(name, type, collectionId) {
    return {
        name,
        type,
        collectionId,
        protected: false
    };
}

function loadMigration({ missingField = '' } = {}) {
    let up;
    const collections = new Map();
    collections.set('users', { id: 'users_id', name: 'users' });
    collectionNames.forEach(name => collections.set(name, {
        id: `${name}_id`,
        name,
        fields: {
            values: [],
            getByName(fieldName) { return this.values.find(field => field.name === fieldName) || null; }
        },
        listRule: '1=1',
        viewRule: '1=1',
        createRule: '1=1',
        updateRule: '1=1',
        deleteRule: '1=1'
    }));

    const fieldDefinitions = {
        routes: [['owner', 'relation', 'users'], ['clientId', 'number'], ['track', 'file']],
        map_pois: [['owner', 'relation', 'users']],
        mtb_groups: [['owner', 'relation', 'users']],
        mtb_group_members: [['group', 'relation', 'mtb_groups'], ['user', 'relation', 'users']],
        live_locations: [['owner', 'relation', 'users'], ['groupCode', 'relation', 'mtb_groups']],
        mtb_group_ranking_entries: [['group', 'relation', 'mtb_groups'], ['owner', 'relation', 'users'], ['route', 'relation', 'routes']],
        community_routes: [['owner', 'relation', 'users'], ['published', 'bool'], ['trackJson', 'text']],
        community_segments: [['owner', 'relation', 'users'], ['route', 'relation', 'community_routes'], ['trackJson', 'text']],
        community_route_efforts: [['owner', 'relation', 'users'], ['route', 'relation', 'community_routes'], ['sourceRoute', 'relation', 'routes'], ['verified', 'bool']],
        community_segment_efforts: [['owner', 'relation', 'users'], ['segment', 'relation', 'community_segments'], ['sourceRoute', 'relation', 'routes'], ['verified', 'bool']],
        community_route_favorites: [['owner', 'relation', 'users'], ['route', 'relation', 'community_routes']],
        community_route_ratings: [['owner', 'relation', 'users'], ['route', 'relation', 'community_routes']],
        community_route_comments: [['owner', 'relation', 'users'], ['route', 'relation', 'community_routes']]
    };
    Object.entries(fieldDefinitions).forEach(([name, fields]) => {
        fields.forEach(([fieldName, type, relatedCollection]) => {
            if (name === missingField && fieldName === 'verified') return;
            collections.get(name).fields.values.push(createField(
                fieldName,
                type,
                relatedCollection ? collections.get(relatedCollection).id : undefined
            ));
        });
    });

    const routeTrack = collections.get('routes').fields.getByName('track');
    let saveCount = 0;
    const app = {
        findCollectionByNameOrId(name) {
            const collection = collections.get(name);
            if (!collection) throw new Error(`Missing collection: ${name}`);
            return collection;
        },
        save() { saveCount++; }
    };
    vm.runInContext(fs.readFileSync(migrationPath, 'utf8'), vm.createContext({
        migrate(callback) { up = callback; }
    }));
    return {
        app,
        collections,
        get saveCount() { return saveCount; },
        run() { up(app); },
        routeTrack
    };
}

test('access migration reconciles drifted rules and protects private route tracks', () => {
    const migration = loadMigration();
    migration.run();

    assert.equal(migration.collections.get('routes').listRule, '@request.auth.id != "" && owner = @request.auth.id');
    assert.equal(migration.routeTrack.protected, true);
    assert.equal(migration.collections.get('map_pois').listRule, '@request.auth.id != ""');
    assert.equal(migration.collections.get('community_segment_efforts').createRule, null);
    assert.equal(migration.collections.get('community_segment_efforts').listRule,
        '@request.auth.id != "" && verified = true && segment.route.published = true');
    for (const name of collectionNames) {
        const collection = migration.collections.get(name);
        for (const rule of ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule']) {
            assert.notEqual(collection[rule], '1=1', `${name}.${rule} should be reconciled`);
        }
    }
    assert.equal(migration.saveCount, collectionNames.length);
});

test('access migration persists track protection when collection reads return separate instances', () => {
    const migration = loadMigration();
    const find = migration.app.findCollectionByNameOrId;
    migration.app.findCollectionByNameOrId = name => {
        const collection = find(name);
        if (!collection.fields) return { ...collection };
        return {
            ...collection,
            fields: {
                values: collection.fields.values.map(field => ({ ...field })),
                getByName(fieldName) { return this.values.find(field => field.name === fieldName) || null; }
            }
        };
    };
    migration.app.save = collection => {
        const stored = find(collection.name);
        Object.assign(stored, collection);
    };
    migration.run();
    assert.equal(find('routes').fields.getByName('track').protected, true);
});

test('access migration is idempotent after one successful reconciliation', () => {
    const migration = loadMigration();
    migration.run();
    const firstSaveCount = migration.saveCount;
    migration.run();
    assert.equal(migration.saveCount, firstSaveCount);
});

test('access migration fails before changing rules when a required field is missing', () => {
    const migration = loadMigration({ missingField: 'community_segment_efforts' });
    assert.throws(() => migration.run(), /community_segment_efforts\.verified/);
    assert.equal(migration.saveCount, 0);
});

test('repair migration protects existing route tracks and is idempotent', () => {
    let up;
    const migration = loadMigration();
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'pb_migrations', '1796400001_protect_existing_route_tracks.js'), 'utf8'), vm.createContext({
        migrate(callback) { up = callback; }
    }));
    up(migration.app);
    assert.equal(migration.routeTrack.protected, true);
    assert.equal(migration.saveCount, 1);
    up(migration.app);
    assert.equal(migration.saveCount, 1);
});

test('repair migration rejects an incompatible route track field', () => {
    let up;
    const migration = loadMigration();
    migration.routeTrack.type = 'text';
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'pb_migrations', '1796400001_protect_existing_route_tracks.js'), 'utf8'), vm.createContext({
        migrate(callback) { up = callback; }
    }));
    assert.throws(() => up(migration.app), /expected file field/);
    assert.equal(migration.saveCount, 0);
});

test('verified-effort migration adds provenance fields and closes direct writes', () => {
    let up;
    const collections = new Map(['routes', 'community_route_efforts', 'community_segment_efforts'].map(name => [
        name,
        {
            id: `${name}_id`,
            name,
            listRule: '1=1',
            viewRule: '1=1',
            createRule: '1=1',
            updateRule: '1=1',
            deleteRule: '1=1',
            fields: {
                values: [],
                getByName(fieldName) { return this.values.find(field => field.name === fieldName) || null; },
                add(field) { this.values.push(field); }
            }
        }
    ]));
    const context = vm.createContext({
        BoolField: class {
            constructor(definition) { Object.assign(this, { type: 'bool' }, definition); }
        },
        RelationField: class {
            constructor(definition) { Object.assign(this, { type: 'relation' }, definition); }
        },
        migrate(callback) { up = callback; }
    });
    vm.runInContext(fs.readFileSync(
        path.join(__dirname, '..', 'pb_migrations', '1794837004_add_verified_community_effort_fields.js'),
        'utf8'
    ), context);

    let saveCount = 0;
    up({
        findCollectionByNameOrId(name) {
            const collection = collections.get(name);
            if (!collection) throw new Error(`Missing collection: ${name}`);
            return collection;
        },
        save() { saveCount++; }
    });

    for (const name of ['community_route_efforts', 'community_segment_efforts']) {
        const collection = collections.get(name);
        assert.equal(collection.fields.getByName('sourceRoute').collectionId, 'routes_id');
        assert.equal(collection.fields.getByName('sourceRoute').hidden, true);
        assert.equal(collection.fields.getByName('verified').hidden, true);
        assert.equal(collection.createRule, null);
        assert.equal(collection.updateRule, null);
        assert.match(collection.listRule, /verified = true/);
    }
    assert.equal(saveCount, 2);
});
