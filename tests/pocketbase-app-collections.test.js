'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const COLLECTION_NAMES = [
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
    'community_route_comments'
];

function runMigration(existingNames = [], existingFields = {}) {
    let up;
    const collections = [];
    let saveCount = 0;
    class FakeCollection {
        constructor(definition) {
            Object.assign(this, definition);
            const fields = definition.fields || [];
            this.fieldList = fields;
            this.fields = {
                getByName(name) { return fields.find(field => field.name === name) || null; },
                add(field) { fields.push(field); }
            };
        }
    }
    class FakeTextField {
        constructor(definition) { Object.assign(this, { type: 'text' }, definition); }
    }
    const makeField = type => class {
        constructor(definition) { Object.assign(this, { type }, definition); }
    };
    const fieldConstructors = {
        AutodateField: makeField('autodate'),
        BoolField: makeField('bool'),
        DateField: makeField('date'),
        FileField: makeField('file'),
        NumberField: makeField('number'),
        RelationField: makeField('relation'),
        SelectField: makeField('select'),
    };
    const users = new FakeCollection({
        type: 'auth',
        name: 'users',
        id: 'users_collection_id',
        fields: []
    });
    collections.push(users);
    existingNames.forEach(name => collections.push(new FakeCollection({
        type: 'base',
        name,
        id: `${name}_existing`,
        fields: existingFields[name] || []
    })));
    const app = {
        findAllCollections() { return collections.slice(); },
        findCollectionByNameOrId(name) {
            const collection = collections.find(item => item.name === name);
            if (!collection) throw new Error(`Missing collection: ${name}`);
            return collection;
        },
        save(collection) {
            saveCount++;
            if (!collection.id) collection.id = `${collection.name}_id`;
            if (!collections.includes(collection)) collections.push(collection);
        }
    };
    const context = vm.createContext({
        Collection: FakeCollection,
        TextField: FakeTextField,
        ...fieldConstructors,
        migrate(callback) { up = callback; }
    });
    vm.runInContext(
        fs.readFileSync(
            path.join(__dirname, '..', 'pb_migrations', '1794835000_create_mtb_app_collections.js'),
            'utf8'
        ),
        context
    );
    up(app);
    return { collections, users, saveCount };
}

