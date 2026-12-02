const NAVIGATION_RATE_LIMIT_WINDOW_MS = 60 * 1000
const NAVIGATION_RATE_LIMIT_MAX_REQUESTS = 20
const NAVIGATION_RATE_LIMIT_MAX_CLIENTS = 10000
const navigationRequestBuckets = new Map()
let nextCapacitySweepAt = 0

function isNavigationRequestAllowed(ip, nowMs = Date.now()) {
    const clientIp = String(ip || "").trim()
    if (!clientIp || clientIp.length > 64 || !Number.isFinite(nowMs)) return false

    const cutoff = nowMs - NAVIGATION_RATE_LIMIT_WINDOW_MS
    let timestamps = navigationRequestBuckets.get(clientIp) || []
    timestamps = timestamps.filter(timestamp => timestamp > cutoff && timestamp <= nowMs)
    if (timestamps.length >= NAVIGATION_RATE_LIMIT_MAX_REQUESTS) {
        navigationRequestBuckets.set(clientIp, timestamps)
        return false
    }

    if (!navigationRequestBuckets.has(clientIp) && navigationRequestBuckets.size >= NAVIGATION_RATE_LIMIT_MAX_CLIENTS) {
        if (nowMs < nextCapacitySweepAt) return false

        let earliestActiveTimestamp = Infinity
        for (const [knownIp, knownTimestamps] of navigationRequestBuckets) {
            const activeTimestamps = knownTimestamps.filter(timestamp => timestamp > cutoff && timestamp <= nowMs)
            if (!activeTimestamps.length) {
                navigationRequestBuckets.delete(knownIp)
                continue
            }
            for (const timestamp of activeTimestamps) {
                earliestActiveTimestamp = Math.min(earliestActiveTimestamp, timestamp)
            }
            navigationRequestBuckets.set(knownIp, activeTimestamps)
        }
        if (navigationRequestBuckets.size >= NAVIGATION_RATE_LIMIT_MAX_CLIENTS) {
            nextCapacitySweepAt = earliestActiveTimestamp + NAVIGATION_RATE_LIMIT_WINDOW_MS + 1
            return false
        }
        nextCapacitySweepAt = 0
    }

    timestamps.push(nowMs)
    navigationRequestBuckets.set(clientIp, timestamps)
    return true
}

module.exports = { isNavigationRequestAllowed }
