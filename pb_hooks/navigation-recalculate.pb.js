routerAdd("POST", "/api/mtb/navigation/recalculate", (e) => {
    const fail = (status, message) => {
        const error = new Error(message)
        error.status = status
        error.clientMessage = message
        throw error
    }

    try {
        const configuredUrl = String($os.getenv("VALHALLA_URL") || "").trim().replace(/\/+$/, "")
        if (!configuredUrl) {
            return e.json(503, { message: "El servicio de recálculo no está configurado." })
        }
        if (configuredUrl.length > 256 || !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(configuredUrl)) {
            console.error("VALHALLA_URL no es una URL base válida.")
            return e.json(503, { message: "El servicio de recálculo no está disponible." })
        }

        const body = new DynamicModel({ origin: [], destination: [] })
        e.bindBody(body)
        const validatePoint = point => Array.isArray(point) && point.length === 2
            && typeof point[0] === "number" && isFinite(point[0]) && point[0] >= -90 && point[0] <= 90
            && typeof point[1] === "number" && isFinite(point[1]) && point[1] >= -180 && point[1] <= 180
        if (!validatePoint(body.origin) || !validatePoint(body.destination)) {
            fail(400, "Las coordenadas de recálculo no son válidas.")
        }

        const { isNavigationRequestAllowed } = require(`${__hooks}/navigation-rate-limit.js`)
        if (!isNavigationRequestAllowed(e.realIP(), Date.now(), 1, "navigation")) {
            return e.json(429, { message: "Demasiadas solicitudes de navegación. Inténtalo de nuevo más tarde." })
        }

        const response = $http.send({
            method: "POST",
            url: configuredUrl + "/route",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                locations: [
                    { lat: body.origin[0], lon: body.origin[1], type: "break" },
                    { lat: body.destination[0], lon: body.destination[1], type: "break" }
                ],
                costing: "bicycle",
                directions_options: { units: "kilometers", language: "es-ES" }
            }),
            timeout: 4
        })
        const trip = response && response.json && response.json.trip
        const legs = trip && trip.legs
        if (!response || response.statusCode < 200 || response.statusCode >= 300
            || !Array.isArray(legs) || legs.length !== 1) {
            console.error("Valhalla no pudo recalcular el tramo solicitado.")
            fail(502, "No se pudo recalcular la ruta hasta el punto de reincorporación.")
        }

        const leg = legs[0]
        const shape = typeof leg.shape === "string" ? leg.shape : ""
        const lengthKm = Number(leg.summary && leg.summary.length)
        if (!shape || shape.length > 1000000 || !isFinite(lengthKm) || lengthKm <= 0 || lengthKm > 10000
            || !Array.isArray(leg.maneuvers) || leg.maneuvers.length > 1000) {
            fail(502, "Valhalla devolvió un trazado de recálculo no válido.")
        }

        const maneuvers = []
        leg.maneuvers.forEach((maneuver) => {
            if (!maneuver) return
            const length = Number(maneuver.length)
            const instruction = typeof maneuver.instruction === "string"
                ? maneuver.instruction.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180)
                : ""
            if (isFinite(length) && length >= 0 && instruction) {
                maneuvers.push({ lengthMeters: length * 1000, instruction })
            }
        })

        return e.json(200, {
            source: "valhalla",
            shape,
            distanceMeters: lengthKm * 1000,
            maneuvers: maneuvers
        })
    } catch (error) {
        const status = error && error.status ? error.status : 502
        if (!error || !error.clientMessage) {
            console.error("No se pudo recalcular la ruta:", error)
        }
        return e.json(status, {
            message: error && error.clientMessage
                ? error.clientMessage
                : "El servicio de recálculo no está disponible."
        })
    }
}, $apis.bodyLimit(4096))
