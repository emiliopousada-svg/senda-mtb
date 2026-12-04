const MAX_NAVIGATION_MAP_MATCH_DISTANCE_METERS = 150

function decodeNavigationPolyline6(encoded) {
    if (typeof encoded !== "string" || !encoded.length || encoded.length > 1000000) {
        throw new Error("Valhalla devolvió una geometría no válida.")
    }
    const points = []
    let index = 0
    let latitude = 0
    let longitude = 0
    const readDelta = () => {
        let result = 0
        let shift = 0
        let byte
        do {
            if (index >= encoded.length || shift > 30) throw new Error("La geometría de Valhalla está truncada.")
            byte = encoded.charCodeAt(index++) - 63
            if (byte < 0 || byte > 63) throw new Error("La geometría de Valhalla contiene caracteres no válidos.")
            result |= (byte & 0x1f) << shift
            shift += 5
        } while (byte >= 0x20)
        return result & 1 ? ~(result >> 1) : result >> 1
    }

    while (index < encoded.length) {
        latitude += readDelta()
        longitude += readDelta()
        const point = [latitude / 1e6, longitude / 1e6]
        if (Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180) {
            throw new Error("La geometría de Valhalla contiene coordenadas no válidas.")
        }
        points.push(point)
        if (points.length > 20000) throw new Error("La geometría de Valhalla supera el límite de puntos.")
    }
    if (points.length < 2) throw new Error("La geometría de Valhalla no tiene suficientes puntos.")
    return points
}

function navigationDistanceMeters(first, second) {
    const radians = Math.PI / 180
    const latitude1 = first[0] * radians
    const latitude2 = second[0] * radians
    const deltaLatitude = (second[0] - first[0]) * radians
    const deltaLongitude = (second[1] - first[1]) * radians
    const haversine = Math.sin(deltaLatitude / 2) ** 2
        + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(deltaLongitude / 2) ** 2
    return 6371000 * 2 * Math.atan2(
        Math.sqrt(Math.min(1, haversine)),
        Math.sqrt(Math.max(0, 1 - haversine))
    )
}

function navigationTrackDistances(points) {
    const distances = [0]
    for (let index = 1; index < points.length; index++) {
        distances.push(distances[index - 1] + navigationDistanceMeters(points[index - 1], points[index]))
    }
    return distances
}

function projectNavigationPoint(point, trackPoints, trackDistances, minimumDistance) {
    const totalDistance = trackDistances[trackDistances.length - 1]
    if (!isFinite(totalDistance) || totalDistance <= 0) return null
    let bestDistanceSquared = Infinity
    let bestAlongTrack = minimumDistance
    const radians = Math.PI / 180

    for (let index = 0; index < trackPoints.length - 1; index++) {
        const first = trackPoints[index]
        const second = trackPoints[index + 1]
        const segmentDistance = trackDistances[index + 1] - trackDistances[index]
        if (segmentDistance <= 0 || trackDistances[index + 1] < minimumDistance) continue
        const longitudeScale = 111320 * Math.cos((point[0] + first[0] + second[0]) / 3 * radians)
        const segmentX = (second[1] - first[1]) * longitudeScale
        const segmentY = (second[0] - first[0]) * 111320
        const pointX = (point[1] - first[1]) * longitudeScale
        const pointY = (point[0] - first[0]) * 111320
        const segmentLengthSquared = segmentX * segmentX + segmentY * segmentY
        if (segmentLengthSquared <= 0) continue

        const minimumFraction = Math.max(0, (minimumDistance - trackDistances[index]) / segmentDistance)
        const fraction = Math.max(minimumFraction, Math.max(0, Math.min(1,
            (pointX * segmentX + pointY * segmentY) / segmentLengthSquared
        )))
        const deltaX = pointX - segmentX * fraction
        const deltaY = pointY - segmentY * fraction
        const distanceSquared = deltaX * deltaX + deltaY * deltaY
        if (distanceSquared < bestDistanceSquared) {
            bestDistanceSquared = distanceSquared
            bestAlongTrack = trackDistances[index] + segmentDistance * fraction
        }
    }

    if (Math.sqrt(bestDistanceSquared) > MAX_NAVIGATION_MAP_MATCH_DISTANCE_METERS) return null
    return { alongTrackMeters: bestAlongTrack, fraction: bestAlongTrack / totalDistance }
}

