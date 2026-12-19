package com.emiliopousada.sendamtb

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteConstraintException
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

internal data class SendaLocationSession(
    val sessionId: String,
    val mode: String,
    val paused: Boolean,
    val active: Boolean,
    val lastFixAt: Long,
    val lastError: String?,
    val stoppedByUser: Boolean = false,
    val lowPower: Boolean = false
)

internal data class SendaLocationEvent(
    val sequence: Long,
    val sessionId: String,
    val timestamp: Long,
    val latitude: Double,
    val longitude: Double,
    val accuracy: Double?,
    val altitude: Double?,
    val altitudeAccuracy: Double?,
    val speed: Double?,
    val heading: Double?
)

internal data class SendaLocationEventPage(
    val events: List<SendaLocationEvent>,
    val hasMore: Boolean
)

internal data class SendaLocationStatusSnapshot(
    val session: SendaLocationSession?,
    val pendingCount: Int,
    val lastSequence: Long
)

internal class SendaLocationStore(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "senda_location.db", null, 4) {

    companion object {
        const val MAX_PENDING_EVENTS = 250_000

        @Volatile
        private var sharedInstance: SendaLocationStore? = null

        fun getInstance(context: Context): SendaLocationStore =
            sharedInstance ?: synchronized(this) {
                sharedInstance ?: SendaLocationStore(context.applicationContext).also {
                    sharedInstance = it
                }
            }

        internal fun closeSharedInstanceForTests() {
            synchronized(this) {
                sharedInstance?.close()
                sharedInstance = null
            }
        }
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE sessions (
                session_id TEXT PRIMARY KEY NOT NULL,
                mode TEXT NOT NULL,
                paused INTEGER NOT NULL DEFAULT 0,
                active INTEGER NOT NULL DEFAULT 0,
                last_fix_at INTEGER NOT NULL DEFAULT 0,
                last_sequence INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                stopped_by_user INTEGER NOT NULL DEFAULT 0,
                low_power INTEGER NOT NULL DEFAULT 0,
                pending_count INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            )"""
        )
        db.execSQL(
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
        db.execSQL("CREATE INDEX events_session_sequence ON events(session_id, sequence)")
        db.execSQL("CREATE UNIQUE INDEX one_active_gps_session ON sessions(active) WHERE active = 1")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL(
                """UPDATE sessions
                   SET active = 0, paused = 1
                   WHERE active = 1
                     AND session_id NOT IN (
                       SELECT session_id FROM sessions
                       WHERE active = 1 ORDER BY updated_at DESC LIMIT 1
                     )"""
            )
            db.execSQL("CREATE UNIQUE INDEX one_active_gps_session ON sessions(active) WHERE active = 1")
        }
        if (oldVersion < 3) {
            db.execSQL(
                "ALTER TABLE sessions ADD COLUMN stopped_by_user INTEGER NOT NULL DEFAULT 0"
            )
        }
        if (oldVersion < 4) {
            db.execSQL("ALTER TABLE sessions ADD COLUMN low_power INTEGER NOT NULL DEFAULT 0")
            db.execSQL("ALTER TABLE sessions ADD COLUMN pending_count INTEGER NOT NULL DEFAULT 0")
            db.execSQL(
                """UPDATE sessions
                   SET pending_count = (
                       SELECT COUNT(*) FROM events
                       WHERE events.session_id = sessions.session_id
                   )"""
            )
        }
    }

    @Synchronized
    fun activateSession(sessionId: String, mode: String, lowPower: Boolean = false) {
        require(mode == "recording" || mode == "following") { "Modo GPS no válido." }
        val db = writableDatabase
        db.beginTransaction()
        try {
            val active = getActiveSessionLocked(db)
            if (active != null && active.sessionId != sessionId) {
                throw IllegalStateException("Ya existe otra sesión GPS activa.")
            }
            val existing = getSessionLocked(db, sessionId)
            val values = ContentValues().apply {
                put("mode", mode)
                put("paused", 0)
                put("active", 1)
                put("stopped_by_user", 0)
                put("low_power", if (lowPower) 1 else 0)
                put("updated_at", System.currentTimeMillis())
                putNull("last_error")
            }
            if (existing == null) {
                values.put("session_id", sessionId)
                db.insertOrThrow("sessions", null, values)
            } else {
                db.update("sessions", values, "session_id = ?", arrayOf(sessionId))
            }
            db.setTransactionSuccessful()
        } catch (error: SQLiteConstraintException) {
            throw IllegalStateException("Ya existe otra sesión GPS activa.", error)
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun updateSession(sessionId: String, mode: String, paused: Boolean, lowPower: Boolean? = null) {
        require(mode == "recording" || mode == "following") { "Modo GPS no válido." }
        val values = ContentValues().apply {
            put("mode", mode)
            put("paused", if (paused) 1 else 0)
            lowPower?.let { put("low_power", if (it) 1 else 0) }
            put("updated_at", System.currentTimeMillis())
        }
        val changed = writableDatabase.update(
            "sessions", values, "session_id = ? AND active = 1", arrayOf(sessionId)
        )
        check(changed == 1) { "La sesión GPS ya no está activa." }
    }

    @Synchronized
    fun markInactive(sessionId: String, stoppedByUser: Boolean = false) {
        val values = ContentValues().apply {
            put("active", 0)
            put("paused", 1)
            if (stoppedByUser) put("stopped_by_user", 1)
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.update("sessions", values, "session_id = ?", arrayOf(sessionId))
    }

    @Synchronized
    fun setError(sessionId: String, message: String) {
        setErrorLocked(writableDatabase, sessionId, message)
    }

    @Synchronized
    fun getActiveSession(): SendaLocationSession? =
        getActiveSessionLocked(readableDatabase)

    @Synchronized
    fun getSession(sessionId: String): SendaLocationSession? =
        getSessionLocked(readableDatabase, sessionId)

    @Synchronized
    fun getLatestSession(): SendaLocationSession? {
        return getLatestSessionLocked(readableDatabase)
    }

    @Synchronized
    fun statusSnapshot(): SendaLocationStatusSnapshot {
        readableDatabase.rawQuery(
            """SELECT sessions.session_id, sessions.mode, sessions.paused,
                      sessions.active, sessions.last_fix_at, sessions.last_error,
                      sessions.stopped_by_user, sessions.low_power,
                      sessions.last_sequence, sessions.pending_count
               FROM sessions
               WHERE sessions.session_id = (
                   SELECT session_id FROM sessions
                   ORDER BY active DESC, updated_at DESC LIMIT 1
               )""",
            null
        ).use { cursor ->
            if (!cursor.moveToFirst()) return SendaLocationStatusSnapshot(null, 0, 0L)
            return SendaLocationStatusSnapshot(
                cursor.toSession(),
                cursor.getInt(9),
                cursor.getLong(8)
            )
        }
    }

    private fun getLatestSessionLocked(db: SQLiteDatabase): SendaLocationSession? {
        db.query(
            "sessions",
            arrayOf(
                "session_id", "mode", "paused", "active", "last_fix_at",
                "last_error", "stopped_by_user", "low_power"
            ),
            null, null, null, null, "updated_at DESC", "1"
        ).use { cursor ->
            return if (cursor.moveToFirst()) cursor.toSession() else null
        }
    }

    @Synchronized
    fun insertLocation(sessionId: String, location: android.location.Location): Boolean {
        val db = writableDatabase
        var saved = false
        db.beginTransaction()
        try {
            val session = getSessionLocked(db, sessionId) ?: return false
            if (!session.active || session.paused) return false

            val pendingCount = pendingCountLocked(db, sessionId)
            if (pendingCount >= MAX_PENDING_EVENTS) {
                setErrorLocked(db, sessionId, "La cola local de posiciones ha alcanzado su límite de seguridad.")
            } else {
                val values = ContentValues().apply {
                    put("session_id", sessionId)
                    put("timestamp", location.time)
                    put("latitude", location.latitude)
                    put("longitude", location.longitude)
                    if (location.hasAccuracy()) put("accuracy", location.accuracy.toDouble())
                    if (location.hasAltitude()) put("altitude", location.altitude)
                    if (BuildCompat.hasVerticalAccuracy(location)) {
                        put("altitude_accuracy", location.verticalAccuracyMeters.toDouble())
                    }
                    if (location.hasSpeed()) put("speed", location.speed.toDouble())
                    if (location.hasBearing()) put("heading", location.bearing.toDouble())
                }
                val inserted = db.insert("events", null, values)
                if (inserted == -1L) {
                    setErrorLocked(db, sessionId, "No se pudo guardar una posición GPS en la cola local.")
                } else {
                    val update = ContentValues().apply {
                        put("last_fix_at", location.time)
                        put("last_sequence", inserted)
                        put("pending_count", pendingCount + 1)
                        putNull("last_error")
                        put("updated_at", System.currentTimeMillis())
                    }
                    val changed = db.update(
                        "sessions", update, "session_id = ? AND active = 1 AND paused = 0",
                        arrayOf(sessionId)
                    )
                    check(changed == 1) { "La sesión dejó de estar activa durante el guardado GPS." }
                    saved = true
                }
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return saved
    }

    @Synchronized
    fun pendingEventsPage(sessionId: String, afterSequence: Long, limit: Int): SendaLocationEventPage {
        require(afterSequence >= 0L && limit > 0) { "Parámetros de lectura GPS no válidos." }
        val result = mutableListOf<SendaLocationEvent>()
        var hasMore = false
        readableDatabase.query(
            "events",
            arrayOf(
                "sequence", "session_id", "timestamp", "latitude", "longitude",
                "accuracy", "altitude", "altitude_accuracy", "speed", "heading"
            ),
            "session_id = ? AND sequence > ?",
            arrayOf(sessionId, afterSequence.toString()),
            null, null, "sequence ASC", (limit.toLong() + 1L).toString()
        ).use { cursor ->
            while (cursor.moveToNext()) {
                if (result.size == limit) {
                    hasMore = true
                    break
                }
                result.add(cursor.toLocationEvent())
            }
        }
        return SendaLocationEventPage(result, hasMore)
    }

    @Synchronized
    fun pendingEvents(sessionId: String, afterSequence: Long, limit: Int): List<SendaLocationEvent> =
        pendingEventsPage(sessionId, afterSequence, limit).events

    @Synchronized
    fun acknowledge(sessionId: String, throughSequence: Long): Int {
        require(throughSequence >= 0L) { "La secuencia de confirmación no es válida." }
        val db = writableDatabase
        var removed = 0
        db.beginTransaction()
        try {
            val maxSequence = lastSequenceLocked(db, sessionId)
            require(throughSequence <= maxSequence) {
                "La confirmación GPS supera la última posición guardada."
            }
            removed = db.delete(
                "events", "session_id = ? AND sequence <= ?",
                arrayOf(sessionId, throughSequence.toString())
            )
            if (removed > 0) {
                val pendingCount = pendingCountLocked(db, sessionId)
                check(pendingCount >= removed) { "El contador de posiciones GPS no es coherente." }
                val values = ContentValues().apply {
                    put("pending_count", pendingCount - removed)
                }
                val changed = db.update(
                    "sessions", values, "session_id = ?", arrayOf(sessionId)
                )
                check(changed == 1) { "No se pudo actualizar el contador de posiciones GPS." }
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return removed
    }

    @Synchronized
    fun discardSession(sessionId: String) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val session = getSessionLocked(db, sessionId)
            check(session == null || !session.active) {
                "No se puede eliminar una sesión GPS que sigue activa."
            }
            db.delete("events", "session_id = ?", arrayOf(sessionId))
            db.delete("sessions", "session_id = ?", arrayOf(sessionId))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun pendingCount(sessionId: String): Int =
        pendingCountLocked(readableDatabase, sessionId)

    @Synchronized
    fun lastSequence(sessionId: String): Long {
        return lastSequenceLocked(readableDatabase, sessionId)
    }

    private fun lastSequenceLocked(db: SQLiteDatabase, sessionId: String): Long {
        db.rawQuery(
            "SELECT last_sequence FROM sessions WHERE session_id = ?",
            arrayOf(sessionId)
        ).use { cursor ->
            return if (cursor.moveToFirst()) cursor.getLong(0) else 0L
        }
    }

    private fun getSessionLocked(db: SQLiteDatabase, sessionId: String): SendaLocationSession? {
        db.query(
            "sessions",
            arrayOf(
                "session_id", "mode", "paused", "active", "last_fix_at",
                "last_error", "stopped_by_user", "low_power"
            ),
            "session_id = ?", arrayOf(sessionId), null, null, null, "1"
        ).use { cursor ->
            return if (cursor.moveToFirst()) cursor.toSession() else null
        }
    }

    private fun getActiveSessionLocked(db: SQLiteDatabase): SendaLocationSession? {
        db.query(
            "sessions",
            arrayOf(
                "session_id", "mode", "paused", "active", "last_fix_at",
                "last_error", "stopped_by_user", "low_power"
            ),
            "active = 1", null, null, null, "updated_at DESC", "1"
        ).use { cursor ->
            return if (cursor.moveToFirst()) cursor.toSession() else null
        }
    }

    private fun pendingCountLocked(db: SQLiteDatabase, sessionId: String): Int {
        db.rawQuery(
            "SELECT pending_count FROM sessions WHERE session_id = ?",
            arrayOf(sessionId)
        ).use { cursor ->
            return if (cursor.moveToFirst()) cursor.getInt(0) else 0
        }
    }

    private fun setErrorLocked(db: SQLiteDatabase, sessionId: String, message: String) {
        val values = ContentValues().apply {
            put("last_error", message.take(500))
            put("updated_at", System.currentTimeMillis())
        }
        db.update("sessions", values, "session_id = ?", arrayOf(sessionId))
    }

    private fun Cursor.toSession() = SendaLocationSession(
        getString(0), getString(1), getInt(2) != 0, getInt(3) != 0,
        getLong(4), if (isNull(5)) null else getString(5),
        if (columnCount > 6) getInt(6) != 0 else false,
        getColumnIndex("low_power").let { if (it >= 0) getInt(it) != 0 else false }
    )

    private fun Cursor.toLocationEvent() = SendaLocationEvent(
        getLong(0), getString(1), getLong(2), getDouble(3), getDouble(4),
        if (isNull(5)) null else getDouble(5),
        if (isNull(6)) null else getDouble(6),
        if (isNull(7)) null else getDouble(7),
        if (isNull(8)) null else getDouble(8),
        if (isNull(9)) null else getDouble(9)
    )
}

private object BuildCompat {
    fun hasVerticalAccuracy(location: android.location.Location): Boolean =
        android.os.Build.VERSION.SDK_INT >= 26 && location.hasVerticalAccuracy()
}
