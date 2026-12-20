package com.emiliopousada.sendamtb

internal data class SendaGpsDiagnosticsSnapshot(
    val receivedFixes: Long,
    val storedFixes: Long,
    val notStoredFixes: Long,
    val lastIntervalMs: Long?,
    val maxIntervalMs: Long?,
    val bestAccuracyMeters: Float?,
    val elapsedMs: Long
)

internal class SendaGpsDiagnostics(
    private val reportIntervalMs: Long = 15_000L
) {
    private var firstFixElapsedRealtimeMs: Long? = null
    private var lastFixElapsedRealtimeMs: Long? = null
    private var lastReportElapsedRealtimeMs: Long? = null
    private var receivedFixes = 0L
    private var storedFixes = 0L
    private var notStoredFixes = 0L
    private var lastIntervalMs: Long? = null
    private var maxIntervalMs: Long? = null
    private var bestAccuracyMeters: Float? = null

    init {
        require(reportIntervalMs > 0L) { "El intervalo del diagnóstico GPS debe ser positivo." }
    }

    @Synchronized
    fun recordFix(
        elapsedRealtimeMs: Long,
        stored: Boolean,
        accuracyMeters: Float? = null
    ): SendaGpsDiagnosticsSnapshot? {
        require(elapsedRealtimeMs >= 0L) { "El tiempo GPS monotónico no puede ser negativo." }
        val firstFixAt = firstFixElapsedRealtimeMs
        val previousFixAt = lastFixElapsedRealtimeMs
        firstFixElapsedRealtimeMs = firstFixAt ?: elapsedRealtimeMs
        lastFixElapsedRealtimeMs = elapsedRealtimeMs
        receivedFixes++
        if (stored) storedFixes++ else notStoredFixes++
        if (accuracyMeters != null && accuracyMeters.isFinite() && accuracyMeters >= 0f) {
            bestAccuracyMeters = bestAccuracyMeters?.let { minOf(it, accuracyMeters) } ?: accuracyMeters
        }

        if (previousFixAt != null) {
            val interval = (elapsedRealtimeMs - previousFixAt).coerceAtLeast(0L)
            lastIntervalMs = interval
            maxIntervalMs = maxIntervalMs?.let { maxOf(it, interval) } ?: interval
        }

        val lastReportAt = lastReportElapsedRealtimeMs
        if (lastReportAt != null && elapsedRealtimeMs - lastReportAt < reportIntervalMs) return null
        lastReportElapsedRealtimeMs = elapsedRealtimeMs
        return SendaGpsDiagnosticsSnapshot(
            receivedFixes = receivedFixes,
            storedFixes = storedFixes,
            notStoredFixes = notStoredFixes,
            lastIntervalMs = lastIntervalMs,
            maxIntervalMs = maxIntervalMs,
            bestAccuracyMeters = bestAccuracyMeters,
            elapsedMs = (elapsedRealtimeMs - (firstFixElapsedRealtimeMs ?: elapsedRealtimeMs))
                .coerceAtLeast(0L)
        )
    }

    @Synchronized
    fun reset() {
        firstFixElapsedRealtimeMs = null
        lastFixElapsedRealtimeMs = null
        lastReportElapsedRealtimeMs = null
        receivedFixes = 0L
        storedFixes = 0L
        notStoredFixes = 0L
        lastIntervalMs = null
        maxIntervalMs = null
        bestAccuracyMeters = null
    }
}

internal fun shouldPauseForMissingJavascriptHeartbeat(mode: String): Boolean =
    mode == "following"
