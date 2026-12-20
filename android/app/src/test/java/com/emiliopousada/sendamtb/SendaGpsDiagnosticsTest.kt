package com.emiliopousada.sendamtb

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SendaGpsDiagnosticsTest {

    @Test
    fun heartbeatTimeoutDoesNotPauseRecordingButStillProtectsRouteFollowing() {
        assertFalse(shouldPauseForMissingJavascriptHeartbeat("recording"))
        assertTrue(shouldPauseForMissingJavascriptHeartbeat("following"))
    }

    @Test
    fun initialGpsAcquisitionGetsMoreTimeBeforeTheWatchdogReconfiguresIt() {
        assertEquals(120_000L, gpsLocationSilenceTimeoutMs(hasReceivedFix = false))
        assertEquals(45_000L, gpsLocationSilenceTimeoutMs(hasReceivedFix = true))
    }

    @Test
    fun diagnosticsReportFixIntervalsAndPersistenceCountsPeriodically() {
        val diagnostics = SendaGpsDiagnostics(reportIntervalMs = 15_000L)

        val first = diagnostics.recordFix(1_000L, stored = true, accuracyMeters = 35f)
        assertEquals(1L, first?.receivedFixes)
        assertEquals(1L, first?.storedFixes)
        assertNull(first?.lastIntervalMs)

        assertNull(diagnostics.recordFix(2_000L, stored = true, accuracyMeters = 12f))
        val summary = diagnostics.recordFix(16_000L, stored = false, accuracyMeters = Float.NaN)

        assertEquals(3L, summary?.receivedFixes)
        assertEquals(2L, summary?.storedFixes)
        assertEquals(1L, summary?.notStoredFixes)
        assertEquals(14_000L, summary?.lastIntervalMs)
        assertEquals(14_000L, summary?.maxIntervalMs)
        assertEquals(12f, summary?.bestAccuracyMeters)
        assertEquals(15_000L, summary?.elapsedMs)
    }

    @Test
    fun diagnosticsCanBeResetForANewGpsSession() {
        val diagnostics = SendaGpsDiagnostics(reportIntervalMs = 1L)
        diagnostics.recordFix(10L, stored = false)

        diagnostics.reset()
        val next = diagnostics.recordFix(100L, stored = true)

        assertEquals(1L, next?.receivedFixes)
        assertEquals(1L, next?.storedFixes)
        assertEquals(0L, next?.notStoredFixes)
        assertNull(next?.maxIntervalMs)
        assertNull(next?.bestAccuracyMeters)
    }
}
