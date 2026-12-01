package app.floatphone.shell

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * User-enabled native pet host.
 *
 * The service owns the system overlay and foreground-service lifecycle; it is deliberately
 * independent of MainActivity/WebView. The web UI remains the editor for settings and richer
 * interaction state, while this native surface keeps a visible pet presence across apps.
 */
class DualPetOverlayService : Service() {
    companion object {
        private const val PREFS = "dual_pet_native_host"
        private const val KEY_ENABLED = "enabled"
        private const val KEY_CONFIG = "config"
        private const val CHANNEL = "dual_pet_keepalive"
        private const val NOTIFICATION_ID = 7312
        private const val ACTION_STOP = "app.floatphone.shell.DUAL_PET_STOP"
        @Volatile private var running = false

        fun setDesiredEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, enabled).apply()
            if (enabled) start(context) else stop(context)
        }

        fun updateConfig(context: Context, json: String) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_CONFIG, json.take(8000)).apply()
            if (running) context.startService(Intent(context, DualPetOverlayService::class.java).setAction("update"))
        }

        fun restoreIfEnabled(context: Context) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (prefs.getBoolean(KEY_ENABLED, false) && Settings.canDrawOverlays(context)) start(context)
        }

        fun start(context: Context): Boolean {
            if (!Settings.canDrawOverlays(context)) return false
            return runCatching {
                val intent = Intent(context, DualPetOverlayService::class.java)
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
                true
            }.getOrDefault(false)
        }

        fun stop(context: Context) {
            runCatching { context.stopService(Intent(context, DualPetOverlayService::class.java)) }
        }

        fun isRunning(): Boolean = running
    }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var wm: WindowManager
    private var petView: LinearLayout? = null
    private var params: WindowManager.LayoutParams? = null
    private var scale = 1f
    private var opacity = 1f

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        createChannel()
        startForeground(NOTIFICATION_ID, notification())
        main.post { showPet() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, false).apply()
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == "update") main.post { rebuildPet() }
        if (intent == null || petView == null) main.post { showPet() }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        petView?.let { runCatching { wm.removeView(it) } }
        petView = null
        super.onDestroy()
    }

    private fun dp(value: Float): Int = (value * resources.displayMetrics.density).roundToInt()

    private fun readConfig(): JSONObject {
        val raw = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_CONFIG, "").orEmpty()
        return runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
    }

    private fun rebuildPet() {
        petView?.let { runCatching { wm.removeView(it) } }
        petView = null
        showPet()
    }

    private fun showPet() {
        if (petView != null || !Settings.canDrawOverlays(this)) return
        val config = readConfig()
        scale = config.optDouble("scale", 1.0).toFloat().coerceIn(.75f, 1.35f)
        opacity = config.optDouble("opacity", 1.0).toFloat().coerceIn(.35f, 1f)
        val userMood = config.optString("userMood", "neutral")
        val roleMood = config.optString("roleMood", "neutral")
        val userLabel = config.optString("userLabel", "我").take(8)
        val roleLabel = config.optString("roleLabel", "TA").take(8)
        val userFace = face(userMood)
        val roleFace = face(roleMood)

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            alpha = opacity
            setPadding(dp(5f), dp(5f), dp(5f), dp(5f))
            background = rounded(0xDDFBF7FF.toInt(), dp(22f))
        }
        row.addView(petItem(userFace, userLabel))
        row.addView(petItem(roleFace, roleLabel))

        val layout = WindowManager.LayoutParams(
            dp(146f * scale), dp(78f * scale),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = getSharedPreferences(PREFS, MODE_PRIVATE).getInt("x", dp(10f))
            y = getSharedPreferences(PREFS, MODE_PRIVATE).getInt("y", dp(260f))
        }
        row.setOnTouchListener(object : View.OnTouchListener {
            var downX = 0f
            var downY = 0f
            var startX = 0
            var startY = 0
            var moved = false
            override fun onTouch(view: View, event: MotionEvent): Boolean {
                when (event.action) {
                    MotionEvent.ACTION_DOWN -> {
                        downX = event.rawX; downY = event.rawY
                        startX = layout.x; startY = layout.y; moved = false
                        return true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = event.rawX - downX; val dy = event.rawY - downY
                        if (kotlin.math.abs(dx) + kotlin.math.abs(dy) > dp(5f)) moved = true
                        if (moved) {
                            layout.x = (startX + dx).roundToInt().coerceAtLeast(0)
                            layout.y = (startY + dy).roundToInt().coerceAtLeast(0)
                            runCatching { wm.updateViewLayout(row, layout) }
                        }
                        return true
                    }
                    MotionEvent.ACTION_UP -> {
                        if (moved) getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt("x", layout.x).putInt("y", layout.y).apply()
                        else {
                            val intent = Intent(this@DualPetOverlayService, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                            runCatching { startActivity(intent) }
                        }
                        return true
                    }
                }
                return true
            }
        })
        runCatching { wm.addView(row, layout); petView = row; params = layout }
    }

    private fun petItem(face: String, label: String): TextView = TextView(this).apply {
        text = "$face\n$label"
        gravity = Gravity.CENTER
        textSize = 10f
        setTextColor(0xFF51445F.toInt())
        background = rounded(0xFFF7EFFB.toInt(), dp(18f))
        layoutParams = LinearLayout.LayoutParams(dp(66f * scale), dp(66f * scale)).apply {
            marginStart = dp(2f); marginEnd = dp(2f)
        }
    }

    private fun face(mood: String): String = when (mood) {
        "happy" -> "٩(ˊᗜˋ*)و"
        "sad" -> "｡•́︿•̀｡"
        "angry" -> "ಠ益ಠ"
        "shy" -> "⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄"
        "tired" -> "－_－"
        "hurt" -> "；へ；"
        else -> "•ᴗ•"
    }

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color); cornerRadius = radius.toFloat()
        setStroke(dp(1f), 0x33A78DB5)
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "桌宠后台运行", NotificationManager.IMPORTANCE_MIN).apply {
                description = "桌宠开启时维持 Float Phone 后台服务与系统悬浮窗"
                setShowBadge(false)
            })
        }
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 7313, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Float Phone 桌宠运行中")
            .setContentText("后台服务已启动，悬浮桌宠保持显示")
            .setOngoing(true)
            .setContentIntent(open)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .build()
    }
}