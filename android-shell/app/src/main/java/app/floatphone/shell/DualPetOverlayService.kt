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
import android.widget.FrameLayout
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

        fun getConfigJson(context: Context): String = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_CONFIG, "{}") ?: "{}"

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
    private var menuView: FrameLayout? = null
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
        menuView?.let { runCatching { wm.removeView(it) } }
        menuView = null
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
            var longPressed = false
            var longPressTask: Runnable? = null
            override fun onTouch(target: View, event: MotionEvent): Boolean {
                when (event.action) {
                    MotionEvent.ACTION_DOWN -> {
                        downX = event.rawX; downY = event.rawY
                        startX = layout.x; startY = layout.y; moved = false; longPressed = false
                        longPressTask = Runnable {
                            if (!moved) {
                                longPressed = true
                                showMenu(who, layout.x + dp(33f), layout.y + dp(39f))
                            }
                        }.also { main.postDelayed(it, 520L) }
                        return true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = event.rawX - downX; val dy = event.rawY - downY
                        if (kotlin.math.abs(dx) + kotlin.math.abs(dy) > dp(5f)) {
                            moved = true
                            longPressTask?.let(main::removeCallbacks)
                        }
                        if (moved) {
                            layout.x = (startX + dx).roundToInt().coerceAtLeast(0)
                            layout.y = (startY + dy).roundToInt().coerceAtLeast(0)
                            runCatching { wm.updateViewLayout(target, layout) }
                        }
                        return true
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        longPressTask?.let(main::removeCallbacks)
                        if (moved) {
                            val config = readConfig()
                            val wasHolding = config.optString("phase") == "holding"
                            val pulledApart = wasHolding && kotlin.math.abs(layout.x - startX) >= dp(82f) &&
                                ((who == "user" && layout.x < startX) || (who == "role" && layout.x > startX))
                            if (pulledApart) {
                                config.put("phase", "idle").put("action", JSONObject.NULL).put("roleMood", "sad")
                                saveConfig(config)
                                rebuildPets()
                            } else if (wasHolding) {
                                rebuildPets()
                            } else {
                                val key = if (who == "user") "user_x" else "role_x"
                                getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt(key, layout.x).putInt("idle_y", layout.y).apply()
                            }
                        } else if (!longPressed && event.action == MotionEvent.ACTION_UP) {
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

    private fun saveConfig(config: JSONObject) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_CONFIG, config.toString()).apply()
    }

    private fun showMenu(who: String, anchorX: Int, anchorY: Int) {
        menuView?.let { runCatching { wm.removeView(it) } }
        menuView = null
        val root = FrameLayout(this)
        val actions = listOf(
            Triple("💋", "亲亲", "kiss"), Triple("🤗", "抱抱", "hug"),
            Triple("🫳", "摸头", "pat"), Triple("👊", "爆锤", "bonk"), Triple("👎", "谴责", "scold"),
        )
        val moods = listOf(
            Triple("٩(ˊᗜˋ*)و", "开心", "happy"), Triple("｡•́︿•̀｡", "难过", "sad"),
            Triple("ಠ益ಠ", "生气", "angry"), Triple("⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄", "害羞", "shy"),
            Triple("－_－", "疲惫", "tired"), Triple("•ᴗ•", "平静", "neutral"),
        )
        val isApology = who == "user" && readConfig().optString("phase") == "apology"
        val apologyOptions = listOf(Triple("💗", "接受和好", "accept"), Triple("⏳", "再等等", "wait"))
        val options = when {
            isApology -> apologyOptions
            who == "role" -> actions
            else -> moods
        }
        val positions = when {
            isApology -> listOf(48 to 40, 150 to 40)
            who == "role" -> listOf(4 to 70, 48 to 25, 96 to 6, 144 to 25, 188 to 70)
            else -> listOf(0 to 66, 38 to 23, 80 to 5, 122 to 5, 164 to 23, 202 to 66)
        }
        options.forEachIndexed { index, item ->
            val button = TextView(this).apply {
                text = "${item.first}\n${item.second}"
                gravity = Gravity.CENTER
                textSize = 9f
                setTextColor(0xFF51445F.toInt())
                background = GradientDrawable().apply {
                    setColor(0xF8FFFFFF.toInt())
                    cornerRadius = dp(16f).toFloat()
                    setStroke(dp(1f), 0x55C7A9C9)
                }
                elevation = dp(5f).toFloat()
                setOnClickListener {
                    applyChoice(who, item.third)
                    menuView?.let { old -> runCatching { wm.removeView(old) } }
                    menuView = null
                }
            }
            val buttonParams = FrameLayout.LayoutParams(dp(48f), dp(48f), Gravity.TOP or Gravity.START)
            buttonParams.leftMargin = dp(positions[index].first.toFloat())
            buttonParams.topMargin = dp(positions[index].second.toFloat())
            root.addView(button, buttonParams)
        }
        val width = dp(250f)
        val height = dp(128f)
        val screen = resources.displayMetrics
        val x = (anchorX - width / 2).coerceIn(0, (screen.widthPixels - width).coerceAtLeast(0))
        val above = anchorY > screen.heightPixels / 2
        val y = if (above) (anchorY - height - dp(24f)).coerceAtLeast(0)
            else (anchorY + dp(24f)).coerceAtMost((screen.heightPixels - height).coerceAtLeast(0))
        val lp = WindowManager.LayoutParams(
            width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }
        runCatching { wm.addView(root, lp); menuView = root }
    }

    private fun applyChoice(who: String, choice: String) {
        val config = readConfig()
        if (who == "user") {
            when (choice) {
                "accept" -> {
                    config.put("phase", "holding").put("action", "hand")
                        .put("roleMood", "happy").put("userMood", "shy")
                        .put("showApology", false)
                        .put("affection", (config.optInt("affection", 50) + 3).coerceAtMost(100))
                }
                "wait" -> config.put("phase", "idle").put("action", JSONObject.NULL).put("showApology", false)
                else -> {
                    config.put("userMood", choice)
                    if (choice == "angry") config.put("phase", "apology").put("roleMood", "sad")
                }
            }
        } else {
            config.put("action", choice)
            when (choice) {
                "kiss", "hug", "pat" -> {
                    config.put("phase", "holding")
                    config.put("roleMood", if (choice == "kiss") "shy" else "happy")
                    config.put("affection", (config.optInt("affection", 50) + if (choice == "pat") 2 else 3).coerceAtMost(100))
                }
                "bonk", "scold" -> {
                    config.put("phase", "argument").put("userMood", "angry").put("roleMood", "sad")
                    config.put("affection", (config.optInt("affection", 50) - if (choice == "bonk") 5 else 3).coerceAtLeast(0))
                }
            }
        }
        saveConfig(config)
        rebuildPets()
        if (who == "role" && (choice == "bonk" || choice == "scold")) {
            main.postDelayed({
                val pending = readConfig()
                if (pending.optString("phase") == "argument") {
                    pending.put("phase", "apology").put("action", "makeup").put("showApology", true)
                    saveConfig(pending)
                    rebuildPets()
                }
            }, 2300L)
        }
        val detail = JSONObject().put("who", who).put("choice", choice).toString()
        ShellBus.evalJs("window.dispatchEvent(new CustomEvent('floatphone-dual-pet-native-choice',{detail:JSON.parse(${JSONObject.quote(detail)})}))")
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