routerAdd("POST", "/api/mtb/navigation/maneuvers", (e) => {
    const fail = (status, message) => {
        const error = new Error(message)
        error.status = status
        error.clientMessage = message
        throw error
    }

    try {
        const configuredUrl = String($os.getenv("VALHALLA_URL") || "").trim().replace(/\/+$/, "")
        if (!configuredUrl) {
            return e.json(503, { message: "El servicio de indicaciones reales no está configurado." })
        }
        if (configuredUrl.length > 256 || !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(configuredUrl)) {
            console.error("VALHALLA_URL no es una URL base válida.")
            return e.json(503, { message: "El servicio de indicaciones reales no está disponible." })
        }

        const body = new DynamicModel({ segments: [] })
        e.bindBody(body)
        const segments = body.segments
        if (!Array.isArray(segments) || segments.length < 1 || segments.length > 4) {
            fail(400, "El trazado no tiene un formato válido.")
        }
        let totalPoints = 0
        const maneuvers = []
        const validatedSegments = segments.map(segment => {
            if (!segment || !Array.isArray(segment.points)
                || segment.points.length < 2 || segment.points.length > 2000
                || typeof segment.startDistanceMeters !== "number"
                || !isFinite(segment.startDistanceMeters) || segment.startDistanceMeters < 0
                || typeof segment.lengthMeters !== "number"
                || !isFinite(segment.lengthMeters) || segment.lengthMeters <= 0 || segment.lengthMeters > 10000000
                || typeof segment.segmentId !== "number" || !isFinite(segment.segmentId)
                || Math.floor(segment.segmentId) !== segment.segmentId || segment.segmentId < 0) {
                fail(400, "El trazado contiene un tramo no válido.")
            }
            totalPoints += segment.points.length
            if (totalPoints > 8000) fail(400, "El trazado supera el límite de puntos.")

            const shape = segment.points.map((point, index) => {
                if (!Array.isArray(point) || point.length < 2
                    || typeof point[0] !== "number" || !isFinite(point[0]) || point[0] < -90 || point[0] > 90
                    || typeof point[1] !== "number" || !isFinite(point[1]) || point[1] < -180 || point[1] > 180) {
                    fail(400, "El trazado contiene coordenadas no válidas.")
                }
                return {
                    lat: point[0],
                    lon: point[1],
                    type: index === 0 || index === segment.points.length - 1 ? "break" : "through"
                }
            })
            return { segment, shape }
        })

        const { isNavigationRequestAllowed } = require(`${__hooks}/navigation-rate-limit.js`)
        if (!isNavigationRequestAllowed(e.realIP(), Date.now(), validatedSegments.length)) {
            return e.json(429, { message: "Demasiadas solicitudes de navegación. Inténtalo de nuevo más tarde." })
        }

        validatedSegments.forEach(({ segment, shape }) => {
            const response = $http.send({
                method: "POST",
                url: configuredUrl + "/trace_route",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    shape,
                    costing: "bicycle",
                    shape_match: "map_snap",
                    directions_options: { units: "kilometers", language: "es-ES" }
                }),
                timeout: 2
            })
            if (!response || response.statusCode < 200 || response.statusCode >= 300
                || !response.json || !response.json.trip || !Array.isArray(response.json.trip.legs)
                || response.json.trip.legs.length !== 1) {
                console.error("Valhalla no pudo asociar un tramo del recorrido.")
                fail(502, "No se pudieron asociar los giros del recorrido a las vías.")
            }
            const leg = response.json.trip.legs[0]
            if (!leg || !Array.isArray(leg.maneuvers)) {
                fail(502, "El servicio de routing devolvió instrucciones no válidas.")
            }
            const matchedLengthKm = Number(leg.summary && leg.summary.length)
            const lengthRatio = matchedLengthKm * 1000 / segment.lengthMeters
            if (!isFinite(matchedLengthKm) || matchedLengthKm <= 0
                || lengthRatio < 0.5 || lengthRatio > 2) {
                fail(502, "No se pudo asociar con suficiente precisión un tramo a las vías.")
            }
            const matchedPoints = decodeNavigationPolyline6(leg.shape)
            const trackDistances = navigationTrackDistances(segment.points)
            let lastTrackDistance = 0
            leg.maneuvers.forEach((maneuver) => {
                if (!maneuver) return
                const type = Number(maneuver.type)
                const instruction = typeof maneuver.instruction === "string"
                    ? maneuver.instruction.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180)
                    : ""
                if (instruction && type !== 1 && type !== 4 && type !== 5 && type !== 6) {
                    const shapeIndex = Number(maneuver.begin_shape_index)
                    if (!Number.isInteger(shapeIndex) || shapeIndex < 0 || shapeIndex >= matchedPoints.length) {
                        fail(502, "Valhalla devolvió una maniobra sin posición en el trazado.")
                    }
                    const projection = projectNavigationPoint(
                        matchedPoints[shapeIndex],
                        segment.points,
                        trackDistances,
                        lastTrackDistance
                    )
                    if (!projection) {
                        fail(502, "No se pudo asociar un giro con suficiente precisión al trazado original.")
                    }
                    lastTrackDistance = projection.alongTrackMeters
                    maneuvers.push({
                        segmentId: segment.segmentId,
                        distanceMeters: segment.startDistanceMeters + projection.fraction * segment.lengthMeters,
                        instruction: instruction
                    })
                }
            })
        })
        if (maneuvers.length > 3000) {
            fail(502, "El servicio de routing devolvió demasiadas instrucciones.")
        }
        return e.json(200, { source: "valhalla", maneuvers: maneuvers })
    } catch (error) {
        const status = error && error.status ? error.status : 502
        if (!error || !error.clientMessage) {
            console.error("No se pudieron calcular las indicaciones giro a giro:", error)
        }
        return e.json(status, {
            message: error && error.clientMessage
                ? error.clientMessage
                : "El servicio de indicaciones reales no está disponible."
        })
    }
})
