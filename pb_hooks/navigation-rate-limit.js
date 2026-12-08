const NAVIGATION_RATE_LIMIT_WINDOW_MS = 60 * 1000
const NAVIGATION_RATE_LIMIT_MAX_REQUESTS = {
    navigation: 20,
    elevation: 30
}
const NAVIGATION_RATE_LIMIT_MAX_GLOBAL_WORK = {
    navigation: 120,
    elevation: 60
}
const NAVIGATION_RATE_LIMIT_MAX_CLIENTS = 10000
const navigationRequestBuckets = new Map()
const navigationGlobalWork = {
    navigation: [],
    elevation: []
}
const nextCapacitySweepAt = {
    navigation: 0,
    elevation: 0
}

function isNavigationRequestAllowed(ip, nowMs = Date.now(), workUnits = 1, service = "navigation") {
    const clientIp = String(ip || "").trim()
    const maxGlobalWork = NAVIGATION_RATE_LIMIT_MAX_GLOBAL_WORK[service]
    const maxRequests = NAVIGATION_RATE_LIMIT_MAX_REQUESTS[service]
    if (!clientIp || clientIp.length > 64 || !Number.isFinite(nowMs)
        || !maxGlobalWork || !maxRequests || !Number.isInteger(workUnits) || workUnits < 1
        || workUnits > maxGlobalWork) return false

    const cutoff = nowMs - NAVIGATION_RATE_LIMIT_WINDOW_MS
    const bucketKey = service + ":" + clientIp
    let timestamps = navigationRequestBuckets.get(bucketKey) || []
    timestamps = timestamps.filter(timestamp => timestamp > cutoff && timestamp <= nowMs)
    if (timestamps.length >= maxRequests) {
        navigationRequestBuckets.set(bucketKey, timestamps)
        return false
    }

    const globalWork = navigationGlobalWork[service]
    let activeGlobalWork = 0
    for (let index = globalWork.length - 1; index >= 0; index--) {
        const request = globalWork[index]
        if (request.timestamp <= cutoff || request.timestamp > nowMs) {
            globalWork.splice(index, 1)
            continue
        }
        activeGlobalWork += request.workUnits
    }
    if (activeGlobalWork + workUnits > maxGlobalWork) return false

    let serviceClientCount = 0
    for (const knownKey of navigationRequestBuckets.keys()) {
        if (knownKey.startsWith(service + ":")) serviceClientCount++
    }
    if (!navigationRequestBuckets.has(bucketKey)
        && serviceClientCount >= NAVIGATION_RATE_LIMIT_MAX_CLIENTS) {
        if (nowMs < nextCapacitySweepAt[service]) return false

        let earliestActiveTimestamp = Infinity
        for (const [knownKey, knownTimestamps] of navigationRequestBuckets) {
            if (!knownKey.startsWith(service + ":")) continue
            const activeTimestamps = knownTimestamps.filter(timestamp => timestamp > cutoff && timestamp <= nowMs)
            if (!activeTimestamps.length) {
                navigationRequestBuckets.delete(knownKey)
                continue
            }
            for (const timestamp of activeTimestamps) {
                earliestActiveTimestamp = Math.min(earliestActiveTimestamp, timestamp)
            }
            navigationRequestBuckets.set(knownKey, activeTimestamps)
        }
        let activeServiceClientCount = 0
        for (const knownKey of navigationRequestBuckets.keys()) {
            if (knownKey.startsWith(service + ":")) activeServiceClientCount++
        }
        if (activeServiceClientCount >= NAVIGATION_RATE_LIMIT_MAX_CLIENTS) {
            nextCapacitySweepAt[service] = earliestActiveTimestamp + NAVIGATION_RATE_LIMIT_WINDOW_MS + 1
            return false
        }
        nextCapacitySweepAt[service] = 0
    }

    timestamps.push(nowMs)
    navigationRequestBuckets.set(bucketKey, timestamps)
    globalWork.push({ timestamp: nowMs, workUnits })
    return true
}

module.exports = { isNavigationRequestAllowed }
