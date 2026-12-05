routerAdd("GET", "/api/mtb/garage", (e) => {
    try {
        const records = $app.findRecordsByFilter("mtb_garages", "owner = {:owner}", "", 1, 0, { owner: e.auth.id }) || []
        if (!records.length) return e.json(200, { revision: 0, snapshot: null })
        return e.json(200, { revision: records[0].getInt("revision"), snapshot: records[0].getString("snapshot") })
    } catch (error) {
        console.error("No se pudo consultar el garaje:", error)
        return e.json(500, { message: "No se pudo consultar el garaje." })
    }
}, $apis.requireAuth("users"))

routerAdd("POST", "/api/mtb/garage", (e) => {
    try {
        const GARAGE_MAX_SNAPSHOT_CHARS = 10000000
        const body = new DynamicModel({ revision: -1, snapshot: "" })
        e.bindBody(body)
        const revision = Number(body.revision)
        if (!Number.isSafeInteger(revision) || revision < 0 || typeof body.snapshot !== "string"
            || !body.snapshot || body.snapshot.length > GARAGE_MAX_SNAPSHOT_CHARS) {
            return e.json(400, { message: "Los datos del garaje no son válidos." })
        }
        let snapshot
        try { snapshot = JSON.parse(body.snapshot) } catch (_) { snapshot = null }
        const keysMatch = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
            && Object.keys(value).sort().join(",") === keys.slice().sort().join(",")
        const types = ["revision", "chain", "brakes", "tyres", "suspension", "drivetrain", "tubeless", "cleaning", "other"]
        const validEntry = (entry) => {
            if (!keysMatch(entry, ["id", "type", "date", "at", "cost", "notes"])
                || typeof entry.id !== "string" || !entry.id || entry.id.length > 40
                || !types.includes(entry.type) || typeof entry.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)
                || typeof entry.at !== "number" || !Number.isFinite(entry.at)
                || typeof entry.cost !== "number" || !Number.isFinite(entry.cost) || entry.cost < 0 || Math.round(entry.cost * 100) / 100 !== entry.cost
                || typeof entry.notes !== "string" || entry.notes !== entry.notes.trim() || entry.notes.length > 200) return false
            const date = new Date(entry.date + "T12:00:00Z")
            return Number(entry.date.slice(0, 4)) >= 100 && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === entry.date
        }
        if (!snapshot || typeof snapshot !== "object" || snapshot.version !== 1 || !Array.isArray(snapshot.bikes)
            || !keysMatch(snapshot, ["version", "activeBikeId", "bikes"])
            || !snapshot.bikes.length || snapshot.bikes.length > 100
            || snapshot.bikes.some(bike => !bike || typeof bike.id !== "string" || !bike.id
                || bike.id !== bike.id.trim() || bike.id.length > 80
                || !keysMatch(bike, ["id", "bikeName", "intervalKm", "entries"])
                || typeof bike.bikeName !== "string" || bike.bikeName !== bike.bikeName.trim() || bike.bikeName.length > 60
                || !Number.isInteger(bike.intervalKm) || bike.intervalKm < 50 || bike.intervalKm > 20000
                || !Array.isArray(bike.entries) || bike.entries.length > 500
                || bike.entries.some((entry, index) => !validEntry(entry) || (index > 0 && bike.entries[index - 1].at < entry.at))
                || new Set(bike.entries.map(entry => entry.id)).size !== bike.entries.length)
            || new Set(snapshot.bikes.map(bike => bike.id)).size !== snapshot.bikes.length
            || !snapshot.bikes.some(bike => bike.id === snapshot.activeBikeId)) {
            return e.json(400, { message: "Los datos del garaje no son válidos." })
        }
        let result
        $app.runInTransaction((txApp) => {
            const records = txApp.findRecordsByFilter("mtb_garages", "owner = {:owner}", "", 1, 0, { owner: e.auth.id }) || []
            const record = records[0] || new Record(txApp.findCollectionByNameOrId("mtb_garages"))
            const current = records.length ? record.getInt("revision") : 0
            if (current !== revision) {
                result = { conflict: true }
                return
            }
            record.set("owner", e.auth.id)
            record.set("snapshot", body.snapshot)
            record.set("revision", current + 1)
            txApp.save(record)
            result = { revision: current + 1 }
        })
        if (result.conflict) return e.json(409, { message: "El garaje cambió en otro dispositivo." })
        return e.json(200, result)
    } catch (error) {
        console.error("No se pudo guardar el garaje:", error)
        return e.json(500, { message: "No se pudo guardar el garaje." })
    }
}, $apis.requireAuth("users"))