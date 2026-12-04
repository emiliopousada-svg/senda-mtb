migrate((app) => {
    const collection = app.findCollectionByNameOrId("community_routes")
    if (collection.deleteRule === null) return
    collection.deleteRule = null
    app.save(collection)
}, () => {})
