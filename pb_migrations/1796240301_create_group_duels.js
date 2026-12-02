migrate((app) => {
    const existing = new Set(app.findAllCollections().map(collection => collection.name))
    const users = app.findCollectionByNameOrId("users")
    const groups = app.findCollectionByNameOrId("mtb_groups")
    const segments = app.findCollectionByNameOrId("community_segments")
    const routes = app.findCollectionByNameOrId("routes")

    if (!existing.has("mtb_group_duels")) {
        app.save(new Collection({
            type: "base",
            name: "mtb_group_duels",
            listRule: null,
            viewRule: null,
            createRule: null,
            updateRule: null,
            deleteRule: null,
            fields: [
                { name: "group", type: "relation", required: true, maxSelect: 1, collectionId: groups.id, cascadeDelete: true },
                { name: "segment", type: "relation", required: true, maxSelect: 1, collectionId: segments.id, cascadeDelete: true },
                { name: "challenger", type: "relation", required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: true },
                { name: "opponent", type: "relation", required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: true },
                { name: "status", type: "select", required: true, maxSelect: 1, values: ["pending", "active", "declined", "completed"] },
                { name: "startsAt", type: "date" },
                { name: "endsAt", type: "date" },
                { name: "created", type: "autodate", onCreate: true, onUpdate: false },
                { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
            ],
            indexes: [
                "CREATE INDEX idx_mtb_group_duels_group_status ON mtb_group_duels (`group`, status)",
                "CREATE INDEX idx_mtb_group_duels_segment ON mtb_group_duels (segment)",
            ],
        }))
    }

    if (!existing.has("mtb_group_duel_attempts")) {
        app.save(new Collection({
            type: "base",
            name: "mtb_group_duel_attempts",
            listRule: null,
            viewRule: null,
            createRule: null,
            updateRule: null,
            deleteRule: null,
            fields: [
                { name: "duel", type: "relation", required: true, maxSelect: 1, collectionId: app.findCollectionByNameOrId("mtb_group_duels").id, cascadeDelete: true },
                { name: "owner", type: "relation", required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: true },
                { name: "sourceRoute", type: "relation", required: true, maxSelect: 1, collectionId: routes.id, cascadeDelete: true },
                { name: "activityAt", type: "date", required: true },
                { name: "elapsedSeconds", type: "number", required: true, min: 1, max: 86400, onlyInt: true },
                { name: "created", type: "autodate", onCreate: true, onUpdate: false },
            ],
            indexes: [
                "CREATE UNIQUE INDEX idx_mtb_group_duel_attempts_source ON mtb_group_duel_attempts (duel, owner, sourceRoute)",
                "CREATE INDEX idx_mtb_group_duel_attempts_duel_time ON mtb_group_duel_attempts (duel, elapsedSeconds)",
            ],
        }))
    }
}, () => {})
