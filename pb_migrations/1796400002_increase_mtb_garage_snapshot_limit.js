migrate((app) => {
    const collection = app.findCollectionByNameOrId("mtb_garages")
    const snapshot = collection.fields.getByName("snapshot")
    const type = snapshot && (typeof snapshot.type === "function" ? snapshot.type() : snapshot.type)
    if (!snapshot || type !== "text") throw new Error("Cannot increase mtb_garages.snapshot: expected text field")
    if (!snapshot.max || snapshot.max >= 10000000) return
    snapshot.max = 10000000
    app.save(collection)
}, () => {})
