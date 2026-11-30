function fieldType(field) {
    return typeof field.type === "function" ? field.type() : field.type
}

function ensureEffortField(collection, name, type, options) {
    let field = collection.fields.getByName(name)
    if (!field) {
        const Field = type === "relation" ? RelationField : BoolField
        field = new Field({ name, ...options })
        collection.fields.add(field)
        return true
    }

    if (fieldType(field) !== type) {
        throw new Error(`${collection.name}.${name} must be a ${type} field`)
    }
    let changed = false
    for (const [key, value] of Object.entries(options)) {
        if (field[key] !== value) {
            field[key] = value
            changed = true
        }
    }
    return changed
}

migrate((app) => {
    const privateRoutes = app.findCollectionByNameOrId("routes")
    const ownerOnly = '@request.auth.id != "" && owner = @request.auth.id'
    const verifiedOwnerOnly = `(@request.auth.verified = true) && (${ownerOnly})`
    const effortCollections = [
        {
            name: "community_route_efforts",
            listRule: '@request.auth.id != "" && verified = true && route.published = true',
            viewRule: '@request.auth.id != "" && verified = true && route.published = true',
        },
        {
            name: "community_segment_efforts",
            listRule: '@request.auth.id != "" && verified = true && segment.route.published = true',
            viewRule: '@request.auth.id != "" && verified = true && segment.route.published = true',
        },
    ]

    for (const effort of effortCollections) {
        const collection = app.findCollectionByNameOrId(effort.name)
        let changed = ensureEffortField(collection, "sourceRoute", "relation", {
            cascadeDelete: true,
            collectionId: privateRoutes.id,
            hidden: true,
            maxSelect: 1,
            required: false,
        })
        changed = ensureEffortField(collection, "verified", "bool", { hidden: true }) || changed

        for (const [rule, value] of Object.entries({
            listRule: effort.listRule,
            viewRule: effort.viewRule,
            createRule: null,
            updateRule: null,
            deleteRule: verifiedOwnerOnly,
        })) {
            if (collection[rule] !== value) {
                collection[rule] = value
                changed = true
            }
        }
        if (changed) app.save(collection)
    }
})
