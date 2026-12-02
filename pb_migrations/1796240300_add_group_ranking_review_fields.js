function fieldType(field) {
    return typeof field.type === "function" ? field.type() : field.type
}

function ensureField(collection, name, type, options) {
    let field = collection.fields.getByName(name)
    if (!field) {
        const Field = type === "select" ? SelectField
            : type === "relation" ? RelationField
                : type === "date" ? DateField
                    : TextField
        collection.fields.add(new Field({ name, ...options }))
        return true
    }

    if (fieldType(field) !== type) {
        throw new Error(`${collection.name}.${name} must be a ${type} field`)
    }
    let changed = false
    for (const [key, value] of Object.entries(options)) {
        const sameValue = Array.isArray(value)
            ? JSON.stringify(field[key]) === JSON.stringify(value)
            : field[key] === value
        if (!sameValue) {
            field[key] = value
            changed = true
        }
    }
    return changed
}

migrate((app) => {
    const users = app.findCollectionByNameOrId("users")
    let usersChanged = false
    usersChanged = ensureField(users, "bikeCategory", "select", {
        maxSelect: 1,
        values: ["mtb", "e_mtb"],
    }) || usersChanged
    usersChanged = ensureField(users, "skillLevel", "select", {
        maxSelect: 1,
        values: ["beginner", "intermediate", "advanced"],
    }) || usersChanged
    if (usersChanged) app.save(users)

    const ranking = app.findCollectionByNameOrId("mtb_group_ranking_entries")
    const reviewedBy = app.findCollectionByNameOrId("users")
    let rankingChanged = false
    rankingChanged = ensureField(ranking, "reviewStatus", "select", {
        maxSelect: 1,
        values: ["pending", "approved", "rejected"],
    }) || rankingChanged
    rankingChanged = ensureField(ranking, "reviewReason", "text", { max: 500 }) || rankingChanged
    rankingChanged = ensureField(ranking, "reviewedAt", "date", {}) || rankingChanged
    rankingChanged = ensureField(ranking, "reviewedBy", "relation", {
        cascadeDelete: false,
        collectionId: reviewedBy.id,
        maxSelect: 1,
    }) || rankingChanged
    if (rankingChanged) app.save(ranking)

    app.db().newQuery(
        `UPDATE mtb_group_ranking_entries SET reviewStatus = 'approved' WHERE reviewStatus IS NULL OR reviewStatus = ''`
    ).execute()
}, () => {})
