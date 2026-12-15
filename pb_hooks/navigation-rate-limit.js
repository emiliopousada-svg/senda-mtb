const NAVIGATION_RATE_LIMIT_WINDOW_MS = 60 * 1000
const NAVIGATION_RATE_LIMIT_MAX_REQUESTS = 20
const NAVIGATION_RATE_LIMIT_MAX_GLOBAL_WORK = 120
const NAVIGATION_RATE_LIMIT_TABLE = "mtb_navigation_rate_limit_events"
const NAVIGATION_RATE_LIMIT_LOCK_TABLE = "mtb_navigation_rate_limit_lock"

function isNavigationRequestAllowed(app, ip, workUnits, requestId, getNowMs = () => Date.now()) {
    const clientIp = String(ip || "").trim()
    if (!clientIp || clientIp.length > 64
        || !Number.isInteger(workUnits) || workUnits < 0
        || workUnits > NAVIGATION_RATE_LIMIT_MAX_GLOBAL_WORK
        || typeof requestId !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(requestId)
        || typeof getNowMs !== "function") return false

    let allowed = false
    app.runInTransaction(txApp => {
        txApp.db()
            .newQuery(`
                UPDATE ${NAVIGATION_RATE_LIMIT_LOCK_TABLE}
                SET revision = revision + 1
                WHERE id = 1
            `)
            .execute()

        const nowMs = getNowMs()
        if (!Number.isFinite(nowMs)) throw new TypeError("El reloj del limitador no devolvió una hora válida.")
        const cutoff = nowMs - NAVIGATION_RATE_LIMIT_WINDOW_MS

        txApp.db()
            .newQuery(`
                DELETE FROM ${NAVIGATION_RATE_LIMIT_TABLE}
                WHERE timestamp_ms <= {:cutoff} OR timestamp_ms > {:now}
            `)
            .bind({ cutoff, now: nowMs })
            .execute()

        txApp.db()
            .newQuery(`
                INSERT INTO ${NAVIGATION_RATE_LIMIT_TABLE} (id, client_ip, timestamp_ms, work_units)
                SELECT {:requestId}, {:clientIp}, {:now}, {:workUnits}
                WHERE (
                    SELECT COUNT(*)
                    FROM ${NAVIGATION_RATE_LIMIT_TABLE}
                    WHERE client_ip = {:clientIp}
                        AND timestamp_ms > {:cutoff}
                        AND timestamp_ms <= {:now}
                ) < {:maxClientRequests}
                AND (
                    SELECT COALESCE(SUM(work_units), 0)
                    FROM ${NAVIGATION_RATE_LIMIT_TABLE}
                    WHERE timestamp_ms > {:cutoff}
                        AND timestamp_ms <= {:now}
                ) + {:workUnits} <= {:maxGlobalWork}
            `)
            .bind({
                requestId,
                clientIp,
                now: nowMs,
                cutoff,
                workUnits,
                maxClientRequests: NAVIGATION_RATE_LIMIT_MAX_REQUESTS,
                maxGlobalWork: NAVIGATION_RATE_LIMIT_MAX_GLOBAL_WORK
            })
            .execute()

        const result = new DynamicModel({ accepted: 0 })
        txApp.db()
            .newQuery(`SELECT COUNT(*) AS accepted FROM ${NAVIGATION_RATE_LIMIT_TABLE} WHERE id = {:requestId}`)
            .bind({ requestId })
            .one(result)
        allowed = Number(result.accepted) === 1
    })
    return allowed
}

module.exports = { isNavigationRequestAllowed }