test('PocketBase setup migration creates the active app collections and keeps routes private', () => {
    const { collections, users } = runMigration();
    const byName = new Map(collections.map(collection => [collection.name, collection]));

    COLLECTION_NAMES.forEach(name => assert.ok(byName.has(name), `missing ${name}`));
    byName.forEach(collection => {
        (collection.fieldList || []).forEach(field => {
            if (field.type === 'relation' && field.collectionId === users.id) {
                assert.equal(field.cascadeDelete, true, `${collection.name}.${field.name} must cascade on account deletion`);
            }
        });
    });
    const routes = byName.get('routes');
    assert.equal(routes.listRule, '@request.auth.id != "" && owner = @request.auth.id');
    assert.equal(routes.viewRule, routes.listRule);
    assert.match(routes.updateRule, /@request\.body\.owner:isset = false/);
    assert.match(routes.updateRule, /@request\.body\.owner = @request\.auth\.id/);
    assert.equal(routes.fields.getByName('owner').collectionId, users.id);
    assert.equal(routes.fields.getByName('track').required, true);
    assert.equal(routes.fields.getByName('track').protected, true);
    assert.ok(users.fields.getByName('groupCode'));

    const communityRoutes = byName.get('community_routes');
    assert.equal(communityRoutes.listRule, '@request.auth.id != "" && published = true');
    assert.equal(communityRoutes.viewRule, communityRoutes.listRule);
    assert.equal(communityRoutes.deleteRule, null);
    assert.equal(communityRoutes.fields.getByName('trackJson').required, true);
    assert.equal(communityRoutes.fields.getByName('trackJson').max, 262144);
    ['community_segments', 'community_route_efforts', 'community_route_ratings', 'community_route_comments']
        .forEach(name => {
            const collection = byName.get(name);
            assert.match(collection.listRule, /^@request\.auth\.id != "" && /);
            assert.equal(collection.viewRule, collection.listRule);
        });
    const segmentEfforts = byName.get('community_segment_efforts');
    assert.equal(segmentEfforts.listRule, '@request.auth.id != "" && verified = true && segment.route.published = true');
    assert.equal(segmentEfforts.viewRule, segmentEfforts.listRule);
    assert.equal(segmentEfforts.createRule, null);
    assert.equal(segmentEfforts.updateRule, null);
    assert.equal(segmentEfforts.fields.getByName('sourceRoute').collectionId, routes.id);
    assert.equal(segmentEfforts.fields.getByName('verified').hidden, true);

    const ranking = byName.get('mtb_group_ranking_entries');
    assert.equal(ranking.fields.getByName('route').collectionId, routes.id);
    assert.equal(ranking.fields.getByName('route').required, false);
    assert.equal(ranking.fields.getByName('routeSyncedAt').type, 'date');

    const liveLocations = byName.get('live_locations');
    assert.equal(liveLocations.fields.getByName('groupCode').type, 'relation');
    assert.match(liveLocations.listRule, /@collection\.mtb_group_members\.group \?= groupCode/);
    assert.match(liveLocations.createRule, /@collection\.mtb_group_members\.user \?= @request\.auth\.id/);
    assert.match(liveLocations.updateRule, /@request\.body\.groupCode:changed = false/);
    assert.equal(liveLocations.fields.getByName('created').type, 'autodate');
    assert.equal(liveLocations.fields.getByName('updated').type, 'autodate');
});

test('PocketBase setup migration reconciles existing collection rules and missing fields', () => {
    const { collections } = runMigration(['routes']);
    const routes = collections.find(collection => collection.name === 'routes');
    assert.equal(collections.filter(collection => collection.name === 'routes').length, 1);
    assert.equal(routes.listRule, '@request.auth.id != "" && owner = @request.auth.id');
    assert.equal(routes.fields.getByName('owner').type, 'relation');
    assert.equal(routes.fields.getByName('track').protected, true);
});

test('PocketBase setup migration reconciles missing fields and rules across existing collections', () => {
    const { collections } = runMigration(COLLECTION_NAMES);
    const byName = new Map(collections.map(collection => [collection.name, collection]));

    COLLECTION_NAMES.forEach(name => {
        const collection = byName.get(name);
        assert.ok(collection.fieldList.length, `${name} fields should be reconciled`);
        assert.notEqual(collection.listRule, '1=1', `${name}.listRule should be reconciled`);
        assert.notEqual(collection.viewRule, '1=1', `${name}.viewRule should be reconciled`);
        assert.notEqual(collection.createRule, '1=1', `${name}.createRule should be reconciled`);
        assert.notEqual(collection.updateRule, '1=1', `${name}.updateRule should be reconciled`);
        assert.notEqual(collection.deleteRule, '1=1', `${name}.deleteRule should be reconciled`);
    });

    assert.ok(byName.get('routes').fields.getByName('owner'));
    assert.equal(byName.get('routes').fields.getByName('track').protected, true);
    assert.ok(byName.get('live_locations').fields.getByName('groupCode'));
    assert.ok(byName.get('community_routes').fields.getByName('trackJson'));
});

test('PocketBase setup migration rejects incompatible existing field types', () => {
    assert.throws(() => runMigration(['routes'], {
        routes: [{ name: 'owner', type: 'text' }]
    }), /Cannot reconcile routes\.owner/);
});

test('PocketBase setup migration requires a data-aware migration for incompatible field constraints', () => {
    assert.throws(() => runMigration(['routes'], {
        routes: [{ name: 'name', type: 'text', required: true, max: 119 }]
    }), /routes\.name\.max: a data-aware migration is required/);
});
