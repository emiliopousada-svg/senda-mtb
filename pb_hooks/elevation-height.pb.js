routerAdd("POST", "/api/mtb/elevation/height", (e) => {
    const MAX_ELEVATION_POINTS = 1500
    const MIN_ALTITUDE_M = -500
    const MAX_ALTITUDE_M = 9000

    const fail = (status, message) => {
        const error = new Error(message)
        error.status = status
        error.clientMessage = message
        throw error
    }

    try {
        const configuredUrl = String($os.getenv("VALHALLA_URL") || "").trim().replace(/\/+$/, "")
        if (!configuredUrl || configuredUrl.length > 256
            || !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(configuredUrl)) {
            return e.json(503, { message: "El servicio de elevación no está disponible." })
        }

        const body = new DynamicModel({ shape: [] })
        e.bindBody(body)
        if (!Array.isArray(body.shape) || body.shape.length < 2
            || body.shape.length > MAX_ELEVATION_POINTS) {
            fail(400, "El tramo contiene un número de puntos no válido.")
        }

        const shape = body.shape.map(point => {
            if (!point || typeof point.lat !== "number" || !isFinite(point.lat)
                || point.lat < -90 || point.lat > 90
                || typeof point.lon !== "number" || !isFinite(point.lon)
                || point.lon < -180 || point.lon > 180) {
                fail(400, "El trazado contiene coordenadas no válidas.")
            }
            return { lat: point.lat, lon: point.lon }
        })

        const { isNavigationRequestAllowed } = require(`${__hooks}/navigation-rate-limit.js`)
        const workUnits = Math.max(1, Math.ceil(shape.length / 200))
        if (!isNavigationRequestAllowed($app, e.realIP(), workUnits, $security.randomString(32))) {
            return e.json(429, { message: "Demasiadas solicitudes de elevación. Inténtalo más tarde." })
        }

        const response = $http.send({
            method: "POST",
            url: configuredUrl + "/height",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ shape }),
            timeout: 8
        })
        const heights = response && response.json && response.json.height
        if (!response || response.statusCode < 200 || response.statusCode >= 300
            || !Array.isArray(heights) || heights.length !== shape.length
            || heights.some(value => typeof value !== "number" || !isFinite(value)
                || value < MIN_ALTITUDE_M || value > MAX_ALTITUDE_M)) {
            fail(502, "El modelo del terreno no cubre todos los puntos del tramo.")
        }

        return e.json(200, { source: "valhalla", height: heights })
    } catch (error) {
        const status = error && error.status ? error.status : 502
        if (!error || !error.clientMessage) {
            console.error("No se pudieron consultar las alturas del trazado:", error)
        }
        return e.json(status, {
            message: error && error.clientMessage
                ? error.clientMessage
                : "El servicio de elevación no está disponible."
        })
    }
})
