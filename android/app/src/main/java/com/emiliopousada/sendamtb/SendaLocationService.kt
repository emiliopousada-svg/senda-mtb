package com.emiliopousada.sendamtb

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.database.sqlite.SQLiteDatabaseLockedException
import android.database.sqlite.SQLiteException
import android.database.sqlite.SQLiteTableLockedException
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.IBinder
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationAvailability
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority

internal const val GPS_INITIAL_FIX_TIMEOUT_MS = 120_000L
internal const val GPS_LOCATION_SILENCE_TIMEOUT_MS = 45_000L

internal fun gpsLocationSilenceTimeoutMs(hasReceivedFix: Boolean): Long =
    if (hasReceivedFix) GPS_LOCATION_SILENCE_TIMEOUT_MS else GPS_INITIAL_FIX_TIMEOUT_MS

internal fun buildSendaLocationRequest(lowPower: Boolean = false): LocationRequest {
    val intervalMillis = if (lowPower) 5_000L else 1_000L
    val minDistanceMeters = if (lowPower) 5f else 0f
    return LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervalMillis)
        .setMinUpdateIntervalMillis(intervalMillis)
        .setMinUpdateDistanceMeters(minDistanceMeters)
        .build()
}

internal fun <T> retryTransientGpsSqliteWrite(
    maxAttempts: Int = 5,
    sleep: (Long) -> Unit = SystemClock::sleep,
    operation: () -> T
): T {
    require(maxAttempts > 0) { "Se necesita al menos un intento de escritura GPS." }
    var attempt = 0
    while (true) {
        try {
            return operation()
        } catch (error: SQLiteException) {
            val message = error.message.orEmpty().lowercase()
            val transient = error is SQLiteDatabaseLockedException
                || error is SQLiteTableLockedException
                || message.contains("database is locked")
                || message.contains("database is busy")
                || message.contains("table is locked")
            if (!transient || attempt + 1 >= maxAttempts) throw error
            sleep(50L shl attempt.coerceAtMost(5))
            attempt++
        }
    }
}

class SendaLocationService : Service() {

    companion object {
        const val ACTION_START = "com.emiliopousada.sendamtb.gps.START"
        const val ACTION_UPDATE = "com.emiliopousada.sendamtb.gps.UPDATE"
        const val ACTION_STOP = "com.emiliopousada.sendamtb.gps.STOP"
        const val EXTRA_SESSION_ID = "sessionId"
        const val EXTRA_MODE = "mode"
        const val EXTRA_PAUSED = "paused"
        const val EXTRA_LOW_POWER = "lowPower"
        private const val CHANNEL_ID = "senda_native_gps"
        private const val ERROR_CHANNEL_ID = "senda_native_gps_errors"
        private const val NOTIFICATION_ID = 7312
        private const val ERROR_NOTIFICATION_ID = 7313
        private const val JS_HEARTBEAT_TIMEOUT_MS = 15 * 60_000L
        private const val JS_HEARTBEAT_CHECK_INTERVAL_MS = 60_000L
        private const val LOCATION_TRANSITION_TIMEOUT_MS = 10_000L
        private const val TAG = "SendaLocation"

        @Volatile
        private var runningInstance: SendaLocationService? = null

        fun noteJavascriptHeartbeat() {
            runningInstance?.let { service ->
                val session = service.activeSessionSnapshot
                if (session?.active == true && !session.paused) {
                    service.noteJavascriptHeartbeat()
                }
            }
        }
    }

    private lateinit var store: SendaLocationStore
    private lateinit var locationThread: HandlerThread
    private lateinit var locationHandler: Handler
    private lateinit var cpuWakeLock: SendaCpuWakeLock
    private val gpsDiagnostics = SendaGpsDiagnostics()
    private val fused by lazy { LocationServices.getFusedLocationProviderClient(this) }
    private val mainHandler = Handler(Looper.getMainLooper())
    private var locationWatchdog: Runnable? = null
    private var locationWatchdogGeneration = 0L
    private var lastLocationReceivedElapsedRealtime = 0L
    @Volatile private var hasReceivedLocationFix = false
    @Volatile private var lastJavascriptHeartbeatElapsedRealtime = 0L
    private var locationSilenceWarningShown = false
    @Volatile private var activeSessionId: String? = null
    @Volatile private var activeSessionSnapshot: SendaLocationSession? = null
    private var locationCallback: LocationCallback? = null
    private var foregroundStarted = false
    private var locationUpdateTransition = false
    private var locationUpdateTransitionGeneration = 0L
    private var locationTransitionTimeout: Runnable? = null
    private var transitioningCallback: LocationCallback? = null
    private var pendingConfiguration: SendaLocationSession? = null
    private var javascriptHeartbeatWatchdog: Runnable? = null
    private val heartbeatLock = Any()
    @Volatile private var stopping = false
    @Volatile private var commandGeneration = 0L

