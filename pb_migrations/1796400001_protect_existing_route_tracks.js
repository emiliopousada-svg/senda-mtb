migrate((app) => {
    const collection = app.findCollectionByNameOrId("routes")
    const track = collection.fields.getByName("track")
    const type = track && (typeof track.type === "function" ? track.type() : track.type)
    if (!track || type !== "file") throw new Error("Cannot protect routes.track: expected file field")
    if (track.protected) return
    track.protected = true
    app.save(collection)
})