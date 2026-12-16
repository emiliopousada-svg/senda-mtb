const AUTHENTICATED_PUBLISHED_SEGMENT = '@request.auth.id != "" && segment.route.published = true'

migrate((app) => {
    const collection = app.findCollectionByNameOrId("community_segment_efforts")
    let changed = false
    for (const rule of ["listRule", "viewRule"]) {
        if (collection[rule] !== AUTHENTICATED_PUBLISHED_SEGMENT) {
            collection[rule] = AUTHENTICATED_PUBLISHED_SEGMENT
            changed = true
        }
    }
    if (changed) app.save(collection)
}, (app) => {
    const collection = app.findCollectionByNameOrId("community_segment_efforts")
    const verifiedOnly = '@request.auth.id != "" && verified = true && segment.route.published = true'
    let changed = false
    for (const rule of ["listRule", "viewRule"]) {
        if (collection[rule] !== verifiedOnly) {
            collection[rule] = verifiedOnly
            changed = true
        }
    }
    if (changed) app.save(collection)
})
