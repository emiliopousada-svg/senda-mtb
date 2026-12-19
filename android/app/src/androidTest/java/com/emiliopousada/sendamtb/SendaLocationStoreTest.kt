package com.emiliopousada.sendamtb

import android.database.sqlite.SQLiteDatabaseLockedException
import android.database.sqlite.SQLiteException
import android.location.Location
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertSame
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
        SendaLocationStore.closeSharedInstanceForTests()
        context.deleteDatabase("senda_location.db")
        store = SendaLocationStore(context)
    }

    @After
    fun tearDown() {
        store?.close()
        SendaLocationStore.closeSharedInstanceForTests()
        context.deleteDatabase("senda_location.db")
    }

    @Test
    fun storeProviderReturnsOneApplicationScopedInstance() {
        val first = SendaLocationStore.getInstance(context)
        val second = SendaLocationStore.getInstance(context.applicationContext)

        assertSame(first, second)
    }

    @Test
    fun pendingEventPageReportsWhetherMoreRowsRemain() {
        val current = requireNotNull(store)
        current.activateSession("page-session", "recording")
        for (index in 1..2) {
            val location = Location("test-provider").apply {
                latitude = 42.0 + index / 1000.0
                longitude = -8.0
                time = 1_765_000_000_000L + index
                accuracy = 5f
            }
            assertTrue(current.insertLocation("page-session", location))
        }

        val firstPage = current.pendingEventsPage("page-session", 0L, 1)
        assertEquals(1, firstPage.events.size)
        assertTrue(firstPage.hasMore)

        val lastEvent = current.pendingEventsPage(
            "page-session", firstPage.events.single().sequence, 1
        )
        assertEquals(1, lastEvent.events.size)
        assertFalse(lastEvent.hasMore)
    }

    @Test
    fun statusSnapshotIncludesQueueStateForTheSelectedSession() {
        val current = requireNotNull(store)
        current.activateSession("snapshot-session", "recording")
        val location = Location("test-provider").apply {
            latitude = 42.0
            longitude = -8.0
            time = 1_765_000_000_000L
            accuracy = 5f
        }
        assertTrue(current.insertLocation("snapshot-session", location))

        val snapshot = current.statusSnapshot()

        assertEquals("snapshot-session", snapshot.session?.sessionId)
        assertEquals(1, snapshot.pendingCount)
        assertEquals(current.lastSequence("snapshot-session"), snapshot.lastSequence)
    }

    @Test
    fun userStopPreservesQueuedEventsAndCanBeClearedByResume() {
        val current = requireNotNull(store)
        current.activateSession("user-stop-session", "recording")
        val location = Location("test-provider").apply {
            latitude = 42.0
            longitude = -8.0
            time = 1_765_000_000_000L
            accuracy = 5f
        }
        assertTrue(current.insertLocation("user-stop-session", location))

        current.markInactive("user-stop-session", stoppedByUser = true)

        val stopped = current.statusSnapshot()
        assertTrue(stopped.session?.stoppedByUser == true)
        assertEquals(1, current.pendingEvents("user-stop-session", 0L, 10).size)

        current.activateSession("user-stop-session", "recording")
        val reactivated = current.getActiveSession()
        assertNotNull(reactivated)
        assertEquals("user-stop-session", reactivated?.sessionId)
        assertFalse(reactivated?.stoppedByUser == true)
    }

    @Test
    fun normalStopDoesNotClearNotificationStopMarker() {
        val current = requireNotNull(store)
        current.activateSession("marker-session", "recording")
        current.markInactive("marker-session", stoppedByUser = true)

        current.markInactive("marker-session")

        assertTrue(current.statusSnapshot().session?.stoppedByUser == true)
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
    fun pendingCounterTracksPartialAcknowledgementsAndLowPowerMode() {
        val current = requireNotNull(store)
        current.activateSession("counter-session", "recording", lowPower = true)
        val sequences = (1..3).map { index ->
            val location = Location("test-provider").apply {
                latitude = 42.0 + index / 1000.0
                longitude = -8.0
                time = 1_765_000_000_000L + index
                accuracy = 5f
            }
            assertTrue(current.insertLocation("counter-session", location))
            current.lastSequence("counter-session")
        }

        assertTrue(current.getActiveSession()?.lowPower == true)
        assertEquals(3, current.pendingCount("counter-session"))
        assertEquals(1, current.acknowledge("counter-session", sequences.first()))
        assertEquals(2, current.pendingCount("counter-session"))
        assertEquals(2, current.statusSnapshot().pendingCount)

        current.updateSession("counter-session", "recording", paused = false, lowPower = false)
        assertFalse(current.getActiveSession()?.lowPower ?: true)
        assertEquals(2, current.acknowledge("counter-session", sequences.last()))
        assertEquals(0, current.pendingCount("counter-session"))
    }

    @Test
    fun versionThreeQueueIsCountedWhenTheDatabaseUpgrades() {
        store?.close()
        store = null
        val database = context.openOrCreateDatabase("senda_location.db", 0, null)
        database.execSQL(
            """CREATE TABLE sessions (
                session_id TEXT PRIMARY KEY NOT NULL,
                mode TEXT NOT NULL,
                paused INTEGER NOT NULL DEFAULT 0,
                active INTEGER NOT NULL DEFAULT 0,
                last_fix_at INTEGER NOT NULL DEFAULT 0,
                last_sequence INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                stopped_by_user INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            )"""
        )
        database.execSQL(
            """CREATE TABLE events (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                timestamp INTEGER NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                accuracy REAL,
                altitude REAL,
                altitude_accuracy REAL,
                speed REAL,
                heading REAL
            )"""
        )
        database.execSQL("CREATE INDEX events_session_sequence ON events(session_id, sequence)")
        database.execSQL("CREATE UNIQUE INDEX one_active_gps_session ON sessions(active) WHERE active = 1")
        database.execSQL(
            """INSERT INTO sessions (
                   session_id, mode, paused, active, last_fix_at, last_sequence,
                   last_error, stopped_by_user, updated_at
               ) VALUES ('upgrade-session', 'recording', 0, 0, 0, 7, NULL, 0, 1)"""
        )
        database.execSQL(
            """INSERT INTO events (sequence, session_id, timestamp, latitude, longitude)
               VALUES (7, 'upgrade-session', 1765000000000, 42.0, -8.0)"""
        )
        database.version = 3
        database.close()

        val upgraded = SendaLocationStore(context)
        store = upgraded
        assertEquals(1, upgraded.pendingCount("upgrade-session"))
        assertFalse(upgraded.getSession("upgrade-session")?.lowPower ?: true)
        assertEquals(7L, upgraded.lastSequence("upgrade-session"))
    }

    @Test
    fun thirtyMinuteQueueSurvivesStoreRecreationWithoutAcknowledgement() {
        val firstStore = requireNotNull(store)
        firstStore.activateSession("long-offline-session", "recording")
        val startAt = 1_765_000_000_000L

        for (index in 0 until 1_800) {
            val location = Location("test-provider").apply {
                latitude = 42.0 + index / 1_000_000.0
                longitude = -8.0
                time = startAt + index * 1_000L
                accuracy = 5f
            }
            assertTrue(firstStore.insertLocation("long-offline-session", location))
        }

        val lastSequence = firstStore.lastSequence("long-offline-session")
        firstStore.close()
        store = null

        val reopened = SendaLocationStore(context)
        store = reopened
        val firstPage = reopened.pendingEventsPage("long-offline-session", 0L, 1_000)
        val secondPage = reopened.pendingEventsPage(
            "long-offline-session",
            firstPage.events.last().sequence,
            1_000
        )

        assertEquals(1_000, firstPage.events.size)
        assertTrue(firstPage.hasMore)
        assertEquals(800, secondPage.events.size)
        assertFalse(secondPage.hasMore)
        assertEquals(startAt, firstPage.events.first().timestamp)
        assertEquals(startAt + 1_799_000L, secondPage.events.last().timestamp)
        assertEquals(lastSequence, reopened.lastSequence("long-offline-session"))
        assertEquals(1_800, reopened.pendingCount("long-offline-session"))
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
    fun automaticPauseUsesLessFrequentHighAccuracyLocationUpdates() {
        val normal = buildSendaLocationRequest()
        val lowPower = buildSendaLocationRequest(lowPower = true)

        assertEquals(1_000L, normal.intervalMillis)
        assertEquals(5_000L, lowPower.intervalMillis)
        assertEquals(5_000L, lowPower.minUpdateIntervalMillis)
        assertEquals(5f, lowPower.minUpdateDistanceMeters, 0f)
    }

    @Test
    fun transientSqliteBusyUsesBoundedBackoffAndEventuallySucceeds() {
        val delays = mutableListOf<Long>()
        var attempts = 0

        val result = retryTransientGpsSqliteWrite(sleep = { delays.add(it) }) {
            attempts++
            if (attempts < 4) throw SQLiteException("database is busy")
            "stored"
        }

        assertEquals("stored", result)
        assertEquals(4, attempts)
        assertEquals(listOf(50L, 100L, 200L), delays)
    }

    @Test
    fun persistentOrNonTransientSqliteErrorIsNotRetried() {
        var attempts = 0
        val delays = mutableListOf<Long>()

        assertThrows(SQLiteException::class.java) {
            retryTransientGpsSqliteWrite(sleep = { delays.add(it) }) {
                attempts++
                throw SQLiteException("disk error")
            }
        }

        assertEquals(1, attempts)
        assertTrue(delays.isEmpty())
    }

    @Test
    fun transientSqliteLockStopsAfterTheConfiguredAttemptLimit() {
        var attempts = 0
        val delays = mutableListOf<Long>()

        assertThrows(SQLiteDatabaseLockedException::class.java) {
            retryTransientGpsSqliteWrite(sleep = { delays.add(it) }) {
                attempts++
                throw SQLiteDatabaseLockedException("locked")
            }
        }

        assertEquals(5, attempts)
        assertEquals(listOf(50L, 100L, 200L, 400L), delays)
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
