migrate((app) => {
    if (app.findAllCollections().find(collection => collection.name === "mtb_garages")) return
    const users = app.findCollectionByNameOrId("users")
    const collection = new Collection({
        type: "base",
        name: "mtb_garages",
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
            { name: "owner", type: "relation", required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: true },
            { name: "snapshot", type: "text", required: true, max: 10000000 },
            { name: "revision", type: "number", required: true, onlyInt: true, min: 1 },
        ],
        indexes: ["CREATE UNIQUE INDEX idx_mtb_garages_owner ON mtb_garages (owner)"],
    })
    app.save(collection)
}, () => {})