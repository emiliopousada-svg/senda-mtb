package com.emiliopousada.sendamtb

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

@CapacitorPlugin(name = "SendaLocation")
class SendaLocationPlugin : Plugin() {

    @PluginMethod
    fun start(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val mode = call.getString("mode") ?: "recording"
        if (sessionId.isBlank()) {
            call.reject("Falta el identificador de sesión GPS.")
            return
        }
        if (mode != "recording" && mode != "following") {
            call.reject("El modo GPS debe ser recording o following.")
            return
        }
        if (!hasLocationPermission()) {
            call.reject("SENDA necesita permiso de ubicación antes de iniciar el GPS nativo.")
            return
        }
        if (!isLocationEnabled()) {
            call.reject("La ubicación del teléfono está desactivada.")
            return
        }

        val store = SendaLocationStore(context)
        try {
            store.activateSession(sessionId, mode)
            val intent = Intent(context, SendaLocationService::class.java).apply {
                action = SendaLocationService.ACTION_START
                putExtra(SendaLocationService.EXTRA_SESSION_ID, sessionId)
                putExtra(SendaLocationService.EXTRA_MODE, mode)
            }
            startService(intent)
            call.resolve(JSObject().put("accepted", true).put("sessionId", sessionId))
        } catch (error: Exception) {
            store.setError(sessionId, error.message ?: "No se pudo iniciar el GPS nativo.")
            store.markInactive(sessionId)
            call.reject(error.message ?: "No se pudo iniciar el GPS nativo.")
        }
    }

    @PluginMethod
    fun setMode(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val mode = call.getString("mode") ?: "recording"
        val paused = call.getBoolean("paused") ?: false
        if (sessionId.isBlank() || (mode != "recording" && mode != "following")) {
            call.reject("Los datos del modo GPS no son válidos.")
            return
        }
        val store = SendaLocationStore(context)
        val active = store.getActiveSession()
        if (active?.sessionId != sessionId) {
            call.reject("La sesión GPS indicada no está activa.")
            return
        }
        try {
            store.updateSession(sessionId, mode, paused)
            val intent = Intent(context, SendaLocationService::class.java).apply {
                action = SendaLocationService.ACTION_UPDATE
                putExtra(SendaLocationService.EXTRA_SESSION_ID, sessionId)
                putExtra(SendaLocationService.EXTRA_MODE, mode)
                putExtra(SendaLocationService.EXTRA_PAUSED, paused)
            }
            startService(intent)
            call.resolve(JSObject().put("accepted", true))
        } catch (error: Exception) {
            call.reject(error.message ?: "No se pudo actualizar el modo GPS.")
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        if (sessionId.isBlank()) {
            call.reject("Falta el identificador de sesión GPS.")
            return
        }
        val store = SendaLocationStore(context)
        val active = store.getActiveSession()
        if (active != null && active.sessionId != sessionId) {
            call.reject("La sesión GPS activa no coincide con la solicitada.")
            return
        }
        store.markInactive(sessionId)
        val stopped = context.stopService(Intent(context, SendaLocationService::class.java))
        call.resolve(JSObject().put("stopped", true).put("serviceWasRunning", stopped))
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val store = SendaLocationStore(context)
        val session = store.getActiveSession() ?: store.getLatestSession()
        val response = JSObject()
            .put("active", session?.active ?: false)
            .put("sessionId", session?.sessionId ?: JSONObject.NULL)
            .put("mode", session?.mode ?: JSONObject.NULL)
            .put("paused", session?.paused ?: false)
            .put("lastFixAt", session?.lastFixAt ?: 0L)
            .put("lastError", session?.lastError ?: JSONObject.NULL)
            .put("pendingCount", session?.let { store.pendingCount(it.sessionId) } ?: 0)
            .put("lastSequence", session?.let { store.lastSequence(it.sessionId) } ?: 0L)
        call.resolve(response)
    }

    @PluginMethod
    fun getPendingEvents(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        if (sessionId.isBlank()) {
            call.reject("Falta el identificador de sesión GPS.")
            return
        }
        val afterSequence = call.getLong("afterSequence") ?: 0L
        if (afterSequence < 0L) {
            call.reject("La secuencia solicitada no es válida.")
            return
        }
        val limit = (call.getInt("limit") ?: 250).coerceIn(1, 1000)
        val store = SendaLocationStore(context)
        val events = store.pendingEvents(sessionId, afterSequence, limit)
        val array = JSArray()
        events.forEach { event ->
            val coords = JSObject()
                .put("latitude", event.latitude)
                .put("longitude", event.longitude)
                .put("accuracy", event.accuracy ?: JSONObject.NULL)
                .put("altitude", event.altitude ?: JSONObject.NULL)
                .put("altitudeAccuracy", event.altitudeAccuracy ?: JSONObject.NULL)
                .put("speed", event.speed ?: JSONObject.NULL)
                .put("heading", event.heading ?: JSONObject.NULL)
            array.put(
                JSObject()
                    .put("sequence", event.sequence)
                    .put("sessionId", event.sessionId)
                    .put("timestamp", event.timestamp)
                    .put("coords", coords)
            )
        }
        call.resolve(
            JSObject()
                .put("sessionId", sessionId)
                .put("events", array)
                .put("hasMore", store.pendingEvents(sessionId, events.lastOrNull()?.sequence ?: afterSequence, 1).isNotEmpty())
        )
    }

    @PluginMethod
    fun acknowledgeEvents(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val throughSequence = call.getLong("throughSequence")
        if (sessionId.isBlank() || throughSequence == null || throughSequence < 0L) {
            call.reject("La confirmación de posiciones no es válida.")
            return
        }
        val deleted = SendaLocationStore(context).acknowledge(sessionId, throughSequence)
        call.resolve(JSObject().put("acknowledged", deleted).put("throughSequence", throughSequence))
    }

    private fun startService(intent: Intent) {
        if (Build.VERSION.SDK_INT >= 26) {
            ContextCompat.startForegroundService(context, intent)
        } else {
            context.startService(intent)
        }
    }

    private fun hasLocationPermission(): Boolean {
        val fine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    private fun isLocationEnabled(): Boolean {
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        return try {
            if (Build.VERSION.SDK_INT >= 28) manager.isLocationEnabled
            else manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        } catch (_: Exception) {
            false
        }
    }
}
