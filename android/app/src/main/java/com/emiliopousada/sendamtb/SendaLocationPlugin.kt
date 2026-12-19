package com.emiliopousada.sendamtb

import android.Manifest
import android.app.ActivityManager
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
    fun isDiagnosticsEnabled(call: PluginCall) {
        call.resolve(JSObject().put("enabled", isDebuggableBuild()))
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val mode = call.getString("mode") ?: "recording"
        val lowPower = call.getBoolean("lowPower") ?: false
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

        val store = SendaLocationStore.getInstance(getContext())
        try {
            store.activateSession(sessionId, mode, lowPower)
            val intent = Intent(getContext(), SendaLocationService::class.java).apply {
                action = SendaLocationService.ACTION_START
                putExtra(SendaLocationService.EXTRA_SESSION_ID, sessionId)
                putExtra(SendaLocationService.EXTRA_MODE, mode)
                putExtra(SendaLocationService.EXTRA_LOW_POWER, lowPower)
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
        val lowPower = call.getBoolean("lowPower") ?: false
        if (sessionId.isBlank() || (mode != "recording" && mode != "following")) {
            call.reject("Los datos del modo GPS no son válidos.")
            return
        }
        val store = SendaLocationStore.getInstance(getContext())
        val active = store.getActiveSession()
        if (active?.sessionId != sessionId) {
            call.reject("La sesión GPS indicada no está activa.")
            return
        }
        try {
            store.updateSession(sessionId, mode, paused, lowPower)
            val intent = Intent(getContext(), SendaLocationService::class.java).apply {
                action = SendaLocationService.ACTION_UPDATE
                putExtra(SendaLocationService.EXTRA_SESSION_ID, sessionId)
                putExtra(SendaLocationService.EXTRA_MODE, mode)
                putExtra(SendaLocationService.EXTRA_PAUSED, paused)
                putExtra(SendaLocationService.EXTRA_LOW_POWER, lowPower)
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
        val store = SendaLocationStore.getInstance(getContext())
        val active = store.getActiveSession()
        if (active != null && active.sessionId != sessionId) {
            call.reject("La sesión GPS activa no coincide con la solicitada.")
            return
        }
        store.markInactive(sessionId)
        val stopped = getContext().stopService(Intent(getContext(), SendaLocationService::class.java))
        call.resolve(JSObject().put("stopped", true).put("serviceWasRunning", stopped))
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        SendaLocationService.noteJavascriptHeartbeat()
        val snapshot = SendaLocationStore.getInstance(getContext()).statusSnapshot()
        val session = snapshot.session
        val response = JSObject()
        response.put("active", session?.active ?: false)
        response.put("sessionId", session?.sessionId ?: JSONObject.NULL)
        response.put("mode", session?.mode ?: JSONObject.NULL)
        response.put("paused", session?.paused ?: false)
        response.put("lastFixAt", session?.lastFixAt ?: 0L)
        response.put("lastError", session?.lastError ?: JSONObject.NULL)
        response.put("stoppedByUser", session?.stoppedByUser ?: false)
        response.put("lowPower", session?.lowPower ?: false)
        response.put("pendingCount", snapshot.pendingCount)
        response.put("lastSequence", snapshot.lastSequence)
        response.put("serviceRunning", isLocationServiceRunning())
        call.resolve(response)
    }

    @PluginMethod
    fun getPendingEvents(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        if (sessionId.isBlank()) {
            call.reject("Falta el identificador de sesión GPS.")
            return
        }
        val afterSequence = (call.data.opt("afterSequence") as? Number)?.toLong() ?: 0L
        if (afterSequence < 0L) {
            call.reject("La secuencia solicitada no es válida.")
            return
        }
        val limit = (call.getInt("limit") ?: 250).coerceIn(1, 1000)
        val page = SendaLocationStore.getInstance(getContext())
            .pendingEventsPage(sessionId, afterSequence, limit)
        val events = page.events
        val array = JSArray()
        events.forEach { event ->
            val coords = JSObject()
            coords.put("latitude", event.latitude)
            coords.put("longitude", event.longitude)
            coords.put("accuracy", event.accuracy ?: JSONObject.NULL)
            coords.put("altitude", event.altitude ?: JSONObject.NULL)
            coords.put("altitudeAccuracy", event.altitudeAccuracy ?: JSONObject.NULL)
            coords.put("speed", event.speed ?: JSONObject.NULL)
            coords.put("heading", event.heading ?: JSONObject.NULL)
            val item = JSObject()
            item.put("sequence", event.sequence)
            item.put("sessionId", event.sessionId)
            item.put("timestamp", event.timestamp)
            item.put("coords", coords)
            array.put(item)
        }
        val response = JSObject()
        response.put("sessionId", sessionId)
        response.put("events", array)
        response.put("hasMore", page.hasMore)
        call.resolve(response)
    }

    @PluginMethod
    fun acknowledgeEvents(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val throughSequence = (call.data.opt("throughSequence") as? Number)?.toLong()
        if (sessionId.isBlank() || throughSequence == null || throughSequence < 0L) {
            call.reject("La confirmación de posiciones no es válida.")
            return
        }
        try {
            val deleted = SendaLocationStore.getInstance(getContext()).acknowledge(sessionId, throughSequence)
            SendaLocationService.noteJavascriptHeartbeat()
            call.resolve(JSObject().put("acknowledged", deleted).put("throughSequence", throughSequence))
        } catch (error: Exception) {
            call.reject(error.message ?: "No se pudieron confirmar las posiciones GPS.")
        }
    }

    @PluginMethod
    fun discardSession(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        if (sessionId.isBlank()) {
            call.reject("Falta el identificador de sesión GPS.")
            return
        }
        try {
            SendaLocationStore.getInstance(getContext()).discardSession(sessionId)
            call.resolve(JSObject().put("discarded", true).put("sessionId", sessionId))
        } catch (error: Exception) {
            call.reject(error.message ?: "No se pudo eliminar la sesión GPS.")
        }
    }

    private fun isDebuggableBuild(): Boolean {
        return (getContext().applicationInfo.flags and
            android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
    }

    private fun startService(intent: Intent) {
        if (Build.VERSION.SDK_INT >= 26) {
            ContextCompat.startForegroundService(getContext(), intent)
        } else {
            getContext().startService(intent)
        }
    }

    private fun hasLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
    }

    @Suppress("DEPRECATION")
    private fun isLocationServiceRunning(): Boolean {
        val manager = getContext().getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            ?: return false
        return manager.getRunningServices(Int.MAX_VALUE).any {
            it.service.className == SendaLocationService::class.java.name
        }
    }

    private fun isLocationEnabled(): Boolean {
        val manager = getContext().getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        return try {
            if (Build.VERSION.SDK_INT >= 28) manager.isLocationEnabled
            else manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        } catch (_: Exception) {
            false
        }
    }
}
