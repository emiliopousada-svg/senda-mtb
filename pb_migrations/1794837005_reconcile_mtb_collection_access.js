const AUTH = '@request.auth.id != ""'
const OWNER_ONLY = `${AUTH} && owner = @request.auth.id`
const OWNER_CREATE = `${AUTH} && @request.body.owner = @request.auth.id`
const OWNER_UPDATE = `${OWNER_ONLY} && (@request.body.owner:isset = false || @request.body.owner = @request.auth.id)`
const VERIFIED_PREFIX = "(@request.auth.verified = true) && ("

function verified(rule) {
    return typeof rule === "string" ? `${VERIFIED_PREFIX}${rule})` : rule
}

function fieldType(field) {
    return typeof field.type === "function" ? field.type() : field.type
}

function requireField(collection, name, type, collectionId) {
    const field = collection.fields.getByName(name)
    if (!field || fieldType(field) !== type
        || (collectionId && field.collectionId !== collectionId)) {
        throw new Error(`Cannot reconcile ${collection.name}.${name}: expected ${type}${collectionId ? ` relation to ${collectionId}` : ""}`)
    }
    return field
}

const ACCESS_RULES = {
    routes: {
        listRule: OWNER_ONLY,
        viewRule: OWNER_ONLY,
        createRule: OWNER_CREATE,
        updateRule: OWNER_UPDATE,
        deleteRule: OWNER_ONLY,
    },
    map_pois: {
        listRule: AUTH,
        viewRule: AUTH,
        createRule: OWNER_CREATE,
        updateRule: OWNER_UPDATE,
        deleteRule: OWNER_ONLY,
    },
    mtb_groups: {
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
    },
    mtb_group_members: {
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
    },
    live_locations: {
        listRule: `${AUTH} && @request.auth.groupCode != "" && groupCode = @request.auth.groupCode && @collection.mtb_group_members.group ?= groupCode && @collection.mtb_group_members.user ?= @request.auth.id`,
        viewRule: `${AUTH} && @request.auth.groupCode != "" && groupCode = @request.auth.groupCode && @collection.mtb_group_members.group ?= groupCode && @collection.mtb_group_members.user ?= @request.auth.id`,
        createRule: verified(`${AUTH} && @request.auth.groupCode != "" && @request.body.owner = @request.auth.id && @request.body.groupCode = @request.auth.groupCode && @collection.mtb_group_members.group ?= @request.body.groupCode && @collection.mtb_group_members.user ?= @request.auth.id`),
        updateRule: verified(`${AUTH} && owner = @request.auth.id && groupCode = @request.auth.groupCode && @request.body.owner:changed = false && @request.body.groupCode:changed = false && @collection.mtb_group_members.group ?= groupCode && @collection.mtb_group_members.user ?= @request.auth.id`),
        deleteRule: verified(OWNER_ONLY),
    },
    mtb_group_ranking_entries: {
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
    },
    community_routes: {
        listRule: `${AUTH} && published = true`,
        viewRule: `${AUTH} && published = true`,
        createRule: verified(OWNER_CREATE),
        updateRule: verified(OWNER_UPDATE),
        deleteRule: null,
    },
    community_segments: {
        listRule: `${AUTH} && route.published = true`,
        viewRule: `${AUTH} && route.published = true`,
        createRule: verified(`${OWNER_CREATE} && route.published = true`),
        updateRule: verified(OWNER_UPDATE),
        deleteRule: verified(OWNER_ONLY),
    },
    community_route_efforts: {
        listRule: `${AUTH} && verified = true && route.published = true`,
        viewRule: `${AUTH} && verified = true && route.published = true`,
        createRule: null,
        updateRule: null,
        deleteRule: verified(OWNER_ONLY),
    },
    community_segment_efforts: {
        listRule: `${AUTH} && verified = true && segment.route.published = true`,
        viewRule: `${AUTH} && verified = true && segment.route.published = true`,
        createRule: null,
        updateRule: null,
        deleteRule: verified(OWNER_ONLY),
    },
    community_route_favorites: {
        listRule: OWNER_ONLY,
        viewRule: OWNER_ONLY,
        createRule: verified(`${OWNER_CREATE} && route.published = true`),
        updateRule: null,
        deleteRule: verified(OWNER_ONLY),
    },
    community_route_ratings: {
        listRule: `${AUTH} && route.published = true`,
        viewRule: `${AUTH} && route.published = true`,
        createRule: verified(`${OWNER_CREATE} && route.published = true`),
        updateRule: verified(`${OWNER_UPDATE} && route.published = true`),
        deleteRule: verified(OWNER_ONLY),
    },
    community_route_comments: {
        listRule: `${AUTH} && route.published = true`,
        viewRule: `${AUTH} && route.published = true`,
        createRule: verified(`${OWNER_CREATE} && route.published = true`),
        updateRule: null,
        deleteRule: verified(OWNER_ONLY),
    },
    community_route_import_state: {
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
    },
    mtb_group_challenges: {
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
    },
}

