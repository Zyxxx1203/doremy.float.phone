package app.floatphone.shell

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import org.json.JSONObject

/**
 * 后台本机状态采样器：把原本依赖 WebView 轮询的电量变化/网络切换判定搬到 Android。
 *
 * 使用非精确空闲闹钟，每 15 分钟最多采样一次；不常驻前台服务、不需要云端。
 * 这是省电的后台补充，不承诺秒级触发。系统强行停止应用后 Android 会暂停闹钟。
 */
object NativeRealityStateMonitor {
    private const val PREFS = "native_reality_state_monitor"
    private const val KEY_NEXT_AT = "next_at"
    private const val INTERVAL_MS = 15 * 60 * 1000L
    private const val REQUEST_CODE = 731_901

    @Synchronized
    fun configure(context: Context) {
        val app = context.applicationContext
        val source = app.getSharedPreferences("native_background_perception", Context.MODE_PRIVATE)
        val enabled = source.getBoolean("enabled", false)
            && (source.getBoolean("batteryEnabled", false) || source.getBoolean("networkEnabled", false))
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!enabled) {
            cancel(app)
            prefs.edit().putLong(KEY_NEXT_AT, 0L).apply()
            return
        }
        val now = System.currentTimeMillis()
        val nextAt = prefs.getLong(KEY_NEXT_AT, 0L).takeIf { it > now } ?: now + INTERVAL_MS
        prefs.edit().putLong(KEY_NEXT_AT, nextAt).commit()
        schedule(app, nextAt)
    }

    @Synchronized
    fun restore(context: Context) {
        val app = context.applicationContext
        val source = app.getSharedPreferences("native_background_perception", Context.MODE_PRIVATE)
        val enabled = source.getBoolean("enabled", false)
            && (source.getBoolean("batteryEnabled", false) || source.getBoolean("networkEnabled", false))
        if (!enabled) {
            cancel(app)
            return
        }
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val nextAt = prefs.getLong(KEY_NEXT_AT, 0L).takeIf { it > now } ?: now + 1_000L
        prefs.edit().putLong(KEY_NEXT_AT, nextAt).commit()
        schedule(app, nextAt)
    }

    /** The protected system BATTERY_LOW broadcast already emitted this transition. */
    @Synchronized
    fun observeBatteryLow(context: Context) {
        val percent = runCatching { PerceptionBridge(context.applicationContext).batteryJson().optInt("percent", -1) }
            .getOrDefault(-1)
        if (percent in 0..100) {
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putInt("last_battery_percent", percent).apply()
        }
    }

    /** Keep native baselines aligned with the existing foreground/web sampler. */
    @Synchronized
    fun observeWebSnapshot(context: Context, json: String) {
        val snapshot = runCatching { JSONObject(json) }.getOrNull() ?: return
        val battery = snapshot.optJSONObject("battery") ?: JSONObject()
        val network = snapshot.optJSONObject("network") ?: JSONObject()
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val edit = prefs.edit().putLong("web_snapshot_at", System.currentTimeMillis())
        val percent = battery.optInt("percent", -1)
        if (percent in 0..100) edit.putInt("last_battery_percent", percent)
        val type = network.optString("type", "")
        if (type.isNotBlank()) edit.putString("last_network_type", type)
        edit.apply()
    }

    @Synchronized
    fun onAlarm(context: Context) {
        val app = context.applicationContext
        val source = app.getSharedPreferences("native_background_perception", Context.MODE_PRIVATE)
        val batteryEnabled = source.getBoolean("batteryEnabled", false)
        val networkEnabled = source.getBoolean("networkEnabled", false)
        if (!source.getBoolean("enabled", false) || (!batteryEnabled && !networkEnabled)) return

        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val lastWebSample = prefs.getLong("web_snapshot_at", 0L)
        // WebView 仍在采样时让网页引擎负责事件判定，避免同一状态变化双重触发。
        // 不推进本机基线：若 WebView 此后关闭，下一轮原生采样仍能补到这次变化。
        if (lastWebSample > 0L && now - lastWebSample < 3 * 60 * 1000L) {
            val nextAt = now + INTERVAL_MS
            prefs.edit().putLong(KEY_NEXT_AT, nextAt).commit()
            schedule(app, nextAt)
            return
        }
        val snapshot = JSONObject(PerceptionBridge(app).snapshotJson())

        if (batteryEnabled) {
            val battery = snapshot.optJSONObject("battery") ?: JSONObject()
            val percent = battery.optInt("percent", -1)
            val previous = prefs.getInt("last_battery_percent", -1)
            val step = source.getInt("batteryStepPercent", 5).coerceIn(1, 50)
            val low = source.getInt("batteryLowPercent", 20).coerceIn(1, 99)
            val crossedLow = percent in 0..100 && previous in 0..100 && previous > low && percent <= low
            val droppedStep = percent in 0..100 && previous in 0..100 && percent < previous && previous - percent >= step
            if (crossedLow || droppedStep) {
                val type = if (percent <= low) "电量偏低" else "电量变化"
                runCatching { NativeRealityBridge.capture(app, type, "${percent}%", "native_battery_${now / INTERVAL_MS}_${percent}") }
            }
            if (percent in 0..100) prefs.edit().putInt("last_battery_percent", percent).apply()
        }

        if (networkEnabled) {
            val network = snapshot.optJSONObject("network") ?: JSONObject()
            val type = network.optString("type", "none")
            val previous = prefs.getString("last_network_type", "").orEmpty()
            if (previous.isNotBlank() && type.isNotBlank() && type != previous) {
                val eventType = if (type == "wifi") "连接到 WiFi"
                    else "网络切换到" + if (type == "cellular") "移动网络" else type
                val payload = if (type == "cellular" && network.optBoolean("metered", true)) "计费网络" else ""
                runCatching { NativeRealityBridge.capture(app, eventType, payload, "native_network_${now / INTERVAL_MS}_$type") }
            }
            if (type.isNotBlank()) prefs.edit().putString("last_network_type", type).apply()
        }

        val nextAt = now + INTERVAL_MS
        prefs.edit().putLong(KEY_NEXT_AT, nextAt).commit()
        schedule(app, nextAt)
    }

    private fun schedule(context: Context, at: Long) {
        val manager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pendingIntent(context))
    }

    private fun pendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, NativeRealityStateMonitorReceiver::class.java)
            .setAction(NativeRealityStateMonitorReceiver.ACTION_SAMPLE)
        return PendingIntent.getBroadcast(
            context, REQUEST_CODE, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun cancel(context: Context) {
        val pending = pendingIntent(context)
        (context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager)?.cancel(pending)
        pending.cancel()
    }
}
