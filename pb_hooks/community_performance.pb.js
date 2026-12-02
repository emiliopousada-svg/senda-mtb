function rejectClientEffortWrites(e) {
    if (e.hasSuperuserAuth()) return e.next()
    throw new BadRequestError("Las marcas deben registrarse desde una ruta sincronizada.")
}

onRecordCreateRequest(rejectClientEffortWrites, "community_route_efforts", "community_segment_efforts")
onRecordUpdateRequest(rejectClientEffortWrites, "community_route_efforts", "community_segment_efforts")

routerAdd("POST", "/api/mtb/community/efforts", (e) => {
    const {
        requireSafeValue,
        requireVerifiedCommunityUser,
        safeMembership,
        firstTrackTimestampMs,
        recordGroupDuelAttempt,
    } = require(`${__hooks}/groups_utils.js`)
    const {
        clientError,
        matchActivity,
        readSynchronizedRouteTrack,
    } = require(`${__hooks}/community_performance_utils.js`)
    let response

    try {
        const body = new DynamicModel({ kind: "", targetId: "", clientId: 0 })
        e.bindBody(body)
        const kind = String(body.kind || "")
        if (kind !== "route" && kind !== "segment") {
            throw clientError("El tipo de marca no es válido.")
        }
        const targetId = requireSafeValue(body.targetId, "targetId")
        const clientId = Number(body.clientId)
        if (!Number.isSafeInteger(clientId) || clientId < 1) {
            throw clientError("La ruta sincronizada no es válida.")
        }

        $app.runInTransaction((txApp) => {
            const user = txApp.findRecordById("users", e.auth.id)
            requireVerifiedCommunityUser(user)
            const nickname = user.getString("nickname").trim().slice(0, 32)
            if (!nickname) throw clientError("Configura un apodo antes de publicar una marca.")

            const targetCollection = kind === "route" ? "community_routes" : "community_segments"
            const target = txApp.findRecordById(targetCollection, targetId)
            const communityRoute = kind === "route"
                ? target
                : txApp.findRecordById("community_routes", target.getString("route"))
            if (!communityRoute.getBool("published")) {
                throw clientError("La ruta comunitaria no está publicada.")
            }

            const privateRoutes = txApp.findRecordsByFilter(
                "routes",
                "owner = {:owner} && clientId = {:clientId}",
                "",
                1,
                0,
                { owner: user.id, clientId }
            )
            const privateRoute = privateRoutes[0]
            if (!privateRoute || privateRoute.getString("kind") !== "recorded") {
                throw clientError("No se encontró una ruta grabada y sincronizada de tu cuenta.", 404)
            }

            const privateTrack = readSynchronizedRouteTrack(txApp, privateRoute)
            const activityPoints = Array.isArray(privateTrack)
                ? privateTrack
                : privateTrack && privateTrack.points
            if (!Array.isArray(activityPoints) || activityPoints.length < 2) {
                throw clientError("La ruta sincronizada no contiene suficientes puntos.")
            }

            let communityLines
            try {
                communityLines = JSON.parse(kind === "route"
                    ? communityRoute.getString("trackJson")
                    : target.getString("trackJson"))
            } catch (_) {
                throw clientError("El trazado comunitario no tiene un formato válido.")
            }
            if (!Array.isArray(communityLines)) {
                throw clientError("El trazado comunitario no tiene un formato válido.")
            }
            const match = matchActivity({ points: activityPoints }, communityLines)
            if (!match) {
                throw clientError("No se encontró una coincidencia suficiente con el trazado comunitario.")
            }
            const groupId = user.getString("groupCode")
            const activityAtMs = firstTrackTimestampMs(privateTrack)
            if (kind === "segment" && groupId && Number.isFinite(activityAtMs)
                && safeMembership(groupId, user.id, txApp).length) {
                try {
                    recordGroupDuelAttempt(txApp, {
                        groupId,
                        ownerId: user.id,
                        segmentId: target.id,
                        sourceRouteId: privateRoute.id,
                        activityAtMs,
                        elapsedSeconds: match.elapsedSeconds,
                    })
                } catch (error) {
                    console.error("[community/efforts] Could not record group duel attempt:", error)
                }
            }

            const effortCollection = kind === "route"
                ? "community_route_efforts"
                : "community_segment_efforts"
            const targetField = kind === "route" ? "route" : "segment"
            const existing = txApp.findRecordsByFilter(
                effortCollection,
                `owner = {:owner} && ${targetField} = {:target}`,
                "",
                1,
                0,
                { owner: user.id, target: target.id }
            )[0]
            const previousSeconds = existing ? Number(existing.get("elapsedSeconds")) : Infinity
            let record = existing
            const shouldReplaceTime = !existing
                || !Number.isFinite(previousSeconds)
                || previousSeconds < 1
                || match.elapsedSeconds < previousSeconds
            const shouldRemoveVerification = existing && existing.getBool("verified")

            if (shouldReplaceTime || shouldRemoveVerification) {
                if (!record) record = new Record(txApp.findCollectionByNameOrId(effortCollection))
                record.set("owner", user.id)
                record.set(targetField, target.id)
                record.set("sourceRoute", privateRoute.id)
                record.set("alias", nickname)
                if (shouldReplaceTime) record.set("elapsedSeconds", match.elapsedSeconds)
                // Uploaded tracks are owner-controlled, so a match is not proof of an authentic effort.
                record.set("verified", false)
                txApp.save(record)
            }

            response = {
                id: record.id,
                alias: record.getString("alias"),
                elapsedSeconds: Number(record.get("elapsedSeconds")),
                verified: record.getBool("verified"),
            }
        })
        return e.json(200, response)
    } catch (error) {
        const status = Number(error && error.status) || 500
        if (status >= 500) console.error("No se pudo calcular la marca comunitaria:", error)
        return e.json(status, {
            message: error && error.clientMessage
                ? error.clientMessage
                : "No se pudo calcular la marca comunitaria.",
        })
    }
}, $apis.requireAuth("users"))
