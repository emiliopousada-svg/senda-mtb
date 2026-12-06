'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'community-routes.js'), 'utf8');
const start = source.indexOf('function communityDisposePreviewMap()');
const end = source.indexOf('\nfunction communityHandleDetailTap(', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);

test('closing the community dialog destroys its maps and POI layer', () => {
    const removedMaps = [];
    const clearedTimers = [];
    let disposedPoiLayer = 0;
    let resetDetail = 0;
    const elements = {
        'community-dialog': { hidden: false },
        'community-segment-map-view': { hidden: false }
    };
    const context = vm.createContext({
        communityCancelSegmentCreationIfLoaded() {},
        communityPreviewMapTimer: 17,
        communityPreviewPoiLayer: { dispose() { disposedPoiLayer++; } },
        communityPreviewMap: { remove() { removedMaps.push('detail'); } },
        communityPreviewBaseLayer: {},
        communityPreviewRouteLayer: {},
        communitySegmentPreviewMapTimer: 19,
        communitySegmentPreviewMap: { remove() { removedMaps.push('segment'); } },
        communitySegmentPreviewBaseLayer: {},
        communitySegmentPreviewLayer: {},
        communityPrivateZoneMapTimer: 21,
        communityPrivateZoneMap: { remove() { removedMaps.push('private-zone'); } },
        communityPrivateZoneBaseLayer: {},
        communityPrivateZoneRouteLayer: {},
        communityPrivateZoneLayer: {},
        communityShareRoute: {},
        communityDetailRecord: {},
        communityDetailLines: [],
        communityDetailTapReturnMode: 'content',
        currentPage: 2,
        clearTimeout(timer) { clearedTimers.push(timer); },
        routesResetCommunityRouteDetail() { resetDetail++; },
        $(id) { return elements[id]; }
    });
    vm.runInContext(source.slice(start, end), context);

    context.closeCommunityDialog();

    assert.deepEqual(removedMaps, ['detail', 'segment', 'private-zone']);
    assert.deepEqual(clearedTimers, [17, 19, 21]);
    assert.equal(disposedPoiLayer, 1);
    assert.equal(resetDetail, 1);
    assert.equal(elements['community-dialog'].hidden, true);
    assert.equal(elements['community-segment-map-view'].hidden, true);
    assert.equal(context.communityPreviewMap, null);
    assert.equal(context.communitySegmentPreviewMap, null);
    assert.equal(context.communityPreviewMapTimer, null);
    assert.equal(context.communitySegmentPreviewMapTimer, null);
    assert.equal(context.communityPrivateZoneMap, null);
    assert.equal(context.communityPrivateZoneMapTimer, null);
});
