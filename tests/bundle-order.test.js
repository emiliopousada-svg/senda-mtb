'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const prepareWeb = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'prepare-web.js'),
    'utf8'
);

test('core bundle preserves critical script dependencies', () => {
    const bundleDefinition = prepareWeb.match(
        /const CORE_BUNDLE_SCRIPTS = \[([\s\S]*?)\];/
    );
    assert.ok(bundleDefinition, 'core bundle definition should exist');

    const scripts = Array.from(
        bundleDefinition[1].matchAll(/'([^']+)'/g),
        match => match[1]
    );
    const positions = new Map(scripts.map((script, index) => [script, index]));
    const assertBefore = (prerequisite, dependent) => {
        assert.ok(positions.has(prerequisite), `core bundle should include ${prerequisite}`);
        assert.ok(positions.has(dependent), `core bundle should include ${dependent}`);
        assert.ok(
            positions.get(prerequisite) < positions.get(dependent),
            `${prerequisite} must load before ${dependent}`
        );
    };

    [
        ['app/geo-distance.js', 'app/config.js'],
        ['app/config.js', 'app/global-error-handler.js'],
        ['app/global-error-handler.js', 'app/statistics-engine.js'],
        ['app/geo-distance.js', 'app/statistics-engine.js'],
        ['app/geo-distance.js', 'app/community-route-geometry.js'],
        ['app/community-route-geometry.js', 'app/map.js'],
        ['app/map.js', 'app/route-following.js'],
        ['app/route-following.js', 'app/route-planner.js'],
        ['app/route-planner.js', 'app/routes.js'],
        ['app/community-route-geometry.js', 'app/community-routes.js'],
        ['lib/app-state.js', 'app/state.js'],
        ['lib/sync-outbox.js', 'app/sync-outbox.js'],
        ['app/storage.js', 'app/gps.js'],
        ['app/native-gps.js', 'app/gps.js'],
        ['app/gps.js', 'app/gps-background.js'],
        ['app/gps-background.js', 'app/recording.js'],
        ['app/statistics-engine.js', 'app/stats.js'],
        ['app/groups.js', 'lib/cloud.js'],
        ['app/cloud-api.js', 'lib/cloud.js'],
        ['app/cloud-routes-sync.js', 'lib/cloud.js'],
        ['app/cloud-preferences.js', 'lib/cloud.js'],
        ['app/garage.js', 'app/ui.js']
    ].forEach(([prerequisite, dependent]) => assertBefore(prerequisite, dependent));
});
