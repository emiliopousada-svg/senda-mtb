migrate((app) => {
    const collection = app.findCollectionByNameOrId("live_locations")
    const ownerRule = '@request.auth.id != "" && owner = @request.auth.id'
    let changed = false

    if (collection.listRule !== ownerRule) {
        collection.listRule = ownerRule
        changed = true
    }
    if (collection.viewRule !== ownerRule) {
        collection.viewRule = ownerRule
        changed = true
    }

    if (changed) app.save(collection)
}, () => {})
