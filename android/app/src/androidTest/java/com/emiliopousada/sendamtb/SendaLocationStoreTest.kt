package com.emiliopousada.sendamtb

import android.location.Location
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SendaLocationStoreTest {

    private val context by lazy {
        InstrumentationRegistry.getInstrumentation().targetContext
    }
    private var store: SendaLocationStore? = null

    @Before
    fun setUp() {
        context.deleteDatabase("senda_location.db")
        store = SendaLocationStore(context)
    }

    @After
    fun tearDown() {
        store?.close()
        context.deleteDatabase("senda_location.db")
    }

    @Test
    fun pendingEventsSurviveStoreRecreationUntilAcknowledged() {
        val firstStore = requireNotNull(store)
        firstStore.activateSession("test-session", "recording")

        val location = Location("test-provider").apply {
            latitude = 42.431
            longitude = -8.644
            time = 1_765_000_000_000L
            accuracy = 4.5f
            speed = 2.2f
            bearing = 91f
        }
        assertTrue(firstStore.insertLocation("test-session", location))
        val sequence = firstStore.lastSequence("test-session")
        assertTrue(sequence > 0L)
        firstStore.close()
        store = null

        val reopened = SendaLocationStore(context)
        store = reopened
        val firstRead = reopened.pendingEvents("test-session", 0L, 10)
        val secondRead = reopened.pendingEvents("test-session", 0L, 10)

        assertEquals(1, firstRead.size)
        assertEquals(firstRead, secondRead)
        assertEquals(sequence, firstRead.single().sequence)
        assertEquals(1_765_000_000_000L, firstRead.single().timestamp)
        assertEquals(42.431, firstRead.single().latitude, 0.000001)
        assertEquals(-8.644, firstRead.single().longitude, 0.000001)
        assertNotNull(firstRead.single().accuracy)

        assertEquals(1, reopened.acknowledge("test-session", sequence))
        assertEquals(0, reopened.acknowledge("test-session", sequence))
        assertEquals(0, reopened.pendingCount("test-session"))
        assertEquals(sequence, reopened.lastSequence("test-session"))
    }

    @Test
    fun databaseRejectsTwoActiveSessions() {
        val current = requireNotNull(store)
        current.activateSession("session-one", "recording")

        assertThrows(IllegalStateException::class.java) {
            current.activateSession("session-two", "recording")
        }

        assertEquals("session-one", current.getActiveSession()?.sessionId)
        assertFalse(current.getSession("session-two")?.active ?: false)
    }

    @Test
    fun acknowledgementCannotExceedTheLastStoredSequence() {
        val current = requireNotNull(store)
        current.activateSession("ack-session", "recording")
        val location = Location("test-provider").apply {
            latitude = 42.0
            longitude = -8.0
            time = 1_765_000_000_000L
            accuracy = 5f
        }
        assertTrue(current.insertLocation("ack-session", location))
        assertThrows(IllegalArgumentException::class.java) {
            current.acknowledge("ack-session", current.lastSequence("ack-session") + 1L)
        }
    }

    @Test
    fun discardedInactiveSessionRemovesItsEventsAndSession() {
        val current = requireNotNull(store)
        current.activateSession("discard-session", "recording")
        val location = Location("test-provider").apply {
            latitude = 42.0
            longitude = -8.0
            time = 1_765_000_000_000L
            accuracy = 5f
        }
        assertTrue(current.insertLocation("discard-session", location))
        current.markInactive("discard-session")
        current.discardSession("discard-session")
        assertEquals(null, current.getSession("discard-session"))
        assertEquals(0, current.pendingCount("discard-session"))
    }

    @Test
    fun pausedSessionDoesNotAcceptLocations() {
        val current = requireNotNull(store)
        current.activateSession("paused-session", "recording")
        current.updateSession("paused-session", "recording", true)

        val location = Location("test-provider").apply {
            latitude = 42.0
            longitude = -8.0
            time = 1_765_000_000_000L
        }

        assertFalse(current.insertLocation("paused-session", location))
        assertEquals(0, current.pendingCount("paused-session"))
    }

    @Test
    fun routeFollowingAcceptsStationaryLocationCallbacks() {
        assertEquals(0f, buildSendaLocationRequest().minUpdateDistanceMeters, 0f)
    }

    @Test
    fun cpuWakeLockCanBeAcquiredAndReleased() {
        val wakeLock = SendaCpuWakeLock(context)
        assertFalse(wakeLock.isHeld())

        try {
            wakeLock.acquire()
            assertTrue(wakeLock.isHeld())
        } finally {
            wakeLock.release()
        }

        assertFalse(wakeLock.isHeld())
    }
}