const REQUIRED_FIELDS = {
    routes: [["owner", "relation", "users"], ["clientId", "number"], ["track", "file"]],
    map_pois: [["owner", "relation", "users"]],
    mtb_groups: [["owner", "relation", "users"]],
    mtb_group_members: [["group", "relation", "mtb_groups"], ["user", "relation", "users"]],
    live_locations: [["owner", "relation", "users"], ["groupCode", "relation", "mtb_groups"]],
    mtb_group_ranking_entries: [["group", "relation", "mtb_groups"], ["owner", "relation", "users"], ["route", "relation", "routes"]],
    community_routes: [["owner", "relation", "users"], ["published", "bool"], ["trackJson", "text"]],
    community_segments: [["owner", "relation", "users"], ["route", "relation", "community_routes"], ["trackJson", "text"]],
    community_route_efforts: [["owner", "relation", "users"], ["route", "relation", "community_routes"], ["sourceRoute", "relation", "routes"], ["verified", "bool"]],
    community_segment_efforts: [["owner", "relation", "users"], ["segment", "relation", "community_segments"], ["sourceRoute", "relation", "routes"], ["verified", "bool"]],
    community_route_favorites: [["owner", "relation", "users"], ["route", "relation", "community_routes"]],
    community_route_ratings: [["owner", "relation", "users"], ["route", "relation", "community_routes"]],
    community_route_comments: [["owner", "relation", "users"], ["route", "relation", "community_routes"]],
}

migrate((app) => {
    const collectionIds = { users: app.findCollectionByNameOrId("users").id }
    for (const name of Object.keys(ACCESS_RULES)) {
        collectionIds[name] = app.findCollectionByNameOrId(name).id
    }

    for (const [name, fields] of Object.entries(REQUIRED_FIELDS)) {
        const collection = app.findCollectionByNameOrId(name)
        for (const [fieldName, type, relatedCollection] of fields) {
            requireField(collection, fieldName, type, relatedCollection && collectionIds[relatedCollection])
        }
    }

    const routeCollection = app.findCollectionByNameOrId("routes")
    const track = requireField(routeCollection, "track", "file")
    const trackNeedsProtection = !track.protected
    if (trackNeedsProtection) track.protected = true

    const privateRoutes = app.findCollectionByNameOrId("routes")
    for (const effortName of ["community_route_efforts", "community_segment_efforts"]) {
        const collection = app.findCollectionByNameOrId(effortName)
        requireField(collection, "verified", "bool")
        requireField(collection, "sourceRoute", "relation", privateRoutes.id)
    }

    for (const [name, rules] of Object.entries(ACCESS_RULES)) {
        const collection = name === "routes" ? routeCollection : app.findCollectionByNameOrId(name)
        let changed = name === "routes" && trackNeedsProtection
        for (const [rule, value] of Object.entries(rules)) {
            if (collection[rule] !== value) {
                collection[rule] = value
                changed = true
            }
        }
        if (changed) app.save(collection)
    }
})
