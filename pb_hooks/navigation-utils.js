const MAX_NAVIGATION_MAP_MATCH_DISTANCE_METERS = 150
let sharedGeoDistance = null

function decodeNavigationPolyline6(encoded) {
    if (typeof encoded !== "string" || !encoded.length || encoded.length > 1000000) throw new Error("Valhalla devolvió una geometría no válida.")
    const points = []
    let index = 0, latitude = 0, longitude = 0
    const readDelta = () => {
        let result = 0, shift = 0, byte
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
        if (Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180) throw new Error("La geometría de Valhalla contiene coordenadas no válidas.")
        points.push(point)
        if (points.length > 20000) throw new Error("La geometría de Valhalla supera el límite de puntos.")
    }
    if (points.length < 2) throw new Error("La geometría de Valhalla no tiene suficientes puntos.")
    return points
}

function navigationDistanceMeters(first, second) {
    if (!sharedGeoDistance) sharedGeoDistance = require(`${__hooks}/geo_distance_utils.js`).distanceMeters
    return sharedGeoDistance(first, second)
}

function navigationTrackDistances(points) {
    const distances = [0]
    for (let index = 1; index < points.length; index++) distances.push(distances[index - 1] + navigationDistanceMeters(points[index - 1], points[index]))
    return distances
}

function projectNavigationPoint(point, trackPoints, trackDistances, minimumDistance) {
    const totalDistance = trackDistances[trackDistances.length - 1]
    if (!isFinite(totalDistance) || totalDistance <= 0) return null
    let bestDistanceSquared = Infinity, bestAlongTrack = minimumDistance
    const radians = Math.PI / 180
    for (let index = 0; index < trackPoints.length - 1; index++) {
        const first = trackPoints[index], second = trackPoints[index + 1]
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
        const fraction = Math.max(minimumFraction, Math.max(0, Math.min(1, (pointX * segmentX + pointY * segmentY) / segmentLengthSquared)))
        const deltaX = pointX - segmentX * fraction, deltaY = pointY - segmentY * fraction
        const distanceSquared = deltaX * deltaX + deltaY * deltaY
        if (distanceSquared < bestDistanceSquared) {
            bestDistanceSquared = distanceSquared
            bestAlongTrack = trackDistances[index] + segmentDistance * fraction
        }
    }
    if (Math.sqrt(bestDistanceSquared) > MAX_NAVIGATION_MAP_MATCH_DISTANCE_METERS) return null
    return { alongTrackMeters: bestAlongTrack, fraction: bestAlongTrack / totalDistance }
}

module.exports = { decodeNavigationPolyline6, navigationTrackDistances, projectNavigationPoint }
