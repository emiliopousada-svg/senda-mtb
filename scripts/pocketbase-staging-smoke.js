'use strict';

const crypto = require('node:crypto');

const PRODUCTION_HOST = 'mtbpro.ddns.net';
const COMMUNITY_COLLECTIONS = [
    'community_routes',
    'community_route_comments',
    'community_route_ratings'
];
const DENIED_STATUSES = new Set([400, 401, 403, 404]);

function validateStagingServer(value) {
    let url;
    try {
        url = new URL(String(value || '').trim());
    } catch (_) {
        throw new Error('MTB_STAGING_SERVER debe ser una URL HTTPS válida.');
    }

    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
        || url.pathname !== '/' || url.hostname.toLowerCase().replace(/\.+$/, '') === PRODUCTION_HOST) {
        throw new Error('MTB_STAGING_SERVER debe apuntar por HTTPS al staging, no a producción.');
    }

    return url.origin;
}

async function request(fetchImpl, baseUrl, route, options = {}) {
    try {
        return await fetchImpl(new URL(route, baseUrl), {
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            ...options
        });
    } catch (error) {
        const pathname = new URL(route, baseUrl).pathname;
        throw new Error(`No se pudo completar la comprobación PocketBase (${pathname}): ${error.name || 'Error de red'}`);
    }
}

async function api(fetchImpl, baseUrl, route, { token, method = 'GET', body } = {}) {
    const headers = {};
    if (token) headers.Authorization = token;
    let requestBody = body;
    if (body !== undefined && !(body instanceof FormData)) {
        headers['Content-Type'] = 'application/json';
        requestBody = JSON.stringify(body);
    }
    return request(fetchImpl, baseUrl, route, { method, headers, body: requestBody });
}

async function responseJson(response, description) {
    try {
        return await response.json();
    } catch (_) {
        throw new Error(`${description} no devolvió JSON válido (HTTP ${response.status}).`);
    }
}

async function expectSuccess(response, description) {
    if (!response.ok) {
        const body = await responseJson(response, description).catch(() => null);
        const detail = body && body.message ? `: ${body.message}` : '';
        throw new Error(`${description} falló con HTTP ${response.status}${detail}.`);
    }
    if (response.status === 204) return {};
    return responseJson(response, description);
}

function expectDenied(response, description) {
    if (!DENIED_STATUSES.has(response.status)) {
        throw new Error(`${description} debía estar denegado, pero respondió HTTP ${response.status}.`);
    }
}

function recordListRoute(collection, filter, fields = 'id') {
    const params = new URLSearchParams({ perPage: '50', fields });
    if (filter) params.set('filter', filter);
    return `/api/collections/${collection}/records?${params}`;
}

function makeRouteForm(ownerId, clientId, name, trackContents, filename) {
    const form = new FormData();
    form.set('owner', ownerId);
    form.set('clientId', String(clientId));
    form.set('name', name);
    form.set('track', new Blob([trackContents], { type: 'application/json' }), filename);
    return form;
}

async function login(fetchImpl, baseUrl, email, password, description) {
    const response = await request(fetchImpl, baseUrl, '/api/collections/users/auth-with-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: email, password })
    });
    const auth = await expectSuccess(response, `La autenticación ${description}`);
    if (!auth || typeof auth.token !== 'string' || !auth.token || !auth.record || !auth.record.id) {
        throw new Error(`PocketBase no devolvió una sesión válida para ${description}.`);
    }
    if (auth.record.verified !== true || !String(auth.record.nickname || '').trim()) {
        throw new Error(`La cuenta ${description} debe estar verificada y tener apodo para probar grupos.`);
    }
    return auth;
}

async function checkMailEndpoints(fetchImpl, baseUrl, email) {
    const otpResponse = await api(fetchImpl, baseUrl, '/api/collections/users/request-otp', {
        method: 'POST',
        body: { email }
    });
    const otp = await expectSuccess(otpResponse, 'La solicitud de OTP de staging');
    if (!otp || !String(otp.otpId || '').trim()) {
        throw new Error('La solicitud de OTP no devolvió un identificador de código.');
    }

    const resetResponse = await api(fetchImpl, baseUrl, '/api/collections/users/request-password-reset', {
        method: 'POST',
        body: { email }
    });
    await expectSuccess(resetResponse, 'La solicitud de recuperación de contraseña de staging');
}

