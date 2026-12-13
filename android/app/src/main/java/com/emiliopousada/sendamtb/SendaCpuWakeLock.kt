package com.emiliopousada.sendamtb

import android.annotation.SuppressLint
import android.content.Context
import android.os.PowerManager

internal class SendaCpuWakeLock(context: Context) {
    private val wakeLock = (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "${context.packageName}:SendaLocation")
        .apply { setReferenceCounted(false) }

    @SuppressLint("WakelockTimeout")
    fun acquire() {
        if (!wakeLock.isHeld) wakeLock.acquire()
    }

    fun release() {
        if (wakeLock.isHeld) wakeLock.release()
    }

    fun isHeld(): Boolean = wakeLock.isHeld
}