    override fun onCreate() {
        super.onCreate()
        stopping = false
        runningInstance = this
        store = SendaLocationStore.getInstance(applicationContext)
        cpuWakeLock = SendaCpuWakeLock(this)
        locationThread = HandlerThread("SendaGpsStorage").apply { start() }
        locationHandler = Handler(locationThread.looper)
        lastJavascriptHeartbeatElapsedRealtime = SystemClock.elapsedRealtime()
        createNotificationChannel()
        Log.i(TAG, "Location service created")
    }

    private fun noteJavascriptHeartbeat() {
        synchronized(heartbeatLock) {
            lastJavascriptHeartbeatElapsedRealtime = SystemClock.elapsedRealtime()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            val generation = commandGeneration
            stopFromNotification(intent.getStringExtra(EXTRA_SESSION_ID), startId, generation)
            return START_NOT_STICKY
        }
        val generation = ++commandGeneration

        try {
            startAsForeground(null)
        } catch (error: Exception) {
            handleCommandFailure(
                intent?.getStringExtra(EXTRA_SESSION_ID),
                error.message ?: "Android no permitió iniciar el servicio GPS.",
                startId
            )
            return START_NOT_STICKY
        }

        locationHandler.post { handleStartCommand(intent, startId, generation) }
        return START_STICKY
    }

    private fun handleStartCommand(intent: Intent?, startId: Int, generation: Long) {
        val requestedId = intent?.getStringExtra(EXTRA_SESSION_ID)
        val session = try {
            val persisted = store.getActiveSession()
            when (intent?.action) {
                ACTION_START -> {
                    val id = requestedId
                    if (id.isNullOrBlank() || (persisted != null && persisted.sessionId != id)) {
                        persisted
                    } else {
                        persisted?.takeIf { it.sessionId == id && it.active }
                            ?: store.getSession(id)?.takeIf { it.active }
                    }
                }
                ACTION_UPDATE -> {
                    val id = requestedId
                    if (id.isNullOrBlank() || persisted?.sessionId != id) {
                        persisted
                    } else {
                        store.updateSession(
                            id,
                            intent.getStringExtra(EXTRA_MODE) ?: "recording",
                            intent.getBooleanExtra(EXTRA_PAUSED, false),
                            intent.getBooleanExtra(EXTRA_LOW_POWER, false)
                        )
                        store.getSession(id)
                    }
                }
                else -> persisted
            }
        } catch (error: Exception) {
            handleCommandFailure(
                requestedId,
                error.message ?: "No se pudo actualizar la sesión GPS.",
                startId
            )
            return
        }

        if (generation != commandGeneration) return
        if (session == null || !session.active) {
            mainHandler.post { stopWithoutActiveSession(startId) }
            return
        }

        mainHandler.post {
            if (generation != commandGeneration) return@post
            stopping = false
            if (activeSessionId != session.sessionId) {
                gpsDiagnostics.reset()
                hasReceivedLocationFix = false
            }
            activeSessionId = session.sessionId
            activeSessionSnapshot = session
            lastJavascriptHeartbeatElapsedRealtime = SystemClock.elapsedRealtime()
            getSystemService(NotificationManager::class.java).cancel(ERROR_NOTIFICATION_ID)
            try {
                startAsForeground(session)
                if (session.paused || session.lowPower) cpuWakeLock.release() else cpuWakeLock.acquire()
                configureLocationUpdates(session)
                scheduleJavascriptHeartbeatWatchdog()
                Log.i(TAG, "Location service started; mode=${session.mode}, paused=${session.paused}")
            } catch (error: SecurityException) {
                failSession(
                    session.sessionId,
                    "Android no permite iniciar el servicio GPS: " +
                        (error.message ?: "permiso insuficiente")
                )
            } catch (error: Exception) {
                failSession(session.sessionId, error.message ?: "No se pudo iniciar el servicio GPS.")
            }
        }
    }

