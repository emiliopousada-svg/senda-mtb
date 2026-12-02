routerAdd("GET", "/api/mtb/groups/duels", (e) => {
    const GROUP_DUEL_SUBMISSION_GRACE_MS = 7 * 24 * 60 * 60 * 1000
    const MAX_GROUP_DUELS = 100
    const utils = require(`${__hooks}/groups_utils.js`)
    try {
        const ctx = utils.loadActiveGroupContext(e.auth.id)
        const now = Date.now()
    const openDuels = utils.findAllRecordsByFilter(
            "mtb_group_duels",
        'group = {:group} && (status = "pending" || status = "active")',
            "-created",
        $app,
        { group: ctx.groupId }
    )
    const finishedDuels = $app.findRecordsByFilter(
        "mtb_group_duels",
        'group = {:group} && (status = "completed" || status = "declined")',
        "-created",
            MAX_GROUP_DUELS,
            0,
            { group: ctx.groupId }
        )
    const duelRecords = openDuels.concat(finishedDuels)
        const segmentIds = Array.from(new Set(duelRecords.map(duel => duel.getString("segment"))))
        const segmentById = new Map(
            utils.findRecordsByIds($app, "community_segments", segmentIds)
                .map(segment => [segment.id, segment])
        )
        const memberNames = new Map(ctx.members.map(member => [member.userId, member.nickname]))
        const duels = duelRecords.map(duel => {
            let status = duel.getString("status")
            const startsAt = duel.getString("startsAt")
            const endsAt = duel.getString("endsAt")
            const endsAtMs = Date.parse(endsAt)
            if (status === "active" && Number.isFinite(endsAtMs)
                && now > endsAtMs + GROUP_DUEL_SUBMISSION_GRACE_MS) {
                status = "completed"
                duel.set("status", status)
                $app.save(duel)
            }

            const challenger = duel.getString("challenger")
            const opponent = duel.getString("opponent")
            const bestAttemptTime = owner => {
                const attempts = $app.findRecordsByFilter(
                    "mtb_group_duel_attempts",
                    "duel = {:duel} && owner = {:owner}",
                    "elapsedSeconds",
                    1,
                    0,
                    { duel: duel.id, owner }
                )
                const seconds = attempts.length ? attempts[0].getFloat("elapsedSeconds") : 0
                return seconds > 0 ? seconds : null
            }
            const challengerTime = bestAttemptTime(challenger)
            const opponentTime = bestAttemptTime(opponent)
            let winnerId = null
            if (status === "completed" && challengerTime !== opponentTime) {
                if (challengerTime === null) winnerId = opponentTime === null ? null : opponent
                else if (opponentTime === null || challengerTime < opponentTime) winnerId = challenger
                else winnerId = opponent
            }
            const segment = segmentById.get(duel.getString("segment"))
            return {
                id: duel.id,
                segmentId: duel.getString("segment"),
                segmentTitle: segment ? segment.getString("title") : "Segmento eliminado",
                challengerId: challenger,
                challengerName: memberNames.get(challenger) || "Miembro",
                opponentId: opponent,
                opponentName: memberNames.get(opponent) || "Miembro",
                status,
                startsAt,
                endsAt,
                challengerTime,
                opponentTime,
                winnerId,
                winnerName: winnerId ? memberNames.get(winnerId) || "Miembro" : ""
            }
        })
        return e.json(200, {
            group: { id: ctx.groupId, name: ctx.group.getString("name") },
            members: ctx.members.filter(member => member.userId !== ctx.user.id),
            duels
        })
    } catch (err) {
        return e.json(err.status || 400, { message: err.clientMessage || "No se pudieron cargar los duelos." })
    }
}, $apis.requireAuth("users"))

