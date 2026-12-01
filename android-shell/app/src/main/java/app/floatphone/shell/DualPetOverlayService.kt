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
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * User-enabled native pet host.
 *
 * This foreground service and its two system overlay windows are independent of
 * MainActivity/WebView. It deliberately keeps both pets on opposite screen edges
 * while idle and moves them together only during an active interaction.
 */
class DualPetOverlayService : Service() {
    companion object {
        private const val PREFS = "dual_pet_native_host"
        private const val KEY_ENABLED = "enabled"
        private const val KEY_CONFIG = "config"
        private const val CHANNEL = "dual_pet_keepalive"
        private const val NOTIFICATION_ID = 7312

        fun setDesiredEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, enabled).apply()
            if (enabled) start(context) else stop(context)
        }

        fun updateConfig(context: Context, json: String) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_CONFIG, json.take(16000)).apply()
            runCatching { context.startService(Intent(context, DualPetOverlayService::class.java).setAction("update")) }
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

        @Volatile private var running = false
        fun isRunning(): Boolean = running
    }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var wm: WindowManager
    private var userView: TextView? = null
    private var roleView: TextView? = null
    private var userParams: WindowManager.LayoutParams? = null
    private var roleParams: WindowManager.LayoutParams? = null
    private var scale = 1f
    private var opacity = 1f

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        createChannel()
        startForeground(NOTIFICATION_ID, notification())
        main.post { showPets() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "update") main.post { rebuildPets() }
        if (intent == null || userView == null || roleView == null) main.post { showPets() }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        removePets()
        super.onDestroy()
    }

    private fun dp(value: Float): Int = (value * resources.displayMetrics.density).roundToInt()

    private fun readConfig(): JSONObject {
        val raw = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_CONFIG, "").orEmpty()
        return runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
    }

    private fun rebuildPets() {
        removePets()
        showPets()
    }

    private fun removePets() {
        userView?.let { runCatching { wm.removeView(it) } }
        roleView?.let { runCatching { wm.removeView(it) } }
        userView = null
        roleView = null
        userParams = null
        roleParams = null
    }

    private fun showPets() {
        if (userView != null || roleView != null || !Settings.canDrawOverlays(this)) return
        val config = readConfig()
        scale = config.optDouble("scale", 1.0).toFloat().coerceIn(.75f, 1.35f)
        opacity = config.optDouble("opacity", 1.0).toFloat().coerceIn(.35f, 1f)
        val userLabel = config.optString("userLabel", "我").take(8)
        val roleLabel = config.optString("roleLabel", "TA").take(8)
        val userFace = face(config.optString("userMood", "neutral"))
        val roleFace = face(config.optString("roleMood", "neutral"))
        val phase = config.optString("phase", "idle")
        val interaction = phase in setOf("approach", "interaction", "holding", "resisting")
        val metrics = resources.displayMetrics
        val width = metrics.widthPixels
        val height = metrics.heightPixels
        val petWidth = dp(66f * scale)
        val petHeight = dp(78f * scale)
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)

        val userX: Int
        val roleX: Int
        val y: Int
        if (interaction) {
            val position = config.optString("interactionPosition", "auto")
            val moveTop = position == "top" || (position == "auto" && width < dp(700f))
            userX = (width / 2 - petWidth - dp(8f)).coerceAtLeast(0)
            roleX = (width / 2 + dp(8f)).coerceAtMost(width - petWidth)
            y = if (moveTop) dp(22f) else (height - petHeight - dp(18f)).coerceAtLeast(0)
        } else {
            userX = prefs.getInt("user_x", dp(12f)).coerceIn(0, (width - petWidth).coerceAtLeast(0))
            roleX = prefs.getInt("role_x", (width - petWidth - dp(12f)).coerceAtLeast(0)).coerceIn(0, (width - petWidth).coerceAtLeast(0))
            y = prefs.getInt("idle_y", (height - petHeight - dp(18f)).coerceAtLeast(0)).coerceIn(0, (height - petHeight).coerceAtLeast(0))
        }

        val userLayout = createParams(petWidth, petHeight, userX, y)
        userParams = userLayout
        userView = createPetView(userFace, userLabel).also { view ->
            installTouch(view, userLayout, "user")
            runCatching { wm.addView(view, userLayout) }.onFailure { userView = null }
        }
        val roleLayout = createParams(petWidth, petHeight, roleX, y)
        roleParams = roleLayout
        roleView = createPetView(roleFace, roleLabel).also { view ->
            installTouch(view, roleLayout, "role")
            runCatching { wm.addView(view, roleLayout) }.onFailure { roleView = null }
        }
    }

    private fun createParams(width: Int, height: Int, x: Int, y: Int) =
        WindowManager.LayoutParams(
            width, height,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }

    private fun createPetView(face: String, label: String) = TextView(this).apply {
        text = "$face\n$label"
        gravity = Gravity.CENTER
        textSize = 10f
        alpha = opacity
        setTextColor(0xFF51445F.toInt())
        background = GradientDrawable().apply {
            setColor(0xDDFBF7FF.toInt())
            cornerRadius = dp(22f).toFloat()
            setStroke(dp(1f), 0x33A78DB5)
        }
        setPadding(dp(3f), dp(4f), dp(3f), dp(4f))
    }

    private fun installTouch(view: TextView, layout: WindowManager.LayoutParams, who: String) {
        view.setOnTouchListener(object : View.OnTouchListener {
            var downX = 0f
            var downY = 0f
            var startX = 0
            var startY = 0
            var moved = false
            override fun onTouch(target: View, event: MotionEvent): Boolean {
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
                            runCatching { wm.updateViewLayout(target, layout) }
                        }
                        return true
                    }
                    MotionEvent.ACTION_UP -> {
                        if (moved) {
                            val key = if (who == "user") "user_x" else "role_x"
                            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt(key, layout.x).putInt("idle_y", layout.y).apply()
                        } else {
                            val intent = Intent(this@DualPetOverlayService, MainActivity::class.java)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                            runCatching { startActivity(intent) }
                        }
                        return true
                    }
                }
                return true
            }
        })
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

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "桌宠后台运行", NotificationManager.IMPORTANCE_MIN).apply {
                    description = "桌宠开启时维持 Float Phone 后台服务与系统悬浮窗"
                    setShowBadge(false)
                },
            )
        }
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 7313, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Float Phone 桌宠运行中")
            .setContentText("后台服务已启动，两个桌宠会保持显示")
            .setOngoing(true)
            .setContentIntent(open)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .build()
    }
}