    private fun handleCommandFailure(sessionId: String?, message: String, startId: Int) {
        locationHandler.post {
            if (!sessionId.isNullOrBlank()) {
                try {
                    store.setError(sessionId, message)
                } catch (error: Exception) {
                    Log.e(TAG, "Could not persist GPS command failure", error)
                }
                try {
                    store.markInactive(sessionId)
                } catch (error: Exception) {
                    Log.e(TAG, "Could not deactivate GPS session after command failure", error)
                }
            }
            mainHandler.post {
                if (!sessionId.isNullOrBlank()
                    && activeSessionId != null
                    && activeSessionId != sessionId) return@post
                showErrorNotification(message)
                stopWithoutActiveSession(startId)
            }
        }
    }

    private fun stopWithoutActiveSession(startId: Int) {
        Log.i(TAG, "Stopping location service without an active session")
        activeSessionId = null
        activeSessionSnapshot = null
        cancelLocationWatchdog()
        cancelJavascriptHeartbeatWatchdog()
        stopLocationUpdates()
        cpuWakeLock.release()
        if (foregroundStarted) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            foregroundStarted = false
        }
        stopSelf(startId)
    }

    private fun stopFromNotification(
        sessionId: String?,
        startId: Int,
        generation: Long
    ) {
        if (sessionId.isNullOrBlank()) {
            Log.w(TAG, "Ignoring notification stop action without a session ID")
            return
        }
        locationHandler.post worker@{
            try {
                val active = store.getActiveSession()
                if (active == null) {
                    mainHandler.post {
                        stopWithoutActiveSession(startId)
                    }
                    return@worker
                }
                if (active.sessionId != sessionId) return@worker
                store.markInactive(sessionId, stoppedByUser = true)
                Log.i(TAG, "Location service stopped from its notification")
                val session = store.getSession(sessionId)
                mainHandler.post finish@{
                    if (generation != commandGeneration) return@finish
                    if (activeSessionId != null && activeSessionId != sessionId) return@finish
                    activeSessionSnapshot = session
                    activeSessionId = null
                    stopping = true
                    cancelLocationWatchdog()
                    cancelJavascriptHeartbeatWatchdog()
                    stopLocationUpdates()
                    cpuWakeLock.release()
                    if (foregroundStarted) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        foregroundStarted = false
                    }
                    stopSelf(startId)
                }
            } catch (error: Exception) {
                mainHandler.post {
                    failSession(
                        sessionId,
                        error.message ?: "No se pudo detener el GPS desde la notificación."
                    )
                }
            }
        }
    }

    private fun startAsForeground(session: SendaLocationSession?) {
        val notification = buildGpsNotification(
            session,
            session?.let(::notificationText) ?: "Preparando el GPS."
        )

        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        foregroundStarted = true
    }

    private fun buildGpsNotification(
        session: SendaLocationSession?,
        message: String
    ): Notification {
        val contentIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("SENDA MTB")
            .setContentText(message.take(120))
            .setContentIntent(PendingIntent.getActivity(this, 7312, contentIntent, flags))
            .setCategory(Notification.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
        if (session?.active == true) {
            val stopIntent = Intent(this, SendaLocationService::class.java).apply {
                action = ACTION_STOP
                putExtra(EXTRA_SESSION_ID, session.sessionId)
                data = android.net.Uri.parse(
                    "senda://gps-stop/" + session.sessionId
                        .replace(Regex("[^A-Za-z0-9_-]"), "_")
                )
            }
            notification.addAction(
                android.R.drawable.ic_media_pause,
                "Detener GPS",
                PendingIntent.getService(
                    this,
                    7313 + session.sessionId.hashCode(),
                    stopIntent,
                    flags
                )
            )
        }
        return notification.build()
    }

    private fun showErrorNotification(message: String) {
        val contentIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        val notification = NotificationCompat.Builder(this, ERROR_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("GPS detenido")
            .setContentText(message.take(120))
            .setContentIntent(PendingIntent.getActivity(this, 7314, contentIntent, flags))
            .setCategory(Notification.CATEGORY_ERROR)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .build()
        getSystemService(NotificationManager::class.java)
            .notify(ERROR_NOTIFICATION_ID, notification)
    }

    private fun configureLocationUpdates(session: SendaLocationSession) {
        if (stopping) return
        if (locationUpdateTransition) {
            pendingConfiguration = session
            return
        }

        val previous = locationCallback
        if (previous == null) {
            if (!session.paused) startLocationUpdates(session)
            else cancelLocationWatchdog()
            return
        }

        locationCallback = null
        transitioningCallback = previous
        cancelLocationWatchdog()
        locationUpdateTransition = true
        val transitionGeneration = ++locationUpdateTransitionGeneration
        val transitionTimeout = Runnable {
            if (transitionGeneration != locationUpdateTransitionGeneration) return@Runnable
            locationTransitionTimeout = null
            locationUpdateTransition = false
            locationUpdateTransitionGeneration++
            pendingConfiguration = null
            failSession(
                session.sessionId,
                "Android no confirmó a tiempo el cambio de configuración GPS."
            )
        }
        locationTransitionTimeout = transitionTimeout
        mainHandler.postDelayed(transitionTimeout, LOCATION_TRANSITION_TIMEOUT_MS)
        try {
            fused.removeLocationUpdates(previous).addOnCompleteListener { task ->
                if (transitionGeneration != locationUpdateTransitionGeneration) return@addOnCompleteListener
                mainHandler.removeCallbacks(transitionTimeout)
                locationTransitionTimeout = null
                locationUpdateTransition = false
                if (stopping) {
                    transitioningCallback = null
                    pendingConfiguration = null
                    return@addOnCompleteListener
                }
                if (!task.isSuccessful) {
                    failSession(
                        session.sessionId,
                        task.exception?.message ?: "No se pudo cambiar la configuración GPS."
                    )
                    return@addOnCompleteListener
                }

                transitioningCallback = null
                val latest = pendingConfiguration ?: activeSessionSnapshot
                pendingConfiguration = null
                if (latest == null || !latest.active || activeSessionId != latest.sessionId) return@addOnCompleteListener
                if (!latest.paused) startLocationUpdates(latest)
            }
        } catch (error: Exception) {
            mainHandler.removeCallbacks(transitionTimeout)
            locationTransitionTimeout = null
            transitioningCallback = null
            locationUpdateTransitionGeneration++
            locationUpdateTransition = false
            failSession(session.sessionId, error.message ?: "No se pudieron detener las actualizaciones GPS anteriores.")
        }
    }

    private fun startLocationUpdates(session: SendaLocationSession) {
        if (stopping || locationCallback != null) return
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        if (!fine) {
            Log.e(TAG, "Precise location permission is missing while the GPS session is active")
            failSession(session.sessionId, "Falta el permiso de ubicación.")
            return
        }

        val request = buildSendaLocationRequest(session.lowPower)
        val callbackSessionId = session.sessionId
        val intervalMillis = if (session.lowPower) 5_000 else 1_000
        val minDistanceMeters = if (session.lowPower) 5 else 0
        Log.i(TAG, "Requesting GPS updates; priority=high, intervalMs=$intervalMillis, minDistanceM=$minDistanceMeters")

        val callback = object : LocationCallback() {
            private var lastAvailability: Boolean? = null

            override fun onLocationAvailability(availability: LocationAvailability) {
                val available = availability.isLocationAvailable
                if (lastAvailability != available) {
                    lastAvailability = available
                    Log.i(TAG, "Location availability changed: $available")
                }
            }

            override fun onLocationResult(result: LocationResult) {
                if (stopping || activeSessionId != callbackSessionId || result.locations.isEmpty()) return
                mainHandler.post {
                    if (!stopping && activeSessionId == callbackSessionId) {
                        hasReceivedLocationFix = true
                    }
                }
                var storedLocation = false
                for (location: Location in result.locations) {
                    var insertionError: String? = null
                    val saved = try {
                        insertLocationWithBusyRetry(callbackSessionId, location)
                    } catch (error: Exception) {
                        val message = error.message ?: "Error guardando una posición GPS."
                        insertionError = message
                        Log.e(TAG, "SQLite write failed for a received GPS fix", error)
                        try {
                            store.setError(callbackSessionId, message)
                        } catch (persistError: Exception) {
                            Log.e(TAG, "Could not persist GPS storage failure", persistError)
                        }
                        false
                    }
                    mainHandler.post {
                        if (!stopping && activeSessionId == callbackSessionId) {
                            logGpsFixDiagnostic(location, saved)
                        }
                    }
                    if (!saved) {
                        val errorMessage = insertionError ?: try {
                            store.getSession(callbackSessionId)?.lastError
                        } catch (error: Exception) {
                            Log.e(TAG, "Could not read GPS session after a failed insert", error)
                            error.message ?: "No se pudo comprobar el estado de almacenamiento GPS."
                        }
                        if (insertionError == null) {
                            Log.w(TAG, "A received GPS fix was not stored; the session is inactive, paused, or its queue is full")
                        }
                        if (!errorMessage.isNullOrBlank()) {
                            mainHandler.post {
                                if (!stopping && activeSessionId == callbackSessionId) {
                                    failSession(callbackSessionId, errorMessage)
                                }
                            }
                        }
                        return
                    }
                    storedLocation = true
                }
                if (storedLocation) {
                    mainHandler.post {
                        if (stopping || activeSessionId != callbackSessionId) return@post
                        val current = activeSessionSnapshot ?: return@post
                        if (!current.active || current.paused) return@post
                        activeSessionSnapshot = current.copy(lastFixAt = result.lastLocation?.time ?: current.lastFixAt)
                        lastLocationReceivedElapsedRealtime = SystemClock.elapsedRealtime()
                        if (locationSilenceWarningShown) {
                            locationSilenceWarningShown = false
                            updateNotification(notificationText(current))
                        }
                        scheduleLocationWatchdog(current)
                    }
                }
            }
        }
        locationCallback = callback
        lastLocationReceivedElapsedRealtime = SystemClock.elapsedRealtime()
        scheduleLocationWatchdog(session)
        try {
            fused.requestLocationUpdates(request, callback, locationThread.looper)
                .addOnFailureListener { error ->
                    if (!stopping && activeSessionId == callbackSessionId) {
                        Log.e(TAG, "Android rejected the GPS location request", error)
                        failSession(
                            callbackSessionId,
                            error.message ?: "No se pudieron iniciar las actualizaciones GPS."
                        )
                    }
                }
        } catch (error: SecurityException) {
            Log.e(TAG, "Location permission was revoked while requesting GPS updates", error)
            failSession(session.sessionId, "Android ha revocado el permiso de ubicación.")
        }
    }

    private fun logGpsFixDiagnostic(location: Location, stored: Boolean) {
        val elapsedRealtimeMs = if (location.elapsedRealtimeNanos > 0L) {
            location.elapsedRealtimeNanos / 1_000_000L
        } else {
            SystemClock.elapsedRealtime()
        }
        val accuracyMeters = if (location.hasAccuracy()) location.accuracy else null
        val snapshot = gpsDiagnostics.recordFix(elapsedRealtimeMs, stored, accuracyMeters) ?: return
        val lastInterval = snapshot.lastIntervalMs?.toString() ?: "n/a"
        val maxInterval = snapshot.maxIntervalMs?.toString() ?: "n/a"
        val bestAccuracy = snapshot.bestAccuracyMeters?.toString() ?: "n/a"
        Log.i(
            TAG,
            "GPS diagnostic: received=${snapshot.receivedFixes}, stored=${snapshot.storedFixes}, " +
                "notStored=${snapshot.notStoredFixes}, lastIntervalMs=$lastInterval, " +
                "maxIntervalMs=$maxInterval, bestAccuracyM=$bestAccuracy, " +
                "elapsedMs=${snapshot.elapsedMs}"
        )
    }

    private fun notificationText(session: SendaLocationSession): String =
        if (session.paused) "GPS en pausa" else
            if (session.mode == "recording") "Grabando tu ruta" else "Siguiendo tu ruta"

    private fun insertLocationWithBusyRetry(sessionId: String, location: Location): Boolean =
        retryTransientGpsSqliteWrite { store.insertLocation(sessionId, location) }

    private fun hasFineLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    @Suppress("DEPRECATION")
    private fun isLocationEnabled(): Boolean {
        val manager = getSystemService(LocationManager::class.java) ?: return false
        return try {
            if (Build.VERSION.SDK_INT >= 28) manager.isLocationEnabled
            else manager.isProviderEnabled(LocationManager.GPS_PROVIDER)
                || manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        } catch (_: Exception) {
            false
        }
    }

    private fun cancelLocationWatchdog() {
        locationWatchdogGeneration++
        locationWatchdog?.let { mainHandler.removeCallbacks(it) }
        locationWatchdog = null
    }

    private fun scheduleLocationWatchdog(session: SendaLocationSession) {
        cancelLocationWatchdog()
        if (stopping || !session.active || session.paused) return

        val generation = locationWatchdogGeneration
        val watchdog = object : Runnable {
            override fun run() {
                locationWatchdog = null
                if (generation != locationWatchdogGeneration
                    || stopping
                    || activeSessionId != session.sessionId
                    || locationCallback == null) return

                val current = activeSessionSnapshot ?: return
                if (!current.active || current.paused) return

                val silentFor = SystemClock.elapsedRealtime() - lastLocationReceivedElapsedRealtime
                val silenceTimeoutMs = gpsLocationSilenceTimeoutMs(hasReceivedLocationFix)
                if (silentFor < silenceTimeoutMs) {
                    scheduleLocationWatchdog(current)
                    return
                }

                if (!hasFineLocationPermission()) {
                    failSession(current.sessionId, "Android ha revocado el permiso de ubicación precisa. Abre SENDA, restablece el permiso y reanuda manualmente.")
                    return
                }
                if (!isLocationEnabled()) {
                    failSession(current.sessionId, "Los servicios de ubicación están desactivados. Actívalos y reanuda manualmente la actividad.")
                    return
                }

                if (!locationSilenceWarningShown) {
                    locationSilenceWarningShown = true
                    updateNotification("Sin posiciones GPS; reintentando la señal.")
                    Log.w(TAG, "No location fixes for ${silenceTimeoutMs}ms; reconfiguring updates")
                }
                // Reconfigura el mismo servicio y la misma sesión: no crea otro proveedor GPS.
                configureLocationUpdates(current)
            }
        }
        locationWatchdog = watchdog
        mainHandler.postDelayed(
            watchdog,
            gpsLocationSilenceTimeoutMs(hasReceivedLocationFix)
        )
    }

    private fun scheduleJavascriptHeartbeatWatchdog() {
        cancelJavascriptHeartbeatWatchdog()
        val session = activeSessionSnapshot ?: return
        if (stopping || !session.active || session.paused) return
        if (!shouldPauseForMissingJavascriptHeartbeat(session.mode)) {
            Log.i(TAG, "JavaScript heartbeat watchdog not armed while recording; SQLite capture remains active")
            return
        }

        val watchdog = object : Runnable {
            override fun run() {
                javascriptHeartbeatWatchdog = null
                val current = activeSessionSnapshot ?: return
                if (stopping || activeSessionId != current.sessionId
                    || !current.active || current.paused) return

                val silentFor = synchronized(heartbeatLock) {
                    SystemClock.elapsedRealtime() -
                        lastJavascriptHeartbeatElapsedRealtime
                }
                if (silentFor < JS_HEARTBEAT_TIMEOUT_MS) {
                    scheduleJavascriptHeartbeatWatchdog()
                    return
                }

                locationHandler.post worker@{
                    try {
                        val pausedSession = synchronized(heartbeatLock) {
                            val elapsed = SystemClock.elapsedRealtime() -
                                lastJavascriptHeartbeatElapsedRealtime
                            if (elapsed < JS_HEARTBEAT_TIMEOUT_MS) return@synchronized null
                            val persisted = store.getSession(current.sessionId)
                                ?: return@synchronized null
                            if (!persisted.active || persisted.paused) return@synchronized null
                            store.updateSession(persisted.sessionId, persisted.mode, paused = true)
                            store.getSession(persisted.sessionId)
                        }
                        if (pausedSession == null) {
                            mainHandler.post { scheduleJavascriptHeartbeatWatchdog() }
                            return@worker
                        }
                        mainHandler.post update@{
                            if (stopping || activeSessionId != pausedSession.sessionId) return@update
                            activeSessionSnapshot = pausedSession
                            cpuWakeLock.release()
                            updateNotification("GPS pausado: SENDA no ha confirmado la sesión.")
                            configureLocationUpdates(pausedSession)
                        }
                    } catch (error: Exception) {
                        mainHandler.post {
                            failSession(
                                current.sessionId,
                                error.message ?: "No se pudo pausar el GPS tras perder la confirmación de SENDA."
                            )
                        }
                    }
                }
            }
        }
        javascriptHeartbeatWatchdog = watchdog
        mainHandler.postDelayed(watchdog, JS_HEARTBEAT_CHECK_INTERVAL_MS)
    }

    private fun cancelJavascriptHeartbeatWatchdog() {
        javascriptHeartbeatWatchdog?.let { mainHandler.removeCallbacks(it) }
        javascriptHeartbeatWatchdog = null
    }

    private fun stopLocationUpdates() {
        cancelLocationWatchdog()
        locationTransitionTimeout?.let { mainHandler.removeCallbacks(it) }
        locationTransitionTimeout = null
        locationUpdateTransitionGeneration++
        locationUpdateTransition = false
        pendingConfiguration = null
        val callbacks = listOfNotNull(locationCallback, transitioningCallback).distinct()
        locationCallback = null
        transitioningCallback = null
        callbacks.forEach { callback ->
            try {
                fused.removeLocationUpdates(callback)
                    .addOnFailureListener { error ->
                        Log.w(TAG, "Could not remove GPS location updates", error)
                    }
            } catch (error: Exception) {
                Log.w(TAG, "Could not remove GPS location updates", error)
            }
        }
    }

    private fun failSession(sessionId: String, message: String) {
        if (activeSessionId != null && activeSessionId != sessionId) return
        if (stopping) return
        val failureGeneration = commandGeneration
        Log.e(TAG, "Location session failed: $message")
        stopping = true
        cancelLocationWatchdog()
        cancelJavascriptHeartbeatWatchdog()
        stopLocationUpdates()
        cpuWakeLock.release()
        locationHandler.post {
            try {
                store.setError(sessionId, message)
            } catch (error: Exception) {
                Log.e(TAG, "Could not persist failed GPS session", error)
            }
            try {
                store.markInactive(sessionId)
            } catch (error: Exception) {
                Log.e(TAG, "Could not deactivate failed GPS session", error)
            }
            mainHandler.post {
                if (failureGeneration != commandGeneration) return@post
                showErrorNotification(message)
                if (foregroundStarted) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    foregroundStarted = false
                }
                stopSelf()
            }
        }
    }

    private fun updateNotification(message: String) {
        getSystemService(NotificationManager::class.java).notify(
            NOTIFICATION_ID,
            buildGpsNotification(activeSessionSnapshot, message)
        )
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "GPS nativo de SENDA",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Mantiene el seguimiento GPS durante una actividad."
        }
        val errorChannel = NotificationChannel(
            ERROR_CHANNEL_ID,
            "Avisos de errores GPS",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Avisa si el seguimiento GPS se detiene por un error."
        }
        getSystemService(NotificationManager::class.java).apply {
            createNotificationChannel(channel)
            createNotificationChannel(errorChannel)
        }
    }

    override fun onDestroy() {
        val session = activeSessionSnapshot
        Log.i(
            TAG,
            "Location service destroyed; sessionActive=${session?.active == true}, " +
                "paused=${session?.paused ?: true}, mode=${session?.mode ?: "none"}"
        )
        stopping = true
        stopLocationUpdates()
        cancelJavascriptHeartbeatWatchdog()
        if (::cpuWakeLock.isInitialized) cpuWakeLock.release()
        if (foregroundStarted) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            foregroundStarted = false
        }
        if (runningInstance === this) runningInstance = null
        if (::locationThread.isInitialized) locationThread.quitSafely()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