routerAdd("POST", "/api/mtb/groups/duels", (e) => {
    const MAX_GROUP_DUELS = 100
    const utils = require(`${__hooks}/groups_utils.js`)
    try {
        const body = new DynamicModel({ segmentId: "", opponentId: "" })
        e.bindBody(body)
        const segmentId = utils.requireSafeValue(body.segmentId, "segmentId")
        const opponentId = utils.requireSafeValue(body.opponentId, "opponentId")
        const ctx = utils.loadActiveGroupContext(e.auth.id)
        utils.requireVerifiedCommunityUser(ctx.user)
        if (opponentId === ctx.user.id) return e.json(400, { message: "No puedes retarte a ti mismo." })
        if (!utils.safeMembership(ctx.groupId, opponentId).length) {
            return e.json(400, { message: "El rival debe pertenecer a tu grupo activo." })
        }
        const segment = $app.findRecordById("community_segments", segmentId)
        const route = $app.findRecordById("community_routes", segment.getString("route"))
        if (!route.getBool("published")) {
            return e.json(404, { message: "El segmento ya no está disponible." })
        }

        const openDuels = utils.findAllRecordsByFilter(
            "mtb_group_duels",
            'group = {:group} && (status = "pending" || status = "active")',
            "",
            $app,
            { group: ctx.groupId }
        )
        if (openDuels.length >= MAX_GROUP_DUELS) {
            return e.json(400, { message: "El grupo alcanzó el límite de duelos abiertos." })
        }
        const duplicate = openDuels.some(duel =>
            duel.getString("segment") === segmentId
            && [duel.getString("challenger"), duel.getString("opponent")].includes(ctx.user.id)
            && [duel.getString("challenger"), duel.getString("opponent")].includes(opponentId)
        )
        if (duplicate) {
            return e.json(409, { message: "Ya existe un duelo pendiente o activo entre estos miembros en este segmento." })
        }

        const duel = new Record($app.findCollectionByNameOrId("mtb_group_duels"))
        duel.set("group", ctx.groupId)
        duel.set("segment", segmentId)
        duel.set("challenger", ctx.user.id)
        duel.set("opponent", opponentId)
        duel.set("status", "pending")
        $app.save(duel)
        return e.json(200, { id: duel.id, status: "pending" })
    } catch (err) {
        return e.json(err.status || 400, { message: err.clientMessage || "No se pudo crear el duelo." })
    }
}, $apis.requireAuth("users"))

routerAdd("POST", "/api/mtb/groups/duels/respond", (e) => {
    const GROUP_DUEL_DURATION_MS = 7 * 24 * 60 * 60 * 1000
    const utils = require(`${__hooks}/groups_utils.js`)
    try {
        const body = new DynamicModel({ duelId: "", decision: "" })
        e.bindBody(body)
        const duelId = utils.requireSafeValue(body.duelId, "duelId")
        const decision = String(body.decision || "")
        if (decision !== "accept" && decision !== "decline") {
            return e.json(400, { message: "La respuesta al duelo no es válida." })
        }
        const ctx = utils.loadActiveGroupContext(e.auth.id)
        utils.requireVerifiedCommunityUser(ctx.user)
        const duel = $app.findRecordById("mtb_group_duels", duelId)
        if (duel.getString("group") !== ctx.groupId
            || duel.getString("opponent") !== ctx.user.id
            || duel.getString("status") !== "pending") {
            return e.json(404, { message: "El duelo pendiente no existe para tu cuenta." })
        }
        if (decision === "decline") {
            duel.set("status", "declined")
            $app.save(duel)
            return e.json(200, { id: duel.id, status: "declined" })
        }
        const startsAtMs = Date.now()
        duel.set("status", "active")
        duel.set("startsAt", new Date(startsAtMs).toISOString())
        duel.set("endsAt", new Date(startsAtMs + GROUP_DUEL_DURATION_MS).toISOString())
        $app.save(duel)
        return e.json(200, {
            id: duel.id,
            status: "active",
            startsAt: duel.getString("startsAt"),
            endsAt: duel.getString("endsAt")
        })
    } catch (err) {
        return e.json(err.status || 400, { message: err.clientMessage || "No se pudo guardar la respuesta al duelo." })
    }
}, $apis.requireAuth("users"))
