package app.floatphone.shell

import android.content.Context
import android.content.Intent
import android.os.Build

/** Keeps the old manager entry points while delegating to the event-driven service. */
object NativeRealityStateMonitor {
    fun configure(context: Context) = startIfEnabled(context)
    fun restore(context: Context) = startIfEnabled(context)

    private fun startIfEnabled(context: Context) {
        val app = context.applicationContext
        val source = app.getSharedPreferences("native_background_perception", Context.MODE_PRIVATE)
        val enabled = source.getBoolean("enabled", false) &&
            (source.getBoolean("batteryEnabled", false) || source.getBoolean("networkEnabled", false))
        val intent = Intent(app, NativeRealityRealtimeMonitorService::class.java)
        if (enabled) {
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) app.startForegroundService(intent)
                else app.startService(intent)
            }
        } else {
            runCatching { app.stopService(intent) }
        }
    }

    /** Legacy alarm callback intentionally does nothing; monitoring is event-driven. */
    fun onAlarm(context: Context) = Unit
}
