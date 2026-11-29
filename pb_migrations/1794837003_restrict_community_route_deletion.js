const PREVIOUS_DELETE_RULE = '(@request.auth.verified = true) && (@request.auth.id != "" && owner = @request.auth.id)'

migrate((app) => {
    const collection = app.findCollectionByNameOrId("community_routes")
    if (collection.deleteRule === null) return
    collection.deleteRule = null
    app.save(collection)
}, (app) => {
    const collection = app.findCollectionByNameOrId("community_routes")
    if (collection.deleteRule === PREVIOUS_DELETE_RULE) return
    collection.deleteRule = PREVIOUS_DELETE_RULE
    app.save(collection)
})
