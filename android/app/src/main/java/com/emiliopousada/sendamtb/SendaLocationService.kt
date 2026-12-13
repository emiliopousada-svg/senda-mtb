package com.emiliopousada.sendamtb

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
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

internal fun buildSendaLocationRequest(): LocationRequest {
    return LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000L)
        .setMinUpdateIntervalMillis(1000L)
        .setMinUpdateDistanceMeters(0f)
        .build()
}

class SendaLocationService : Service() {

    companion object {
        const val ACTION_START = "com.emiliopousada.sendamtb.gps.START"
        const val ACTION_UPDATE = "com.emiliopousada.sendamtb.gps.UPDATE"
        const val EXTRA_SESSION_ID = "sessionId"
        const val EXTRA_MODE = "mode"
        const val EXTRA_PAUSED = "paused"
        private const val CHANNEL_ID = "senda_native_gps"
        private const val NOTIFICATION_ID = 7312
        private const val LOCATION_SILENCE_TIMEOUT_MS = 45_000L
        private const val TAG = "SendaLocation"
    }

    private lateinit var store: SendaLocationStore
    private lateinit var locationThread: HandlerThread
    private lateinit var cpuWakeLock: SendaCpuWakeLock
    private val fused by lazy { LocationServices.getFusedLocationProviderClient(this) }
    private val mainHandler = Handler(Looper.getMainLooper())
    private var locationWatchdog: Runnable? = null
    private var locationWatchdogGeneration = 0L
    private var lastLocationReceivedElapsedRealtime = 0L
    private var locationSilenceWarningShown = false
    @Volatile private var activeSessionId: String? = null
    private var locationCallback: LocationCallback? = null
    private var foregroundStarted = false
    private var locationUpdateTransition = false
    private var pendingConfiguration: SendaLocationSession? = null
    @Volatile private var stopping = false

