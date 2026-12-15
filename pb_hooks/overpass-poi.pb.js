routerAdd("POST", "/api/mtb/overpass/interpreter", (e) => {
    const fail = (status, message) => {
        const error = new Error(message)
        error.status = status
        error.clientMessage = message
        throw error
    }

    try {
        const { overpassPoiQueryIsValid } = require(`${__hooks}/overpass-poi-utils.js`)
        const configuredUrl = String($os.getenv("OVERPASS_URL") || "").trim().replace(/\/+$/, "")
        if (!configuredUrl) {
            return e.json(503, { message: "El servicio Overpass no está configurado." })
        }
        if (configuredUrl.length > 256 || !/^http:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(configuredUrl)) {
            console.error("OVERPASS_URL no es una URL interna válida.")
            return e.json(503, { message: "El servicio Overpass no está disponible." })
        }

        const body = new DynamicModel({ data: "" })
        try {
            e.bindBody(body)
        } catch (_error) {
            fail(400, "El cuerpo de la consulta Overpass no es válido.")
        }
        const query = String(body.data || "")
        if (!overpassPoiQueryIsValid(query)) {
            fail(400, "La consulta Overpass no tiene el formato permitido.")
        }

        const { isNavigationRequestAllowed } = require(`${__hooks}/navigation-rate-limit.js`)
        if (!isNavigationRequestAllowed($app, e.realIP(), 0, $security.randomString(32))) {
            return e.json(429, { message: "Demasiadas solicitudes de POI. Inténtalo de nuevo más tarde." })
        }

        const response = $http.send({
            method: "POST",
            url: configuredUrl + "/api/interpreter",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "data=" + encodeURIComponent(query),
            timeout: 120
        })
        if (!response || response.statusCode < 200 || response.statusCode >= 300
            || !response.json || !Array.isArray(response.json.elements)) {
            console.error("Overpass no devolvió una respuesta válida.")
            fail(502, "No se pudieron descargar los puntos de interés.")
        }
        return e.json(200, response.json)
    } catch (error) {
        const status = error && error.status ? error.status : 502
        if (!error || !error.clientMessage) console.error("No se pudo consultar Overpass:", error)
        return e.json(status, {
            message: error && error.clientMessage
                ? error.clientMessage
                : "El servicio Overpass no está disponible."
        })
    }
})
