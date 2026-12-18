'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    COMMUNITY_COLLECTIONS,
    findDedicatedObserverGroup,
    isDedicatedStagingGroup,
    runStagingAccountDeletionSmoke,
    runStagingSmoke,
    validateQaAccountEmail,
    validateQaAccountIdentity,
    validateStagingServer
} = require('../scripts/pocketbase-staging-smoke.js');

const USERS = {
    owner: { token: 'owner-token', record: { id: 'owner-id', verified: true, nickname: 'Owner' } },
    member: { token: 'member-token', record: { id: 'member-id', verified: true, nickname: 'Member' } }
};

function response(body, status = 200, headers = { 'Content-Type': 'application/json' }) {
    if (status === 204) return new Response(null, { status });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

function projectFields(items, url) {
    const fields = new URLSearchParams(url.search).get('fields');
    if (!fields) return items;
    const selectedFields = fields.split(',');
    return items.map(item => Object.fromEntries(
        selectedFields.filter(field => field in item).map(field => [field, item[field]])
    ));
}

function mockStagingServer({ memberInitiallyJoined = false } = {}) {
    const calls = [];
    const routes = new Map();
    const pois = new Map();
    const locations = new Map();
    const fileTokens = new Map([
        ['owner-file-token', 'owner-id'],
        ['member-file-token', 'member-id']
    ]);
    const trackContents = JSON.stringify({ points: [[40, -3], [40.001, -3.001]] });
    let groupExists = true;
    let memberJoined = memberInitiallyJoined;
    let inviteCode = 'INVITECODE12';

    const fetchImpl = async (url, options) => {
        const path = url.pathname;
        const method = options.method || 'GET';
        const token = options.headers && options.headers.Authorization;
        const user = Object.values(USERS).find(account => account.token === token);
        calls.push({ path, method, token, body: options.body, search: url.search });

        if (path === '/api/health') return response({});
        if (path === '/api/collections/users/auth-with-password') {
            const credentials = JSON.parse(options.body);
            return response(USERS[credentials.identity === 'owner@example.test' ? 'owner' : 'member']);
        }
        if (path === '/api/collections/users/request-otp' && method === 'POST') {
            return response({ otpId: 'staging-otp-id' });
        }
        if (path === '/api/collections/users/request-password-reset' && method === 'POST') {
            return response({}, 204);
        }
        if (path === '/api/mtb/groups/my') {
            return token === 'owner-token'
                ? response({
                    groups: [{ id: 'group-id', isAdmin: true, inviteCode }],
                    activeGroupId: 'group-id'
                })
                : memberJoined
                    ? response({ groups: [{ id: 'group-id', isAdmin: false }], activeGroupId: 'group-id' })
                    : response({ groups: [], activeGroupId: '' });
        }
        if (COMMUNITY_COLLECTIONS.some(collection => path.startsWith(`/api/collections/${collection}/records`))) {
            return response({ items: [] });
        }
        if (path === '/api/mtb/groups/create' && method === 'POST') {
            const body = JSON.parse(options.body);
            if (!body.name) return response({ message: 'Escribe un nombre para el grupo.' }, 400);
            return response({ group: { id: 'group-id', inviteCode: 'INVITECODE12' } });
        }
        if (path === '/api/mtb/groups/join' && method === 'POST') {
            if (JSON.parse(options.body).code !== inviteCode) {
                return response({ message: 'Código inválido' }, 400);
            }
            memberJoined = true;
            return response({ group: { id: 'group-id' } });
        }
        if (path === '/api/mtb/groups/members') {
            if (user === USERS.owner) {
                const members = [{ userId: 'owner-id', isAdmin: true }];
                if (memberJoined) members.push({ userId: 'member-id', isAdmin: false });
                return response({ members });
            }
            return response({ message: 'Solo el administrador.' }, 403);
        }
        if (path === '/api/mtb/groups/live') {
            if (user === USERS.owner || memberJoined) {
                return response({ items: Array.from(locations.values()) });
            }
            return response({ message: 'No hay un grupo activo.' }, 404);
        }
        if (path === '/api/mtb/groups/revoke' && method === 'POST') {
            memberJoined = false;
            inviteCode = 'ROTATEDCODE12';
            return response({ ok: true });
        }
        if (path === '/api/collections/mtb_group_members/records') {
            return response({ message: 'Forbidden' }, 403);
        }
        if (path === '/api/files/token' && method === 'POST') {
            return response({ token: user === USERS.owner ? 'owner-file-token' : 'member-file-token' });
        }
        if (path.startsWith('/api/files/routes/')) {
            const fileToken = new URLSearchParams(url.search).get('token');
            if (fileTokens.get(fileToken) !== 'owner-id') return response({ message: 'Forbidden' }, 403);
            return response(trackContents, 200, { 'Content-Type': 'application/json' });
        }
        if (path === '/api/collections/routes/records' && method === 'POST') {
            const form = options.body;
            const id = 'private-route';
            const file = form.get('track');
            routes.set(id, {
                id,
                owner: form.get('owner'),
                clientId: Number(form.get('clientId')),
                name: form.get('name'),
                track: file.name
            });
            return response(routes.get(id));
        }
        if (path === '/api/collections/routes/records') {
            const owned = user
                ? Array.from(routes.values()).filter(route => route.owner === user.record.id)
                : [];
            return response({ items: owned });
        }
        if (path.startsWith('/api/collections/routes/records/')) {
            const id = path.split('/').pop();
            const route = routes.get(id);
            if (!user || !route || route.owner !== user.record.id) return response({ message: 'Not found' }, 404);
            if (method === 'GET') return response(route);
            if (method === 'PATCH') {
                const body = JSON.parse(options.body);
                if (body.owner && body.owner !== route.owner) return response({ message: 'Forbidden' }, 400);
                Object.assign(route, body);
                return response(route);
            }
            if (method === 'DELETE') {
                routes.delete(id);
                return response({});
            }
        }
        if (path === '/api/collections/map_pois/records' && method === 'POST') {
            const body = JSON.parse(options.body);
            const poi = { ...body, id: 'poi-id' };
            pois.set(poi.id, poi);
            return response(poi);
        }
        if (path === '/api/collections/map_pois/records') {
            return response({ items: user ? Array.from(pois.values()) : [] });
        }
        if (path.startsWith('/api/collections/map_pois/records/')) {
            const id = path.split('/').pop();
            const poi = pois.get(id);
            if (!user || !poi) return response({ message: 'Not found' }, 404);
            if (method === 'GET') return response(poi);
            if (method !== 'GET' && poi.owner !== user.record.id) {
                return response({ message: 'Forbidden' }, 403);
            }
            if (method === 'PATCH') {
                Object.assign(poi, JSON.parse(options.body));
                return response(poi);
            }
            if (method === 'DELETE') {
                pois.delete(id);
                return response({});
            }
        }
        if (path === '/api/collections/live_locations/records' && method === 'POST') {
            const body = JSON.parse(options.body);
            if (body.owner !== user.record.id || body.groupCode !== 'group-id' || !groupExists) {
                return response({ message: 'Forbidden' }, 400);
            }
            const location = { ...body, id: 'location-id' };
            locations.set(location.id, location);
            return response(location);
        }
        if (path === '/api/collections/live_locations/records') {
            const visible = user ? Array.from(locations.values()).filter(location => location.owner === user.record.id) : [];
            return response({ items: projectFields(visible, url) });
        }
        if (path.startsWith('/api/collections/live_locations/records/')) {
            const id = path.split('/').pop();
            const location = locations.get(id);
            if (!user || !location || location.owner !== user.record.id) {
                return response({ message: 'Not found' }, 404);
            }
            if (method === 'PATCH') {
                const body = JSON.parse(options.body);
                if (body.groupCode !== undefined || body.owner !== undefined) {
                    return response({ message: 'Forbidden' }, 400);
                }
                Object.assign(location, body);
                return response(location);
            }
            if (method === 'DELETE') {
                locations.delete(id);
                return response({});
            }
        }
        return response({ message: `Unexpected ${method} ${path}` }, 500);
    };

    return { calls, fetchImpl, routes, pois, locations, get groupExists() { return groupExists; } };
}

test('staging smoke accepts HTTPS staging and rejects production or unsafe URLs', () => {
    assert.equal(validateStagingServer('https://pb-staging.example.test/'), 'https://pb-staging.example.test');
    assert.throws(() => validateStagingServer('http://pb-staging.example.test'), /HTTPS/);
    assert.throws(() => validateStagingServer('https://mtbpro.ddns.net'), /no a producción/);
    assert.throws(() => validateStagingServer('https://MTBPRO.ddns.net.'), /no a producción/);
    assert.throws(() => validateStagingServer('https://user:pass@pb-staging.example.test'), /no a producción/);
});

test('staging smoke requires two distinct accounts before making requests', async () => {
    let calls = 0;
    const fetchImpl = async () => {
        calls++;
        throw new Error('fetch should not run');
    };
    const baseConfig = {
        server: 'https://pb-staging.example.test',
        email: 'owner@example.test',
        password: 'owner-password',
        memberEmail: 'member@example.test',
        memberPassword: 'member-password',
        fetchImpl
    };

    await assert.rejects(runStagingSmoke({ ...baseConfig, memberEmail: '' }), /PB_STAGING_SMOKE_MEMBER_EMAIL/);
    await assert.rejects(runStagingSmoke({ ...baseConfig, memberEmail: 'owner@example.test' }), /distintas/);
    assert.equal(calls, 0);
});

test('staging smoke exercises cross-account CRUD, membership, live locations and private files then cleans up', async () => {
    const mock = mockStagingServer();
    const result = await runStagingSmoke({
        server: 'https://pb-staging.example.test',
        email: 'owner@example.test',
        password: 'owner-password',
        memberEmail: 'member@example.test',
        memberPassword: 'member-password',
        fetchImpl: mock.fetchImpl
    });

    assert.equal(result.collectionsChecked, COMMUNITY_COLLECTIONS.length);
    assert.equal(result.mailEndpointsChecked, true);
    assert.equal(result.routeCrudChecked, true);
    assert.equal(result.mapPoiCrudChecked, true);
    assert.equal(result.memberAccessChecked, true);
    assert.equal(result.liveLocationAccessChecked, true);
    assert.equal(result.privateFileAccessChecked, true);
    assert.equal(mock.routes.size, 0);
    assert.equal(mock.pois.size, 0);
    assert.equal(mock.locations.size, 0);
    assert.equal(mock.groupExists, true);

    const hasCall = (path, method, token) => mock.calls.some(call =>
        call.path === path && call.method === method && (!token || call.token === token)
    );
    const hasAnonymousCall = path => mock.calls.some(call => call.path === path && !call.token);
    assert.ok(hasCall('/api/collections/routes/records/private-route', 'PATCH', 'member-token'));
    assert.ok(hasCall('/api/collections/routes/records/private-route', 'DELETE', 'member-token'));
    assert.ok(hasCall('/api/mtb/groups/members', 'GET', 'member-token'));
    assert.ok(hasCall('/api/mtb/groups/revoke', 'POST', 'owner-token'));
    assert.ok(hasCall('/api/collections/live_locations/records/location-id', 'PATCH', 'member-token'));
    assert.ok(hasAnonymousCall('/api/collections/routes/records/private-route'));
    assert.ok(hasAnonymousCall('/api/collections/map_pois/records/poi-id'));
    assert.ok(hasAnonymousCall('/api/collections/live_locations/records/location-id'));
    assert.ok(hasAnonymousCall('/api/collections/mtb_group_members/records'));
    assert.ok(hasAnonymousCall('/api/collections/users/request-otp'));
    assert.ok(hasAnonymousCall('/api/collections/users/request-password-reset'));
    assert.ok(mock.calls.some(call => call.path.startsWith('/api/files/routes/') && !call.search.includes('token=')));
    assert.ok(!mock.calls.some(call => call.path === '/api/mtb/groups/delete'));
    const liveLocationFields = mock.calls
        .filter(call => call.path === '/api/collections/live_locations/records')
        .map(call => new URLSearchParams(call.search).get('fields'));
    assert.ok(liveLocationFields.includes('id,lat'));
    assert.ok(liveLocationFields.includes('id,owner,groupCode,lat'));
});

test('staging smoke does not expose file tokens when a download fails', async () => {
    const mock = mockStagingServer();
    const fetchImpl = async (url, options) => {
        if (url.pathname.startsWith('/api/files/routes/') && url.searchParams.has('token')) {
            throw new Error(`Network error at ${url}`);
        }
        return mock.fetchImpl(url, options);
    };
    await assert.rejects(runStagingSmoke({
        server: 'https://pb-staging.example.test',
        email: 'owner@example.test', password: 'owner-password',
        memberEmail: 'member@example.test', memberPassword: 'member-password', fetchImpl
    }), error => {
        assert.match(error.message, /\/api\/files\/routes\//);
        assert.doesNotMatch(error.message, /owner-file-token|member-file-token|token=/);
        return true;
    });
});

test('staging smoke recovers an interrupted run with the member still in its dedicated group', async () => {
    const mock = mockStagingServer({ memberInitiallyJoined: true });
    await runStagingSmoke({
        server: 'https://pb-staging.example.test',
        email: 'owner@example.test',
        password: 'owner-password',
        memberEmail: 'member@example.test',
        memberPassword: 'member-password',
        fetchImpl: mock.fetchImpl
    });

    const revokeIndex = mock.calls.findIndex(call => call.path === '/api/mtb/groups/revoke');
    const joinIndex = mock.calls.findIndex(call => call.path === '/api/mtb/groups/join');
    const joinCall = mock.calls[joinIndex];
    assert.ok(revokeIndex >= 0 && revokeIndex < joinIndex);
    assert.equal(JSON.parse(joinCall.body).code, 'ROTATEDCODE12');
    assert.equal(mock.locations.size, 0);
});

test('staging account deletion smoke rejects production or non-QA accounts before making mutations', async () => {
    const calls = [];
    const fetchImpl = async url => {
        calls.push(url.pathname);
        if (url.pathname === '/api/health') return response({});
        if (url.pathname === '/api/collections/users/auth-with-password') {
            return response({ token: 'rider-token', record: { id: 'rider-id', verified: true, nickname: 'Rider' } });
        }
        throw new Error(`Unexpected request ${url.pathname}`);
    };

    assert.throws(() => validateQaAccountIdentity('rider@example.test', 'Rider'), /QA/);
    assert.throws(() => validateQaAccountIdentity('qa-user@example.test', 'QA', ['qa-user@example.test']), /distinta/);
    assert.doesNotThrow(() => validateQaAccountIdentity('rider@example.test', 'QA Rider'));
    assert.equal(isDedicatedStagingGroup({ name: 'Senda QA group' }), true);
    assert.equal(isDedicatedStagingGroup({ name: 'Weekend Riders' }), false);
    const group = { id: 'group-id', name: 'Senda QA group', isAdmin: true, inviteCode: 'INVITECODE12' };
    assert.equal(findDedicatedObserverGroup({ groups: [group], activeGroupId: 'group-id' }), group);
    assert.equal(findDedicatedObserverGroup({ groups: [group], activeGroupId: '' }), null);

    await assert.rejects(runStagingAccountDeletionSmoke({
        server: 'https://mtbpro.ddns.net',
        qaEmail: 'qa-delete@example.test',
        qaPassword: 'qa-password',
        fetchImpl
    }), /no a producción/);

    await assert.rejects(runStagingAccountDeletionSmoke({
        server: 'https://pb-staging.example.test',
        qaEmail: 'real-rider@example.test',
        qaPassword: 'qa-password',
        fetchImpl
    }), /QA/);
    assert.deepEqual(calls, ['/api/health', '/api/collections/users/auth-with-password']);

    assert.throws(
        () => validateQaAccountEmail('qa-member@example.test', ['owner@example.test', 'qa-member@example.test']),
        /distinta/
    );
    await assert.rejects(runStagingAccountDeletionSmoke({
        server: 'https://pb-staging.example.test',
        qaEmail: 'qa-member@example.test',
        qaPassword: 'qa-password',
        smokeMemberEmail: 'qa-member@example.test',
        fetchImpl
    }), /distinta/);

    assert.equal(calls.length, 2);
});

test('staging account deletion smoke aborts without calling delete if preparation fails', async () => {
    const calls = [];
    const fetchImpl = async (url, options = {}) => {
        calls.push(url.pathname);
        if (url.pathname === '/api/health') return response({});
        if (url.pathname === '/api/collections/users/auth-with-password') {
            return response({ token: 'qa-token', record: { id: 'qa-id', verified: true, nickname: 'QA Rider' } });
        }
        if (url.pathname === '/api/mtb/garage' && (options.method || 'GET') === 'GET') {
            return response({ revision: 0, snapshot: null });
        }
        if (url.pathname === '/api/mtb/garage' && options.method === 'POST') {
            return response({ message: 'Simulated garage failure' }, 500);
        }
        return response({ message: `Unexpected ${url.pathname}` }, 500);
    };

    await assert.rejects(runStagingAccountDeletionSmoke({
        server: 'https://pb-staging.example.test',
        qaEmail: 'qa-delete@example.test',
        qaPassword: 'qa-password',
        fetchImpl
    }), /garaje QA/);

    assert.equal(calls.includes('/api/mtb/account/delete'), false);
});

test('staging account deletion smoke exercises full QA data setup, deletion, and post-delete verification', async () => {
    const calls = [];
    let qaExists = true;
    let qaJoinedGroup = false;
    const garages = new Map();
    const preferences = new Map();
    const routes = new Map();
    const pois = new Map();
    const communityRoutes = new Map();
    const comments = new Map();
    const ratings = new Map();
    const locations = new Map();

    const fetchImpl = async (url, options = {}) => {
        const path = url.pathname;
        const method = options.method || 'GET';
        const token = options.headers && options.headers.Authorization;
        calls.push({ path, method, token });

        if (path === '/api/health') return response({});
        if (path === '/api/collections/users/auth-with-password') {
            const creds = JSON.parse(options.body);
            if (creds.identity === 'rider@example.test') {
                if (!qaExists) return response({ message: 'Failed to authenticate.' }, 400);
                return response({ token: 'qa-secret-token', record: { id: 'qa-id', verified: true, nickname: 'QA Rider' } });
            }
            if (creds.identity === 'owner@example.test') {
                return response({ token: 'owner-secret-token', record: { id: 'owner-id', verified: true, nickname: 'Owner' } });
            }
            return response({ message: 'Failed to authenticate.' }, 400);
        }

        const isQa = qaExists && token === 'qa-secret-token';
        const isObserver = token === 'owner-secret-token';
        if (!isQa && !isObserver) {
            if (path.startsWith('/api/files/routes/')) {
                const fileToken = new URLSearchParams(url.search).get('token');
                if (fileToken !== 'qa-file-token' || !routes.size) return response({ message: 'Not found' }, 404);
                return response('{"points":[]}', 200, { 'Content-Type': 'application/json' });
            }
            return response({ message: 'Unauthorized' }, 401);
        }

        if (path === '/api/mtb/groups/my') {
            if (isObserver) {
                return response({
                    groups: [{ id: 'group-id', name: 'Staging QA Group', isAdmin: true, inviteCode: 'INVITECODE12' }],
                    activeGroupId: 'group-id'
                });
            }
            return response({ groups: qaJoinedGroup ? [{ id: 'group-id', isAdmin: false }] : [] });
        }
        if (path === '/api/mtb/garage' && method === 'GET') {
            const rec = garages.get('qa-id');
            return response(rec || { revision: 0, snapshot: null });
        }
        if (path === '/api/mtb/garage' && method === 'POST') {
            const body = JSON.parse(options.body);
            garages.set('qa-id', { revision: body.revision + 1, snapshot: body.snapshot });
            return response({ revision: body.revision + 1 });
        }
        if (path === '/api/collections/mtb_user_preferences/records' && method === 'GET') {
            return response({ items: Array.from(preferences.values()) });
        }
        if (path === '/api/collections/mtb_user_preferences/records' && method === 'POST') {
            const rec = { id: 'pref-1', ...JSON.parse(options.body) };
            preferences.set(rec.id, rec);
            return response(rec);
        }
        if (path === '/api/collections/routes/records' && method === 'POST') {
            const form = options.body;
            const rec = { id: 'route-1', owner: form.get('owner'), track: form.get('track').name };
            routes.set(rec.id, rec);
            return response(rec);
        }
        if (path === '/api/files/token' && method === 'POST') {
            return response({ token: 'qa-file-token' });
        }
        if (path.startsWith('/api/files/routes/')) {
            if (!routes.size) return response({ message: 'Not found' }, 404);
            return response('{"points":[]}', 200, { 'Content-Type': 'application/json' });
        }
        if (path === '/api/collections/map_pois/records' && method === 'POST') {
            const rec = { id: 'poi-1', ...JSON.parse(options.body) };
            pois.set(rec.id, rec);
            return response(rec);
        }
        if (path === '/api/collections/community_routes/records' && method === 'POST') {
            const rec = { id: 'croute-1', ...JSON.parse(options.body) };
            communityRoutes.set(rec.id, rec);
            return response(rec);
        }
        if (path === '/api/collections/community_routes/records' && method === 'GET') {
            return response({ items: Array.from(communityRoutes.values()) });
        }
        if (path === '/api/collections/community_route_comments/records' && method === 'POST') {
            const rec = { id: 'comment-1', ...JSON.parse(options.body) };
            comments.set(rec.id, rec);
            return response(rec);
        }
        if (path === '/api/collections/community_route_comments/records' && method === 'GET') {
            return response({ items: Array.from(comments.values()) });
        }
        if (path === '/api/collections/community_route_ratings/records' && method === 'POST') {
            const rec = { id: 'rating-1', ...JSON.parse(options.body) };
            ratings.set(rec.id, rec);
            return response(rec);
        }
        if (path === '/api/collections/community_route_ratings/records' && method === 'GET') {
            return response({ items: Array.from(ratings.values()) });
        }
        if (path === '/api/mtb/groups/join' && method === 'POST') {
            qaJoinedGroup = true;
            return response({ group: { id: 'group-id' } });
        }
        if (path === '/api/collections/live_locations/records' && method === 'POST') {
            const rec = { id: 'live-1', ...JSON.parse(options.body) };
            locations.set(rec.id, rec);
            return response(rec);
        }
        if (path === '/api/mtb/account/delete' && method === 'POST') {
            assert.equal(JSON.parse(options.body).password, 'qa-super-secret-password');
            qaExists = false;
            qaJoinedGroup = false;
            garages.clear();
            preferences.clear();
            routes.clear();
            pois.clear();
            communityRoutes.clear();
            comments.clear();
            ratings.clear();
            locations.clear();
            return response({ ok: true });
        }
        if (path === '/api/mtb/groups/members') {
            const members = [{ userId: 'owner-id', isAdmin: true }];
            if (qaJoinedGroup) members.push({ userId: 'qa-id', isAdmin: false });
            return response({ members });
        }
        if (path === '/api/mtb/groups/live') {
            return response({ items: Array.from(locations.values()) });
        }
        return response({ message: `Unexpected ${method} ${path}` }, 500);
    };

    const result = await runStagingAccountDeletionSmoke({
        server: 'https://pb-staging.example.test',
        qaEmail: 'rider@example.test',
        qaPassword: 'qa-super-secret-password',
        observerEmail: 'owner@example.test',
        observerPassword: 'owner-super-secret-password',
        fetchImpl
    });

    assert.equal(result.ok, true);
    assert.equal(result.qaUserId, 'qa-id');
    assert.equal(qaExists, false);
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(serialized, /qa-super-secret-password|owner-super-secret-password|qa-secret-token|owner-secret-token/);
    assert.equal(calls.filter(call => call.path === '/api/mtb/account/delete').length, 2);
});
