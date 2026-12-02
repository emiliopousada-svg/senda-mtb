'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'group-rankings.js'), 'utf8');
const start = source.indexOf('async function loadGroupRankings() {');
const end = source.indexOf('\nasync function shareRouteToGroupRanking', start);
const rankingLoaderSource = source.slice(start, end);

function rankingContext() {
    const state = {
        currentGroupId: 'group-a',
        refreshGroups: [],
        requests: [],
        renderCount: 0,
        cloud: { server: 'https://server.example', uid: 'user-1', authGeneration: 1 },
        status: {
            textContent: '',
            classList: {
                add(name) { state.status.error = name === 'error'; },
                remove(name) { if (name === 'error') state.status.error = false; }
            }
        }
    };
    const context = vm.createContext({
        AbortController,
        $: id => id === 'group-ranking-status' ? state.status : null,
        Cloud: { ...state.cloud, loggedIn: () => true },
        groupJoined: true,
        groupName: () => state.currentGroupId,
        cloudApi: (_path, _method, _body, options) => new Promise((resolve, reject) =>
            state.requests.push({ resolve, reject, signal: options.signal })),
        renderGroupMetricRanking() { state.renderCount++; },
        renderGroupRankingPending() {},
        renderCommunityCompetitionStatus() {},
        refreshCommunityLeague() { state.refreshGroups.push(state.currentGroupId); },
        console: { warn() {} }
    });
    vm.runInContext(`
        let groupRankingMembers = [];
        let groupRankingRequest = null;
        let groupRankingRequestId = 0;
        let groupRankingIsAdmin = false;
        function setGroupRankingReviewCardHidden() {}
        function renderGroupRankingsFromCache() {
            for (let index = 0; index < 6; index++) renderGroupMetricRanking();
        }
        function cancelGroupRankingRequest() {
            const request = groupRankingRequest;
            if (!request) return;
            groupRankingRequest = null;
            groupRankingRequestId++;
            request.controller.abort();
        }
        ${rankingLoaderSource}
        globalThis.loadGroupRankings = loadGroupRankings;
    `, context);
    return { context, state };
}

test('active Community section reloads when group ranking request fails', async () => {
    const { context, state } = rankingContext();
    const loading = context.loadGroupRankings();

    state.requests[0].reject(new Error('offline'));
    await loading;

    assert.deepEqual(state.refreshGroups, ['group-a']);
    assert.match(state.status.textContent, /No se pudo cargar el ranking/);
    assert.equal(state.status.error, true);
});

test('stale ranking response refreshes the active group section instead of keeping it empty', async () => {
    const { context, state } = rankingContext();
    const loading = context.loadGroupRankings();

    state.currentGroupId = 'group-b';
    state.requests[0].resolve({ members: [] });
    await loading;

    assert.deepEqual(state.refreshGroups, ['group-b']);
    assert.equal(state.status.textContent, 'Cargando marcas del grupo…');
});

test('ten overlapping ranking refreshes share one fetch and one DOM reset', async () => {
    const { context, state } = rankingContext();
    const refreshes = Array.from({ length: 10 }, () => context.loadGroupRankings());

    assert.equal(state.requests.length, 1);
    assert.equal(state.renderCount, 6);
    state.requests[0].resolve({ members: [], group: { name: 'Group A' } });
    await Promise.all(refreshes);

    assert.equal(state.refreshGroups.length, 1);
    assert.equal(state.renderCount, 12);
    assert.equal(state.status.textContent, 'Group A · clasificación del grupo');
});

test('ranking request is cancelled when navigation refreshes a different group', async () => {
    const { context, state } = rankingContext();
    const first = context.loadGroupRankings();
    state.currentGroupId = 'group-b';
    const second = context.loadGroupRankings();

    assert.equal(state.requests.length, 2);
    assert.equal(state.requests[0].signal.aborted, true);
    state.requests[1].resolve({ members: [], group: { name: 'Group B' } });
    await second;
    state.requests[0].resolve({ members: [], group: { name: 'Old Group' } });
    await first;

    assert.equal(state.status.textContent, 'Group B · clasificación del grupo');
});