    override fun onCreate() {
        super.onCreate()
        stopping = false
        store = SendaLocationStore(applicationContext)
        cpuWakeLock = SendaCpuWakeLock(this)
        locationThread = HandlerThread("SendaGpsStorage").apply { start() }
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val persisted = store.getActiveSession()
        val requestedId = intent?.getStringExtra(EXTRA_SESSION_ID)
        val session = when (intent?.action) {
            ACTION_START -> {
                val id = requestedId ?: run {
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                val mode = intent.getStringExtra(EXTRA_MODE) ?: "recording"
                try {
                    store.activateSession(id, mode)
                } catch (error: Exception) {
                    store.setError(id, error.message ?: "No se pudo activar la sesión GPS.")
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                store.getSession(id)
            }
            ACTION_UPDATE -> {
                val id = requestedId
                val mode = intent.getStringExtra(EXTRA_MODE) ?: "recording"
                val paused = intent.getBooleanExtra(EXTRA_PAUSED, false)
                if (id == null || persisted?.sessionId != id) {
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                try {
                    store.updateSession(id, mode, paused)
                } catch (error: Exception) {
                    store.setError(id, error.message ?: "No se pudo cambiar el modo GPS.")
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                store.getSession(id)
            }
            else -> persisted
        }

        if (session == null || !session.active) {
            stopSelf(startId)
            return START_NOT_STICKY
        }

        stopping = false
        activeSessionId = session.sessionId
        try {
            startAsForeground(session)
            if (session.paused) cpuWakeLock.release() else cpuWakeLock.acquire()
            configureLocationUpdates(session)
            Log.i(TAG, "Location service started; mode=${session.mode}, paused=${session.paused}")
        } catch (error: SecurityException) {
            failSession(session.sessionId, "Android no permite iniciar el servicio GPS: " + (error.message ?: "permiso insuficiente"))
        } catch (error: Exception) {
            failSession(session.sessionId, error.message ?: "No se pudo iniciar el servicio GPS.")
        }
        return START_STICKY
    }

    private fun startAsForeground(session: SendaLocationSession) {
        val text = notificationText(session)
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("SENDA MTB")
            .setContentText(text)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()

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
        cancelLocationWatchdog()
        locationUpdateTransition = true
        try {
            fused.removeLocationUpdates(previous).addOnCompleteListener { task ->
                locationUpdateTransition = false
                if (stopping) {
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

                val latest = pendingConfiguration ?: store.getSession(session.sessionId)
                pendingConfiguration = null
                if (latest == null || !latest.active || activeSessionId != latest.sessionId) return@addOnCompleteListener
                if (!latest.paused) startLocationUpdates(latest)
            }
        } catch (error: Exception) {
            locationUpdateTransition = false
            failSession(session.sessionId, error.message ?: "No se pudieron detener las actualizaciones GPS anteriores.")
        }
    }

    private fun startLocationUpdates(session: SendaLocationSession) {
        if (stopping || locationCallback != null) return
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        if (!fine) {
            failSession(session.sessionId, "Falta el permiso de ubicación.")
            return
        }

        val request = buildSendaLocationRequest()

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
                val id = activeSessionId ?: return
                if (stopping || result.locations.isEmpty()) return
                var storedLocation = false
                for (location: Location in result.locations) {
                    val saved = try {
                        store.insertLocation(id, location)
                    } catch (error: Exception) {
                        store.setError(id, error.message ?: "Error guardando una posición GPS.")
                        false
                    }
                    if (!saved) {
                        val errorMessage = store.getSession(id)?.lastError
                        if (!errorMessage.isNullOrBlank()) {
                            mainHandler.post {
                                if (!stopping && activeSessionId == id) {
                                    failSession(id, errorMessage)
                                }
                            }
                        }
                        return
                    }
                    storedLocation = true
                }
                if (storedLocation) {
                    mainHandler.post {
                        if (stopping || activeSessionId != id) return@post
                        val current = store.getSession(id) ?: return@post
                        if (!current.active || current.paused) return@post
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
                    val id = activeSessionId ?: return@addOnFailureListener
                    if (!stopping) failSession(id, error.message ?: "No se pudieron iniciar las actualizaciones GPS.")
                }
        } catch (error: SecurityException) {
            failSession(session.sessionId, "Android ha revocado el permiso de ubicación.")
        }
    }

    private fun notificationText(session: SendaLocationSession): String =
        if (session.paused) "GPS en pausa" else
            if (session.mode == "recording") "Grabando tu ruta" else "Siguiendo tu ruta"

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

                val current = store.getSession(session.sessionId) ?: return
                if (!current.active || current.paused) return

                val silentFor = SystemClock.elapsedRealtime() - lastLocationReceivedElapsedRealtime
                if (silentFor < LOCATION_SILENCE_TIMEOUT_MS) {
                    scheduleLocationWatchdog(current)
                    return
                }

                if (!locationSilenceWarningShown) {
                    locationSilenceWarningShown = true
                    updateNotification("Sin posiciones GPS; reintentando la señal.")
                    Log.w(TAG, "No location fixes for ${LOCATION_SILENCE_TIMEOUT_MS}ms; reconfiguring updates")
                }
                // Reconfigura el mismo servicio y la misma sesión: no crea otro proveedor GPS.
                configureLocationUpdates(current)
            }
        }
        locationWatchdog = watchdog
        mainHandler.postDelayed(watchdog, LOCATION_SILENCE_TIMEOUT_MS)
    }

    private fun stopLocationUpdates() {
        cancelLocationWatchdog()
        pendingConfiguration = null
        val callback = locationCallback ?: return
        locationCallback = null
        try {
            fused.removeLocationUpdates(callback)
        } catch (_: Exception) {
        }
    }

    private fun failSession(sessionId: String, message: String) {
        Log.e(TAG, "Location session failed: $message")
        stopping = true
        cancelLocationWatchdog()
        store.setError(sessionId, message)
        store.markInactive(sessionId)
        stopLocationUpdates()
        cpuWakeLock.release()
        updateNotification("GPS detenido: " + message)
        stopSelf()
    }

    private fun updateNotification(message: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(
            NOTIFICATION_ID,
            NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("SENDA MTB")
                .setContentText(message.take(120))
                .setCategory(Notification.CATEGORY_SERVICE)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build()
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
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    override fun onDestroy() {
        Log.i(TAG, "Location service destroyed")
        stopping = true
        stopLocationUpdates()
        if (::cpuWakeLock.isInitialized) cpuWakeLock.release()
        if (foregroundStarted) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            foregroundStarted = false
        }
        if (::locationThread.isInitialized) locationThread.quitSafely()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