async function runStagingSmoke({ server, email, password, memberEmail, memberPassword, fetchImpl = fetch }) {
    const baseUrl = validateStagingServer(server);
    if (!String(email || '').trim() || !String(password || '')
        || !String(memberEmail || '').trim() || !String(memberPassword || '')) {
        throw new Error(
            'Configura PB_STAGING_SMOKE_EMAIL, PB_STAGING_SMOKE_PASSWORD, '
            + 'PB_STAGING_SMOKE_MEMBER_EMAIL y PB_STAGING_SMOKE_MEMBER_PASSWORD.'
        );
    }
    if (String(email).trim().toLowerCase() === String(memberEmail).trim().toLowerCase()) {
        throw new Error('Las cuentas de smoke test deben ser distintas.');
    }

    const health = await request(fetchImpl, baseUrl, '/api/health');
    if (!health.ok) throw new Error(`El health check de PocketBase devolvió HTTP ${health.status}.`);

    const owner = await login(fetchImpl, baseUrl, email, password, 'propietaria');
    const member = await login(fetchImpl, baseUrl, memberEmail, memberPassword, 'miembro');
    if (owner.record.id === member.record.id) {
        throw new Error('Las credenciales de smoke test deben pertenecer a dos cuentas distintas.');
    }
    await checkMailEndpoints(fetchImpl, baseUrl, memberEmail);

    const ownerGroupsResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/my', { token: owner.token });
    const ownerGroups = await expectSuccess(ownerGroupsResponse, 'La comprobación del grupo de smoke test');
    const smokeGroup = ownerGroups.groups && ownerGroups.groups.length === 1
        ? ownerGroups.groups[0]
        : null;
    if (!smokeGroup || !smokeGroup.id || !smokeGroup.isAdmin || !smokeGroup.inviteCode
        || ownerGroups.activeGroupId !== smokeGroup.id) {
        throw new Error(
            'La cuenta propietaria debe ser administradora de un único grupo de staging dedicado y tenerlo activo.'
        );
    }
    let smokeInviteCode = smokeGroup.inviteCode;

    const memberGroupsResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/my', { token: member.token });
    const memberGroups = await expectSuccess(memberGroupsResponse, 'La comprobación del miembro de smoke test');
    if (!memberGroups || !Array.isArray(memberGroups.groups)) {
        throw new Error('La respuesta de grupos del miembro no tiene el formato esperado.');
    }
    if (memberGroups.groups.length) {
        const alreadyJoined = memberGroups.groups.length === 1
            && memberGroups.groups[0].id === smokeGroup.id
            && memberGroups.activeGroupId === smokeGroup.id;
        if (!alreadyJoined) {
            throw new Error('La cuenta miembro debe estar fuera de cualquier grupo salvo el grupo de smoke test.');
        }
        const cleanupMembership = await api(fetchImpl, baseUrl, '/api/mtb/groups/revoke', {
            token: owner.token,
            method: 'POST',
            body: { userId: member.record.id }
        });
        await expectSuccess(cleanupMembership, 'La limpieza de una membresía de smoke test anterior');
        memberGroups.groups = [];
        memberGroups.activeGroupId = '';
        const refreshedOwnerGroupsResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/my', { token: owner.token });
        const refreshedOwnerGroups = await expectSuccess(
            refreshedOwnerGroupsResponse,
            'La renovación de la invitación de smoke test'
        );
        smokeInviteCode = refreshedOwnerGroups.groups && refreshedOwnerGroups.groups.length === 1
            ? refreshedOwnerGroups.groups[0].inviteCode
            : '';
        if (!smokeInviteCode) throw new Error('No se pudo renovar el código del grupo de smoke test.');
    }
    if (memberGroups.activeGroupId) {
        throw new Error('La cuenta miembro debe estar fuera de grupos antes de ejecutar la prueba.');
    }

    const rosterResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/members', { token: owner.token });
    const roster = await expectSuccess(rosterResponse, 'La comprobación de aislamiento del grupo');
    if (!Array.isArray(roster.members)
        || roster.members.length !== 1
        || roster.members[0].userId !== owner.record.id) {
        throw new Error('El grupo de smoke test debe contener solo las cuentas dedicadas de la prueba.');
    }

    const oldLocationsResponse = await api(
        fetchImpl,
        baseUrl,
        recordListRoute('live_locations', `owner = "${owner.record.id}" && groupCode = "${smokeGroup.id}"`),
        { token: owner.token }
    );
    const oldLocations = await expectSuccess(oldLocationsResponse, 'La limpieza de ubicaciones de una ejecución anterior');
    for (const oldLocation of oldLocations.items) {
        const deleteResponse = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/live_locations/records/${oldLocation.id}`,
            { token: owner.token, method: 'DELETE' }
        );
        await expectSuccess(deleteResponse, 'La eliminación de una ubicación de una ejecución anterior');
    }

    for (const collection of COMMUNITY_COLLECTIONS) {
        const response = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/${collection}/records?perPage=1&fields=id`,
            { token: owner.token }
        );
        const page = await expectSuccess(response, `La lectura autenticada de ${collection}`);
        if (!page || !Array.isArray(page.items)) {
            throw new Error(`La respuesta de ${collection} no tiene el formato esperado.`);
        }
        const anonymousResponse = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/${collection}/records?perPage=1&fields=id`
        );
        const anonymousPage = await expectSuccess(
            anonymousResponse,
            `La lectura anónima de ${collection}`
        );
        if (!Array.isArray(anonymousPage.items) || anonymousPage.items.length) {
            throw new Error(`Una sesión anónima pudo listar registros de ${collection}.`);
        }
    }

    const groupProbe = await api(fetchImpl, baseUrl, '/api/mtb/groups/create', {
        token: owner.token,
        method: 'POST',
        body: { name: '' }
    });
    const groupError = await responseJson(groupProbe, 'La validación de grupos');
    if (groupProbe.status !== 400 || groupError.message !== 'Escribe un nombre para el grupo.') {
        throw new Error('El endpoint autenticado de grupos no respondió con la validación esperada.');
    }

    const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const routeClientId = Date.now() * 1000 + crypto.randomInt(1000);
    const routeName = `staging-smoke-${suffix}`;
    const poiClientId = `staging-smoke-${suffix}`;
    const trackContents = JSON.stringify({ points: [[40, -3], [40.001, -3.001]] });
    let routeId = '';
    let poiId = '';
    let groupId = smokeGroup.id;
    let locationId = '';
    let memberJoined = false;
    let result;
    let smokeError;

    try {
        const routeForm = makeRouteForm(
            owner.record.id,
            routeClientId,
            routeName,
            trackContents,
            `${routeName}.json`
        );
        const routeResponse = await api(fetchImpl, baseUrl, '/api/collections/routes/records', {
            token: owner.token,
            method: 'POST',
            body: routeForm
        });
        const route = await expectSuccess(routeResponse, 'La creación de una ruta privada');
        if (!route.id || !route.track) throw new Error('La ruta privada no devolvió su ID o archivo.');
        routeId = route.id;

        const ownRoute = await api(fetchImpl, baseUrl, `/api/collections/routes/records/${routeId}`, {
            token: owner.token
        });
        await expectSuccess(ownRoute, 'La lectura de la ruta privada por su propietaria');

        const routeListForMember = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('routes', `owner = "${owner.record.id}" && clientId = ${routeClientId}`),
            { token: member.token }
        );
        const hiddenRoutes = await expectSuccess(routeListForMember, 'La lista privada de rutas');
        if (hiddenRoutes.items.length) throw new Error('Otra cuenta pudo listar una ruta privada.');
        const routeListForAnonymousResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('routes', `owner = "${owner.record.id}" && clientId = ${routeClientId}`)
        );
        const routeListForAnonymous = await expectSuccess(
            routeListForAnonymousResponse,
            'La lista anónima de rutas privadas'
        );
        if (routeListForAnonymous.items.length) throw new Error('Una sesión anónima pudo listar una ruta privada.');

        const routeForMember = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`,
            { token: member.token }
        );
        expectDenied(routeForMember, 'La lectura de una ruta privada por otra cuenta');
        const routeForAnonymous = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`
        );
        expectDenied(routeForAnonymous, 'La lectura de una ruta privada sin sesión');

        const deniedRouteUpdate = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`,
            { token: member.token, method: 'PATCH', body: { name: 'unauthorized-change' } }
        );
        expectDenied(deniedRouteUpdate, 'La actualización de una ruta ajena');
        const deniedRouteDelete = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`,
            { token: member.token, method: 'DELETE' }
        );
        expectDenied(deniedRouteDelete, 'El borrado de una ruta ajena');
        const routeAfterDeniedWritesResponse = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`,
            { token: owner.token }
        );
        const routeAfterDeniedWrites = await expectSuccess(
            routeAfterDeniedWritesResponse,
            'La verificación de integridad de la ruta privada'
        );
        if (routeAfterDeniedWrites.owner !== owner.record.id || routeAfterDeniedWrites.name !== routeName) {
            throw new Error('Una cuenta ajena pudo modificar la ruta privada.');
        }

        const routeUpdate = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`,
            { token: owner.token, method: 'PATCH', body: { name: `${routeName}-updated` } }
        );
        await expectSuccess(routeUpdate, 'La actualización de una ruta propia');
        const ownerTransfer = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`,
            { token: owner.token, method: 'PATCH', body: { owner: member.record.id } }
        );
        expectDenied(ownerTransfer, 'El cambio del propietario de una ruta');
        const routeAfterTransferResponse = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/routes/records/${routeId}`,
            { token: owner.token }
        );
        const routeAfterTransfer = await expectSuccess(routeAfterTransferResponse, 'La comprobación del propietario de la ruta');
        if (routeAfterTransfer.owner !== owner.record.id) {
            throw new Error('La propietaria pudo transferir una ruta privada mediante la API de registros.');
        }

        const ownerFileTokenResponse = await api(fetchImpl, baseUrl, '/api/files/token', {
            token: owner.token,
            method: 'POST'
        });
        const ownerFileToken = await expectSuccess(ownerFileTokenResponse, 'La emisión del token de archivo');
        if (!ownerFileToken.token) throw new Error('PocketBase no devolvió un token de archivo.');
        const fileRoute = `/api/files/routes/${routeId}/${encodeURIComponent(route.track)}?token=${encodeURIComponent(ownerFileToken.token)}`;
        const ownerFile = await request(fetchImpl, baseUrl, fileRoute);
        if (!ownerFile.ok || await ownerFile.text() !== trackContents) {
            throw new Error('La propietaria no pudo descargar el track privado.');
        }

        const unauthenticatedFile = await request(
            fetchImpl,
            baseUrl,
            `/api/files/routes/${routeId}/${encodeURIComponent(route.track)}`
        );
        expectDenied(unauthenticatedFile, 'La descarga del track privado sin token');
        const memberFileTokenResponse = await api(fetchImpl, baseUrl, '/api/files/token', {
            token: member.token,
            method: 'POST'
        });
        const memberFileToken = await expectSuccess(memberFileTokenResponse, 'El token de archivo del miembro');
        if (!memberFileToken.token) throw new Error('PocketBase no devolvió el token del miembro.');
        const memberFile = await request(
            fetchImpl,
            baseUrl,
            `/api/files/routes/${routeId}/${encodeURIComponent(route.track)}?token=${encodeURIComponent(memberFileToken.token)}`
        );
        expectDenied(memberFile, 'La descarga del track privado por otra cuenta');

        const poiCreateResponse = await api(fetchImpl, baseUrl, '/api/collections/map_pois/records', {
            token: owner.token,
            method: 'POST',
            body: {
                owner: owner.record.id,
                clientId: poiClientId,
                type: 'fountain',
                name: routeName,
                lat: 40,
                lng: -3
            }
        });
        const poi = await expectSuccess(poiCreateResponse, 'La creación de un punto de mapa');
        poiId = poi.id;

        const anonymousPoisResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('map_pois', '')
        );
        const anonymousPois = await expectSuccess(anonymousPoisResponse, 'La lista anónima de puntos de mapa');
        if (anonymousPois.items.length) throw new Error('Una sesión anónima pudo listar puntos de mapa.');
        const anonymousPoi = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/map_pois/records/${poiId}`
        );
        expectDenied(anonymousPoi, 'La lectura anónima de un punto de mapa');
        const poiVisibleToMember = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/map_pois/records/${poiId}`,
            { token: member.token }
        );
        await expectSuccess(poiVisibleToMember, 'La lectura autenticada de un punto de mapa');
        const deniedPoiUpdate = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/map_pois/records/${poiId}`,
            { token: member.token, method: 'PATCH', body: { name: 'unauthorized-change' } }
        );
        expectDenied(deniedPoiUpdate, 'La actualización de un punto ajeno');
        const deniedPoiDelete = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/map_pois/records/${poiId}`,
            { token: member.token, method: 'DELETE' }
        );
        expectDenied(deniedPoiDelete, 'El borrado de un punto ajeno');
        const poiAfterDeniedWritesResponse = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/map_pois/records/${poiId}`,
            { token: owner.token }
        );
        const poiAfterDeniedWrites = await expectSuccess(
            poiAfterDeniedWritesResponse,
            'La verificación de integridad del punto de mapa'
        );
        if (poiAfterDeniedWrites.name !== routeName) {
            throw new Error('Una cuenta ajena pudo modificar un punto de mapa.');
        }
        const poiUpdate = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/map_pois/records/${poiId}`,
            { token: owner.token, method: 'PATCH', body: { name: `${routeName}-updated` } }
        );
        await expectSuccess(poiUpdate, 'La actualización de un punto propio');
        const poiDelete = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/map_pois/records/${poiId}`,
            { token: owner.token, method: 'DELETE' }
        );
        await expectSuccess(poiDelete, 'El borrado de un punto propio');
        poiId = '';

        const locationCreateResponse = await api(fetchImpl, baseUrl, '/api/collections/live_locations/records', {
            token: owner.token,
            method: 'POST',
            body: {
                owner: owner.record.id,
                groupCode: groupId,
                lat: 40,
                lon: -3,
                accuracy: 5,
                name: 'smoke-location'
            }
        });
        const location = await expectSuccess(locationCreateResponse, 'La publicación de una ubicación propia');
        locationId = location.id;

        const outsiderLiveListResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('live_locations', `groupCode = "${groupId}"`),
            { token: member.token }
        );
        const outsiderLiveList = await expectSuccess(outsiderLiveListResponse, 'La lista de ubicaciones de otro grupo');
        if (outsiderLiveList.items.length) throw new Error('Una cuenta ajena al grupo pudo ver ubicaciones.');
        const anonymousLiveListResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('live_locations', `groupCode = "${groupId}"`)
        );
        const anonymousLiveList = await expectSuccess(anonymousLiveListResponse, 'La lista anónima de ubicaciones');
        if (anonymousLiveList.items.length) throw new Error('Una sesión anónima pudo ver ubicaciones en vivo.');
        const anonymousLocation = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/live_locations/records/${location.id}`
        );
        expectDenied(anonymousLocation, 'La lectura de una ubicación sin sesión');
        const outsiderGroupLive = await api(fetchImpl, baseUrl, '/api/mtb/groups/live', { token: member.token });
        if (outsiderGroupLive.status !== 404) {
            throw new Error(`La consulta del grupo sin pertenencia debía responder HTTP 404, recibió ${outsiderGroupLive.status}.`);
        }

        const joinResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/join', {
            token: member.token,
            method: 'POST',
            body: { code: smokeInviteCode }
        });
        await expectSuccess(joinResponse, 'La incorporación del miembro de prueba');
        memberJoined = true;

        const membersResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/members', { token: owner.token });
        const members = await expectSuccess(membersResponse, 'La lectura de miembros por la administradora');
        if (!Array.isArray(members.members)
            || !members.members.some(item => item.userId === owner.record.id && item.isAdmin)
            || !members.members.some(item => item.userId === member.record.id)) {
            throw new Error('La administradora no recibió la lista esperada de miembros.');
        }
        const memberReadMembers = await api(fetchImpl, baseUrl, '/api/mtb/groups/members', { token: member.token });
        if (memberReadMembers.status !== 403) {
            throw new Error(`Un miembro no administrador debía recibir HTTP 403 al listar miembros, recibió ${memberReadMembers.status}.`);
        }
        const directMembershipRead = await api(
            fetchImpl,
            baseUrl,
            '/api/collections/mtb_group_members/records?perPage=1',
            { token: member.token }
        );
        expectDenied(directMembershipRead, 'La lectura directa de la colección de membresías');
        const anonymousMembershipRead = await api(
            fetchImpl,
            baseUrl,
            '/api/collections/mtb_group_members/records?perPage=1'
        );
        expectDenied(anonymousMembershipRead, 'La lectura anónima de la colección de membresías');

        const liveResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/live', { token: member.token });
        const live = await expectSuccess(liveResponse, 'La lectura de ubicaciones por un miembro');
        if (!Array.isArray(live.items) || !live.items.some(item => item.id === location.id)) {
            throw new Error('El miembro del grupo no recibió la ubicación compartida.');
        }
        const memberLiveListResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('live_locations', `groupCode = "${groupId}"`),
            { token: member.token }
        );
        const memberLiveList = await expectSuccess(memberLiveListResponse, 'La lista de ubicaciones del grupo');
        if (!Array.isArray(memberLiveList.items) || memberLiveList.items.some(item => item.id === location.id)) {
            throw new Error('Un miembro pudo leer directamente la ubicación de otra cuenta.');
        }

        const forgedLocation = await api(fetchImpl, baseUrl, '/api/collections/live_locations/records', {
            token: member.token,
            method: 'POST',
            body: {
                owner: owner.record.id,
                groupCode: groupId,
                lat: 41,
                lon: -4,
                accuracy: 5,
                name: 'forged-owner'
            }
        });
        expectDenied(forgedLocation, 'La publicación de una ubicación en nombre de otra cuenta');
        const deniedLocationUpdate = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/live_locations/records/${location.id}`,
            { token: member.token, method: 'PATCH', body: { lat: 41 } }
        );
        expectDenied(deniedLocationUpdate, 'La actualización de la ubicación de otra cuenta');
        const deniedLocationDelete = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/live_locations/records/${location.id}`,
            { token: member.token, method: 'DELETE' }
        );
        expectDenied(deniedLocationDelete, 'El borrado de la ubicación de otra cuenta');
        const locationListAfterDeniedWritesResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('live_locations', `owner = "${owner.record.id}" && groupCode = "${groupId}"`, 'id,lat'),
            { token: owner.token }
        );
        const locationListAfterDeniedWrites = await expectSuccess(
            locationListAfterDeniedWritesResponse,
            'La verificación de integridad de las ubicaciones'
        );
        if (locationListAfterDeniedWrites.items.length !== 1
            || locationListAfterDeniedWrites.items[0].id !== location.id
            || locationListAfterDeniedWrites.items[0].lat !== 40) {
            throw new Error('Una cuenta ajena pudo crear, modificar o borrar una ubicación.');
        }

        const locationUpdate = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/live_locations/records/${location.id}`,
            { token: owner.token, method: 'PATCH', body: { lat: 40.002, lon: -3.002 } }
        );
        await expectSuccess(locationUpdate, 'La actualización de una ubicación propia');
        const locationGroupTransfer = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/live_locations/records/${location.id}`,
            { token: owner.token, method: 'PATCH', body: { owner: member.record.id } }
        );
        expectDenied(locationGroupTransfer, 'El cambio del propietario de una ubicación existente');
        const ownerLocationAfterTransferResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute(
                'live_locations',
                `owner = "${owner.record.id}" && groupCode = "${groupId}"`,
                'id,owner,groupCode,lat'
            ),
            { token: owner.token }
        );
        const ownerLocationAfterTransfer = await expectSuccess(
            ownerLocationAfterTransferResponse,
            'La comprobación del propietario de la ubicación'
        );
        if (ownerLocationAfterTransfer.items.length !== 1
            || ownerLocationAfterTransfer.items[0].owner !== owner.record.id
            || ownerLocationAfterTransfer.items[0].groupCode !== groupId
            || ownerLocationAfterTransfer.items[0].lat !== 40.002) {
            throw new Error('La propietaria pudo transferir una ubicación a otra cuenta.');
        }

        const revokeResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/revoke', {
            token: owner.token,
            method: 'POST',
            body: { userId: member.record.id }
        });
        await expectSuccess(revokeResponse, 'La revocación del miembro de prueba');
        memberJoined = false;
        const revokedLiveResponse = await api(fetchImpl, baseUrl, '/api/mtb/groups/live', { token: member.token });
        if (revokedLiveResponse.status !== 404) {
            throw new Error(`La persona revocada debía perder el acceso al grupo (HTTP 404), recibió ${revokedLiveResponse.status}.`);
        }
        const revokedListResponse = await api(
            fetchImpl,
            baseUrl,
            recordListRoute('live_locations', `groupCode = "${groupId}"`),
            { token: member.token }
        );
        const revokedList = await expectSuccess(revokedListResponse, 'La lista tras revocar la membresía');
        if (revokedList.items.length) throw new Error('Una persona revocada siguió viendo ubicaciones del grupo.');

        const locationDelete = await api(
            fetchImpl,
            baseUrl,
            `/api/collections/live_locations/records/${location.id}`,
            { token: owner.token, method: 'DELETE' }
        );
        await expectSuccess(locationDelete, 'El borrado de una ubicación propia');
        locationId = '';

        result = {
            collectionsChecked: COMMUNITY_COLLECTIONS.length,
            mailEndpointsChecked: true,
            routeCrudChecked: true,
            mapPoiCrudChecked: true,
            memberAccessChecked: true,
            liveLocationAccessChecked: true,
            privateFileAccessChecked: true
        };
    } catch (error) {
        smokeError = error;
    }

    const cleanupErrors = [];
    if (memberJoined) {
        try {
            const response = await api(fetchImpl, baseUrl, '/api/mtb/groups/revoke', {
                token: owner.token,
                method: 'POST',
                body: { userId: member.record.id }
            });
            if (!response.ok) cleanupErrors.push(`membresía temporal: HTTP ${response.status}`);
        } catch (error) {
            cleanupErrors.push(`membresía temporal: ${error.message}`);
        }
    }
    if (locationId) {
        try {
            const response = await api(
                fetchImpl,
                baseUrl,
                `/api/collections/live_locations/records/${locationId}`,
                { token: owner.token, method: 'DELETE' }
            );
            if (!response.ok && response.status !== 404) cleanupErrors.push(`ubicación en vivo: HTTP ${response.status}`);
        } catch (error) {
            cleanupErrors.push(`ubicación en vivo: ${error.message}`);
        }
    }
    if (poiId) {
        try {
            const response = await api(fetchImpl, baseUrl, `/api/collections/map_pois/records/${poiId}`, {
                token: owner.token,
                method: 'DELETE'
            });
            if (!response.ok && response.status !== 404) cleanupErrors.push(`punto de mapa: HTTP ${response.status}`);
        } catch (error) {
            cleanupErrors.push(`punto de mapa: ${error.message}`);
        }
    }
    if (routeId) {
        try {
            const response = await api(fetchImpl, baseUrl, `/api/collections/routes/records/${routeId}`, {
                token: owner.token,
                method: 'DELETE'
            });
            if (!response.ok && response.status !== 404) cleanupErrors.push(`ruta privada: HTTP ${response.status}`);
        } catch (error) {
            cleanupErrors.push(`ruta privada: ${error.message}`);
        }
    }
    if (smokeError || cleanupErrors.length) {
        const details = [];
        if (smokeError) details.push(smokeError.message);
        if (cleanupErrors.length) details.push(`Falló la limpieza (${cleanupErrors.join('; ')}).`);
        throw new Error(details.join(' '));
    }

    return result;
}

async function main() {
    try {
        const result = await runStagingSmoke({
            server: process.env.MTB_STAGING_SERVER,
            email: process.env.PB_STAGING_SMOKE_EMAIL,
            password: process.env.PB_STAGING_SMOKE_PASSWORD,
            memberEmail: process.env.PB_STAGING_SMOKE_MEMBER_EMAIL,
            memberPassword: process.env.PB_STAGING_SMOKE_MEMBER_PASSWORD
        });
        console.log(
            `PocketBase staging smoke OK: health, auth de 2 cuentas, ${result.collectionsChecked} colecciones, `
            + 'flujos OTP/reset, CRUD privado/puntos, membresías, live locations y archivos privados.'
        );
    } catch (error) {
        console.error(`PocketBase staging smoke failed: ${error.message}`);
        process.exitCode = 1;
    }
}

if (require.main === module) main();

module.exports = { COMMUNITY_COLLECTIONS, runStagingSmoke, validateStagingServer };
