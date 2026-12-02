package app.floatphone.shell

import android.animation.ValueAnimator
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.util.Base64
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native dual-pet host. Pets stay where the user leaves them; edge attraction is
 * deliberately conditional and only runs when a pet is released close to an edge.
 */
class DualPetOverlayService : Service() {
    companion object {
        private const val PREFS = "dual_pet_native_host"
        private const val KEY_ENABLED = "enabled"
        private const val KEY_CONFIG = "config"
        private const val KEY_EVENTS = "pending_events"
        private const val CHANNEL = "dual_pet_keepalive"
        private const val NOTIFICATION_ID = 7312

        fun setDesiredEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, enabled).apply()
            if (enabled) start(context) else stop(context)
        }
        fun updateConfig(context: Context, json: String) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val current = runCatching { JSONObject(prefs.getString(KEY_CONFIG, "{}") ?: "{}") }.getOrDefault(JSONObject())
            val incoming = runCatching { JSONObject(json.take(1_500_000)) }.getOrNull() ?: return
            val visualKeys = listOf("userLabel", "roleLabel", "scale", "opacity", "collapseActionEnabled", "collapsed", "collapseActionEnabled", "collapsed", "userMood", "roleMood", "affection", "phase", "action", "interactionPosition", "roleCharacterId", "roleAvatarData", "userAvatarData", "userAppearance", "roleAppearance")
            var changed = false
            visualKeys.forEach { key ->
                if (current.opt(key)?.toString() != incoming.opt(key)?.toString()) changed = true
                if (incoming.has(key)) current.put(key, incoming.opt(key))
            }
            prefs.edit().putString(KEY_CONFIG, current.toString()).apply()
            // A duplicate state echo must not rebuild overlay windows in the middle
            // of a spring/approach animation.
            if (changed) runCatching { context.startService(Intent(context, DualPetOverlayService::class.java).setAction("update")) }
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
        /** Read without deleting. Events remain durable until WebView confirms processing. */
        fun getPendingEvents(context: Context): String =
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_EVENTS, "[]") ?: "[]"

        /** Remove only events explicitly acknowledged by the WebView after dispatch. */
        fun acknowledgePendingEvents(context: Context, idsJson: String): Boolean = runCatching {
            val ids = JSONArray(idsJson)
            val acknowledged = HashSet<String>()
            for (index in 0 until ids.length()) ids.optString(index).takeIf { it.isNotBlank() }?.let(acknowledged::add)
            if (acknowledged.isEmpty()) return@runCatching true
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val current = JSONArray(prefs.getString(KEY_EVENTS, "[]") ?: "[]")
            val remaining = JSONArray()
            for (index in 0 until current.length()) {
                val event = current.optJSONObject(index) ?: continue
                if (!acknowledged.contains(event.optString("id"))) remaining.put(event)
            }
            prefs.edit().putString(KEY_EVENTS, remaining.toString()).commit()
        }.getOrDefault(false)
        fun stop(context: Context) { runCatching { context.stopService(Intent(context, DualPetOverlayService::class.java)) } }
        @Volatile private var running = false
        fun isRunning(): Boolean = running
    }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var wm: WindowManager
    private var userView: PetAvatarView? = null
    private var roleView: PetAvatarView? = null
    private var userParams: WindowManager.LayoutParams? = null
    private var roleParams: WindowManager.LayoutParams? = null
    private var menuView: FrameLayout? = null
    private var recallOrb: TextView? = null
    private var speechView: FrameLayout? = null
    private var speechHideTask: Runnable? = null
    private var recallOrb: TextView? = null
    private var scale = 1f
    private var opacity = 1f
    private var dragOwner: String? = null
    private var dragStartX = 0f
    private var dragStartY = 0f
    private var dragOriginX = 0
    private var dragOriginY = 0
    private var wasHolding = false
    private var longPressed = false
    private var longPressTask: Runnable? = null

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
    override fun onDestroy() { running = false; removePets(); super.onDestroy() }

    private fun dp(value: Float) = (value * resources.displayMetrics.density).roundToInt()
    private fun readConfig(): JSONObject {
        val raw = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_CONFIG, "").orEmpty()
        return runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
    }
    private fun saveConfig(config: JSONObject) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_CONFIG, config.toString()).apply()
    }
    private fun emitEvent(who: String, choice: String) {
        val event = JSONObject().put("id", System.currentTimeMillis().toString() + "-" + (0..999999).random())
            .put("who", who).put("choice", choice).put("at", System.currentTimeMillis())
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val queue = runCatching { JSONArray(prefs.getString(KEY_EVENTS, "[]")) }.getOrDefault(JSONArray())
        queue.put(event)
        while (queue.length() > 100) queue.remove(0)
        prefs.edit().putString(KEY_EVENTS, queue.toString()).apply()
        val detail = event.toString()
        ShellBus.evalJs("window.dispatchEvent(new CustomEvent('floatphone-dual-pet-native-choice',{detail:JSON.parse(${JSONObject.quote(detail)})}))")
    }

    private fun rebuildPets() { removePets(); showPets() }
    private fun removePets() {
        userView?.let { runCatching { wm.removeView(it) } }
        roleView?.let { runCatching { wm.removeView(it) } }
        menuView?.let { runCatching { wm.removeView(it) } }
        recallOrb?.let { runCatching { wm.removeView(it) } }
        speechHideTask?.let(main::removeCallbacks); speechHideTask = null
        speechView?.let { runCatching { wm.removeView(it) } }
        speechView = null; recallOrb = null; menuView = null; userView = null; roleView = null; userParams = null; roleParams = null
    }

    private fun showRoleSpeechBubble() {
        val role = roleParams ?: return
        speechHideTask?.let(main::removeCallbacks)
        speechView?.let { runCatching { wm.removeView(it) } }
        val mood = readConfig().optString("roleMood", "neutral")
        val lines = when (mood) {
            "happy" -> listOf("嘿嘿，喜欢你。", "今天也想黏着你。", "再陪我一会儿嘛。")
            "sad" -> listOf("我有一点点难过。", "可以抱抱我吗？")
            "angry" -> listOf("哼，我还没消气呢。", "你先听我说嘛。")
            "shy" -> listOf("别一直看我啦……", "你这样我会害羞的。")
            "tired" -> listOf("今天有点累，想靠着你。", "让我歇一会儿嘛。")
            "hurt" -> listOf("我其实有点委屈。", "你还愿意理我吗？")
            else -> listOf("嗯？怎么啦？", "我在呢。", "要不要过来陪我？")
        }
        val root = FrameLayout(this)
        val bubble = TextView(this).apply {
            text = lines.random(); gravity = Gravity.CENTER; textSize = 12f
            setTextColor(0xFF755365.toInt()); setPadding(dp(10f), dp(7f), dp(10f), dp(7f))
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(0xF9FFFAFD.toInt()); cornerRadius = dp(15f).toFloat(); setStroke(dp(1f), 0xFFF2C5D8.toInt())
            }
        }
        root.addView(bubble, FrameLayout.LayoutParams(dp(184f), dp(48f)))
        val tail = TextView(this).apply { text = "▼"; textSize = 10f; gravity = Gravity.CENTER; setTextColor(0xFFF2C5D8.toInt()) }
        root.addView(tail, FrameLayout.LayoutParams(dp(18f), dp(12f), Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL))
        val width = dp(184f); val height = dp(60f); val screen = resources.displayMetrics
        val x = (role.x + role.width / 2 - width / 2).coerceIn(0, (screen.widthPixels - width).coerceAtLeast(0))
        val y = (role.y - height - dp(4f)).coerceAtLeast(0)
        val lp = WindowManager.LayoutParams(width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT)
            .apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }
        runCatching { wm.addView(root, lp); speechView = root }
        speechHideTask = Runnable { speechView?.let { runCatching { wm.removeView(it) } }; speechView = null; speechHideTask = null }
            .also { main.postDelayed(it, 3200L) }
    }
    private fun showRecallOrb() {
        if (recallOrb != null || !Settings.canDrawOverlays(this)) return
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val orb = TextView(this).apply {
            text = "♡"; gravity = Gravity.CENTER; textSize = 25f
            setTextColor(0xFFD77DA5.toInt())
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.OVAL
                setColor(0x66FFBFD8.toInt()); setStroke(dp(1f), 0x99F4BFD4.toInt())
            }
            elevation = dp(6f).toFloat()
            var downX = 0f; var downY = 0f
            var longTask: Runnable? = null
            setOnTouchListener { _, event ->
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        downX = event.rawX; downY = event.rawY
                        longTask = Runnable {
                            val config = readConfig().put("collapsed", false)
                            saveConfig(config)
                            recallOrb?.let { runCatching { wm.removeView(it) } }
                            recallOrb = null
                            showPets()
                        }.also { main.postDelayed(it, 650L) }
                        true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        if (abs(event.rawX - downX) + abs(event.rawY - downY) > dp(8f)) {
                            longTask?.let(main::removeCallbacks); longTask = null
                        }
                        true
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        longTask?.let(main::removeCallbacks); longTask = null
                        true
                    }
                    else -> true
                }
            }
        }
        val lp = WindowManager.LayoutParams(dp(46f), dp(46f), WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT).apply {
            gravity = Gravity.TOP or Gravity.START
            x = prefs.getInt("orb_x", dp(12f)).coerceIn(0, (resources.displayMetrics.widthPixels - dp(46f)).coerceAtLeast(0))
            y = prefs.getInt("orb_y", resources.displayMetrics.heightPixels - dp(220f))
        }
        runCatching { wm.addView(orb, lp); recallOrb = orb }
    }

    private fun showRecallOrb() {
        if (recallOrb != null || !Settings.canDrawOverlays(this)) return
        val orb = TextView(this).apply {
            text = "♡"; gravity = Gravity.CENTER; textSize = 25f
            setTextColor(0xFFD77DA5.toInt())
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.OVAL
                setColor(0x66FFBFD8.toInt()); setStroke(dp(1f), 0x99F4BFD4.toInt())
            }
            elevation = dp(6f).toFloat()
            var downX = 0f; var downY = 0f
            var task: Runnable? = null
            setOnTouchListener { _, event ->
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        downX = event.rawX; downY = event.rawY
                        task = Runnable {
                            val config = readConfig().put("collapsed", false)
                            saveConfig(config)
                            recallOrb?.let { runCatching { wm.removeView(it) } }
                            recallOrb = null
                            showPets()
                        }.also { main.postDelayed(it, 650L) }
                        true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        if (abs(event.rawX - downX) + abs(event.rawY - downY) > dp(8f)) { task?.let(main::removeCallbacks); task = null }
                        true
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> { task?.let(main::removeCallbacks); task = null; true }
                    else -> true
                }
            }
        }
        val lp = WindowManager.LayoutParams(dp(46f), dp(46f), WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT)
            .apply { gravity = Gravity.TOP or Gravity.START; x = dp(12f); y = resources.displayMetrics.heightPixels - dp(220f) }
        runCatching { wm.addView(orb, lp); recallOrb = orb }
    }
    private fun showPets() {
        if (userView != null || roleView != null || !Settings.canDrawOverlays(this)) return
        val config = readConfig()
        if (config.optBoolean("collapsed", false)) { showRecallOrb(); return }
        scale = config.optDouble("scale", 1.0).toFloat().coerceIn(.75f, 1.35f)
        opacity = config.optDouble("opacity", 1.0).toFloat().coerceIn(.35f, 1f)
        val phase = config.optString("phase", "idle")
        val interacting = phase in setOf("approach", "interaction", "holding", "resisting")
        val metrics = resources.displayMetrics
        val width = metrics.widthPixels; val height = metrics.heightPixels
        val petWidth = dp(92f * scale); val petHeight = dp(92f * scale)
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val userX: Int; val roleX: Int; val userY: Int; val roleY: Int
        if (interacting) {
            val center = width / 2
            roleX = (center - petWidth + dp(2f)).coerceAtLeast(0)
            userX = (center - dp(2f)).coerceAtMost(width - petWidth)
            userY = if (config.optString("interactionPosition", "auto") == "bottom") (height - petHeight - dp(20f)).coerceAtLeast(0) else dp(22f)
            roleY = userY
        } else {
            // Default order: role on the left, user on the right. Persisted manual
            // positions take precedence, so a central placement is never pulled away.
            roleX = prefs.getInt("role_x", dp(10f)).coerceIn(0, (width - petWidth).coerceAtLeast(0))
            userX = prefs.getInt("user_x", (width - petWidth - dp(10f)).coerceAtLeast(0)).coerceIn(0, (width - petWidth).coerceAtLeast(0))
            roleY = prefs.getInt("role_y", prefs.getInt("idle_y", (height - petHeight - dp(22f)).coerceAtLeast(0))).coerceIn(0, (height - petHeight).coerceAtLeast(0))
            userY = prefs.getInt("user_y", roleY).coerceIn(0, (height - petHeight).coerceAtLeast(0))
        }
        val roleLp = createParams(petWidth, petHeight, roleX, roleY); roleParams = roleLp
        roleView = createPetView("role", config.optString("roleMood", "neutral"), "", config.optString("roleAvatarData", ""), config.optJSONObject("roleAppearance") ?: JSONObject(), phase, config.optString("action", "")).also { view ->
            runCatching { wm.addView(view, roleLp) }.onFailure { roleView = null }
        }
        val userLp = createParams(petWidth, petHeight, userX, userY); userParams = userLp
        userView = createPetView("user", config.optString("userMood", "neutral"), "", config.optString("userAvatarData", ""), config.optJSONObject("userAppearance") ?: JSONObject(), phase, config.optString("action", "")).also { view ->
            runCatching { wm.addView(view, userLp) }.onFailure { userView = null }
        }
    }
    private fun createParams(width: Int, height: Int, x: Int, y: Int) = WindowManager.LayoutParams(
        width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }

    private fun createPetView(who: String, mood: String, label: String, avatarData: String, appearance: JSONObject, phase: String, action: String) = PetAvatarView(this, who, mood, label, avatarData, appearance, opacity, phase, action).apply {
        setOnTouchListener { target, event -> handleTouch(target, event, who); true }
    }

    private fun handleTouch(target: View, event: MotionEvent, who: String) {
        val lp = if (who == "user") userParams ?: return else roleParams ?: return
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                dragOwner = who; dragStartX = event.rawX; dragStartY = event.rawY
                dragOriginX = lp.x; dragOriginY = lp.y
                wasHolding = readConfig().optString("phase") == "holding"
                longPressed = false
                longPressTask = Runnable { if (dragOwner == who) { longPressed = true; showMenu(who) } }.also { main.postDelayed(it, 520L) }
            }
            MotionEvent.ACTION_MOVE -> {
                if (dragOwner != who) return
                val dx = event.rawX - dragStartX; val dy = event.rawY - dragStartY
                if (abs(dx) + abs(dy) > dp(6f)) longPressTask?.let(main::removeCallbacks)
                if (abs(dx) + abs(dy) <= dp(6f) || longPressed) return
                val config = readConfig()
                if (wasHolding) {
                    // Rubber-band resistance: displacement grows sub-linearly and
                    // the threshold is intentionally high so a casual drag rebounds.
                    val sign = if (who == "user") 1f else -1f
                    val outward = max(0f, dx * sign)
                    val resistanceLimit = dp(118f).toFloat()
                    val resisted = resistanceLimit * (1f - kotlin.math.exp(-outward / resistanceLimit))
                    lp.x = (dragOriginX + resisted * sign).roundToInt()
                    lp.y = (dragOriginY + dy * .35f).roundToInt().coerceAtLeast(0)
                    val other = if (who == "user") roleView else userView
                    other?.animate()?.rotation(if (outward > dp(12f)) if (who == "user") -7f else 7f else 0f)?.setDuration(90L)?.start()
                    config.put("phase", "resisting"); saveConfig(config)
                } else {
                    lp.x = (dragOriginX + dx).roundToInt().coerceIn(0, (resources.displayMetrics.widthPixels - target.width).coerceAtLeast(0))
                    lp.y = (dragOriginY + dy).roundToInt().coerceAtLeast(0)
                }
                runCatching { wm.updateViewLayout(target, lp) }
                if (!wasHolding) detectContact()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                longPressTask?.let(main::removeCallbacks); longPressTask = null
                if (dragOwner != who) return
                val dx = event.rawX - dragStartX
                if (!longPressed && (abs(dx) > dp(6f) || abs(event.rawY - dragStartY) > dp(6f))) {
                    if (wasHolding) {
                        val sign = if (who == "user") 1f else -1f
                        val outward = max(0f, dx * sign)
                        if (outward >= dp(150f)) {
                            val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
                            val role = roleView; val user = userView
                            val roleLp = roleParams; val userLp = userParams
                            if (role != null && roleLp != null) animateWindowTo(role, roleLp, prefs.getInt("role_x", dp(10f)), prefs.getInt("role_y", roleLp.y))
                            if (user != null && userLp != null) animateWindowTo(user, userLp, prefs.getInt("user_x", resources.displayMetrics.widthPixels - user.width - dp(10f)), prefs.getInt("user_y", userLp.y))
                            val config = readConfig().put("phase", "idle").put("action", JSONObject.NULL).put("roleMood", "sad")
                            saveConfig(config); emitEvent("native", "separate")
                            main.postDelayed({ rebuildPets() }, 260L)
                        } else {
                            readConfig().put("phase", "holding").put("action", "hand").also(::saveConfig)
                            animateWindowTo(target, lp, dragOriginX, dragOriginY)
                            val partner = if (who == "user") roleView else userView
                            partner?.animate()?.rotation(0f)?.setDuration(180L)?.start()
                        }
                    } else {
                        // Only snap when the release point is already near an edge.
                        // A release in the middle is preserved exactly as dragged.
                        val screenWidth = resources.displayMetrics.widthPixels
                        val edgeZone = dp(26f)
                        val maxX = (screenWidth - target.width).coerceAtLeast(0)
                        val snappedX = when {
                            lp.x <= edgeZone -> 0
                            maxX - lp.x <= edgeZone -> maxX
                            else -> lp.x
                        }
                        val releaseY = lp.y.coerceIn(0, (resources.displayMetrics.heightPixels - target.height).coerceAtLeast(0))
                        val key = if (who == "user") "user_x" else "role_x"
                        val yKey = if (who == "user") "user_y" else "role_y"
                        animateWindowTo(target, lp, snappedX, releaseY)
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt(key, snappedX).putInt(yKey, releaseY).apply()
                        detectContact()
                    }
                } else if (!longPressed) {
                    if (who == "role") {
                        showRoleSpeechBubble()
                        emitEvent("native", "tap")
                    } else {
                        val intent = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        runCatching { startActivity(intent) }
                    }
                }
                dragOwner = null
            }
        }
    }

    private fun animateWindowTo(view: View, params: WindowManager.LayoutParams, targetX: Int, targetY: Int) {
        val fromX = params.x; val fromY = params.y
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 210L
            interpolator = android.view.animation.OvershootInterpolator(0.72f)
            addUpdateListener { animator ->
                val t = animator.animatedValue as Float
                params.x = (fromX + (targetX - fromX) * t).roundToInt()
                params.y = (fromY + (targetY - fromY) * t).roundToInt()
                runCatching { wm.updateViewLayout(view, params) }
            }
            start()
        }
    }

    private fun animatePetsTogether() {
        val user = userParams; val role = roleParams
        val userWindow = userView; val roleWindow = roleView
        if (user == null || role == null || userWindow == null || roleWindow == null) { rebuildPets(); return }
        val screen = resources.displayMetrics
        val targetRoleX = (screen.widthPixels / 2 - role.width + dp(2f)).coerceAtLeast(0)
        val targetUserX = (screen.widthPixels / 2 - dp(2f)).coerceAtMost(screen.widthPixels - user.width)
        val config = readConfig()
        val targetY = if (config.optString("interactionPosition", "auto") == "bottom")
            (screen.heightPixels - user.height - dp(20f)).coerceAtLeast(0) else dp(22f)
        val startRoleX = role.x; val startUserX = user.x
        val startRoleY = role.y; val startUserY = user.y
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 460L
            interpolator = DecelerateInterpolator(1.35f)
            addUpdateListener { animator ->
                val t = animator.animatedValue as Float
                role.x = (startRoleX + (targetRoleX - startRoleX) * t).roundToInt()
                user.x = (startUserX + (targetUserX - startUserX) * t).roundToInt()
                role.y = (startRoleY + (targetY - startRoleY) * t).roundToInt()
                user.y = (startUserY + (targetY - startUserY) * t).roundToInt()
                runCatching { wm.updateViewLayout(roleWindow, role) }
                runCatching { wm.updateViewLayout(userWindow, user) }
                val squash = 1f + kotlin.math.sin(t * Math.PI).toFloat() * .08f
                roleWindow.scaleX = squash; userWindow.scaleX = squash
            }
            start()
        }
    }

    private fun detectContact() {
        val u = userParams ?: return; val r = roleParams ?: return
        val gap = abs((u.x + u.width / 2) - (r.x + r.width / 2))
        if (gap <= dp(86f)) {
            val config = readConfig()
            if (config.optString("phase") !in setOf("holding", "interaction")) {
                config.put("phase", "holding").put("action", "hand")
                saveConfig(config); emitEvent("native", "hand"); animatePetsTogether()
            }
        }
    }

    private fun showMenu(who: String) {
        menuView?.let { runCatching { wm.removeView(it) } }; menuView = null
        val lpPet = if (who == "role") roleParams ?: return else userParams ?: return
        val root = FrameLayout(this)
        val isApology = who == "user" && readConfig().optString("phase") == "apology"
        val actions = when {
            who == "role" -> listOf(
                Triple("🫱", "牵手", "hand"), Triple("💋", "亲亲", "kiss"), Triple("🤗", "抱抱", "hug"),
                Triple("🫳", "摸头", "pat"), Triple("👊", "爆锤", "bonk"), Triple("👎", "谴责", "scold"),
            ) + if (readConfig().optBoolean("collapseActionEnabled", true)) listOf(Triple("♡", "收起桌宠", "collapse")) else emptyList() + if (readConfig().optBoolean("collapseActionEnabled", true)) listOf(Triple("♡", "收起桌宠", "collapse")) else emptyList()
            isApology -> listOf(Triple("💗", "接受和好", "accept"), Triple("⏳", "再等等", "wait"))
            else -> listOf(
                Triple("٩(ˊᗜˋ*)و", "开心", "happy"), Triple("｡•́︿•̀｡", "难过", "sad"),
                Triple("ಠ益ಠ", "生气", "angry"), Triple("⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄", "害羞", "shy"),
                Triple("－_－", "疲惫", "tired"), Triple("•ᴗ•", "平静", "neutral"),
            )
        }
        val width = dp(160f); val height = dp(154f)
        val inwardRight = who == "role"
        val screen = resources.displayMetrics
        val petCenterX = lpPet.x + lpPet.width / 2
        val x = if (inwardRight) petCenterX.coerceIn(0, (screen.widthPixels - width).coerceAtLeast(0))
            else (petCenterX - width).coerceIn(0, (screen.widthPixels - width).coerceAtLeast(0))
        val y = (lpPet.y + lpPet.height / 2 - height / 2).coerceIn(0, (screen.heightPixels - height).coerceAtLeast(0))
        actions.forEachIndexed { index, item ->
            val button = TextView(this).apply {
                text = "${item.first}\n${item.second}"; gravity = Gravity.CENTER; textSize = 9f
                setTextColor(Color.rgb(81, 68, 95))
                background = android.graphics.drawable.GradientDrawable().apply {
                    setColor(0xF8FFFFFF.toInt()); cornerRadius = dp(16f).toFloat(); setStroke(dp(1f), 0x55C7A9C9)
                }
                elevation = dp(5f).toFloat()
                setOnClickListener { applyChoice(who, item.third); menuView?.let { runCatching { wm.removeView(it) } }; menuView = null }
            }
            val count = actions.size
            val angle = when {
                count == 1 -> Math.PI / 2
                count == 2 -> -.45 + index * .9
                else -> -Math.PI / 2 + Math.PI * index / (count - 1)
            }
            val direction = if (inwardRight) 1f else -1f
            val anchorX = if (inwardRight) 0f else width.toFloat()
            val cx = anchorX + direction * dp(78f) * kotlin.math.cos(angle).toFloat()
            val cy = height / 2f + dp(55f) * kotlin.math.sin(angle).toFloat()
            val params = FrameLayout.LayoutParams(dp(48f), dp(48f), Gravity.TOP or Gravity.START)
            params.leftMargin = (cx - dp(24f)).roundToInt().coerceIn(0, width - dp(48f))
            params.topMargin = (cy - dp(24f)).roundToInt().coerceIn(0, height - dp(48f))
            root.addView(button, params)
        }
        val lp = WindowManager.LayoutParams(width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT)
            .apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }
        runCatching { wm.addView(root, lp); menuView = root }
    }

    private fun applyChoice(who: String, choice: String) {
        val config = readConfig()
        if (who == "role" && choice == "collapse") {
            config.put("collapsed", true)
            saveConfig(config)
            removePets()
            showRecallOrb()
            return
        }
        if (who == "user") {
            when (choice) {
                "accept" -> config.put("phase", "holding").put("action", "hand").put("roleMood", "happy")
                    .put("userMood", "shy").put("showApology", false)
                    .put("affection", (config.optInt("affection", 50) + 3).coerceAtMost(100))
                "wait" -> config.put("phase", "idle").put("action", JSONObject.NULL).put("showApology", false)
                else -> {
                    config.put("userMood", choice)
                    if (choice == "angry") config.put("phase", "apology").put("roleMood", "sad")
                }
            }
        } else {
            config.put("action", choice)
            when (choice) {
                "hand", "kiss", "hug", "pat" -> config.put("phase", "approach")
                "bonk", "scold" -> config.put("phase", "approach")
            }
            if (choice in setOf("hand", "kiss", "hug", "pat")) {
                config.put("roleMood", if (choice == "kiss") "shy" else "happy")
                config.put("affection", (config.optInt("affection", 50) + if (choice == "hand" || choice == "pat") 2 else 3).coerceAtMost(100))
            } else if (choice == "bonk" || choice == "scold") {
                config.put("userMood", "angry").put("roleMood", "sad")
                config.put("affection", (config.optInt("affection", 50) - if (choice == "bonk") 5 else 3).coerceAtLeast(0))
            }
        }
        saveConfig(config)
        if (who == "role" && choice in setOf("hand", "kiss", "hug", "pat", "bonk", "scold")) animatePetsTogether() else rebuildPets()
        emitEvent(who, choice)
        if (who == "role" && choice in setOf("hand", "kiss", "hug", "pat")) {
            main.postDelayed({
                val next = readConfig()
                if (next.optString("phase") == "approach") {
                    if (choice == "hand") next.put("phase", "holding").put("action", "hand")
                    else next.put("phase", "interaction")
                    saveConfig(next); rebuildPets()
                }
            }, if (choice == "hand") 560L else 450L)
            if (choice != "hand") {
                main.postDelayed({
                    val next = readConfig()
                    if (next.optString("phase") == "interaction") { next.put("phase", "holding").put("action", "hand"); saveConfig(next); rebuildPets() }
                }, 1500L)
            }
        }
        if (who == "role" && choice in setOf("bonk", "scold")) {
            main.postDelayed({
                val next = readConfig()
                if (next.optString("phase") == "approach") { next.put("phase", "argument"); saveConfig(next); rebuildPets() }
            }, 450L)
            main.postDelayed({
                val next = readConfig()
                if (next.optString("phase") == "argument") { next.put("phase", "apology").put("action", "makeup"); saveConfig(next); rebuildPets() }
            }, 2300L)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "桌宠后台运行", NotificationManager.IMPORTANCE_MIN).apply {
                description = "桌宠开启时维持 Float Phone 后台服务与系统悬浮窗"; setShowBadge(false)
            })
    }
    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 7313, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Float Phone 桌宠运行中").setContentText("后台服务已启动，两个桌宠会保持显示")
            .setOngoing(true).setContentIntent(open).setPriority(NotificationCompat.PRIORITY_MIN).build()
    }
}

/**
 * Procedural native pet animator. It animates the entire uploaded character silhouette
 * (not a cropped static thumbnail) and layers squash/stretch, anticipation, recoil,
 * limb gestures, expression marks and soft contact effects over the bitmap.
 */
private class PetAvatarView(
    context: Context,
    private val who: String,
    private var mood: String,
    private val label: String,
    avatarData: String,
    private val appearance: JSONObject,
    private val opacity: Float,
    private val petPhase: String,
    private val action: String,
) : View(context) {
    private val density = resources.displayMetrics.density
    private val avatar: Bitmap? = runCatching {
        val encoded = avatarData.substringAfter(",", avatarData)
        if (encoded.isBlank()) null else {
            val bytes = Base64.decode(encoded, Base64.DEFAULT)
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            var sample = 1
            while (bounds.outWidth / sample > 512 || bounds.outHeight / sample > 512) sample *= 2
            val options = BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        }
    }.getOrNull()
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    // Matches the uploaded line-art palette; only used for the extra reaching arm.
    private val bodyColor = Color.rgb(246, 238, 225)
    private val skinColor = Color.rgb(247, 217, 196)
    private val accentColor = if (who == "role") Color.rgb(145, 112, 184) else Color.rgb(211, 126, 151)
    private val startedAt = android.os.SystemClock.uptimeMillis()
    private var frame = 0
    private val animator = object : Runnable {
        override fun run() {
            frame++
            invalidate()
            // Idle is deliberately cheaper; interactions get smoother 30fps motion.
            postDelayed(this, if (petPhase == "idle") 72L else 32L)
        }
    }

    init {
        post(animator)
        contentDescription = label
        isClickable = true
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(animator)
        super.onDetachedFromWindow()
    }

    private fun text(canvas: Canvas, value: String, x: Float, y: Float, size: Float, color: Int, alpha: Int = 255) {
        paint.reset()
        paint.isAntiAlias = true
        paint.color = color
        paint.alpha = (alpha * opacity).roundToInt().coerceIn(0, 255)
        paint.textAlign = Paint.Align.CENTER
        paint.textSize = size
        paint.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        canvas.drawText(value, x, y, paint)
    }

    private fun drawHeart(canvas: Canvas, x: Float, y: Float, size: Float, alpha: Int) {
        text(canvas, "♥", x, y, size, 0xFFE88EAE.toInt(), alpha)
    }

    private fun color(key: String, fallback: Int): Int = runCatching {
        Color.parseColor(appearance.optString(key, ""))
    }.getOrDefault(fallback)

    /** Big-head, tiny-body native chibi renderer. Face parts are drawn independently. */
    private fun drawChibi(canvas: Canvas, cx: Float, cy: Float, w: Float, h: Float, elapsed: Float, armLift: Float, blush: Boolean) {
        val skin = color("skinColor", skinColor)
        val hair = color("hairColor", accentColor)
        val outfit = color("topColor", bodyColor)
        val pants = color("bottomColor", 0xFF596783.toInt())
        val eyes = color("eyeColor", 0xFF493B38.toInt())
        val shoes = color("shoeColor", 0xFFF5EEE5.toInt())
        val bodyStyle = appearance.optString("body", "soft")
        val bottomStyle = appearance.optString("bottom", "pants")
        val shoeStyle = appearance.optString("shoes", "sneakers")
        val topStyle = appearance.optString("top", "hoodie")
        val hairStyle = appearance.optString("hair", "short")
        val accessory = appearance.optString("accessory", "none")
        val eyeStyle = appearance.optString("eye", "round")
        val bodySave = canvas.save()
        // Small body occupies only the lower quarter of the square avatar.
        paint.reset(); paint.isAntiAlias = true; paint.color = outfit
        val torsoLeft = if (bodyStyle == "slim") .42f else if (bodyStyle == "round") .36f else .39f
        val torsoRight = if (bodyStyle == "slim") .58f else if (bodyStyle == "round") .64f else .61f
        canvas.drawRoundRect(RectF(w * torsoLeft, h * .69f, w * torsoRight, h * .91f), w * if (bodyStyle == "round") .13f else .10f, w * .10f, paint)
        if (topStyle in setOf("hoodie","jacket","sports","cardigan")) {
            paint.style = Paint.Style.STROKE; paint.strokeWidth = 1.4f * density; paint.color = 0x99FFFFFF.toInt()
            canvas.drawArc(RectF(w * .42f, h * .67f, w * .58f, h * .78f), 180f, 180f, false, paint)
        }
        if (topStyle == "suit" || topStyle == "shirt" || topStyle == "uniform" || topStyle == "vest") {
            paint.style = Paint.Style.STROKE; paint.strokeWidth = 1.1f * density; paint.color = 0xCCFFFFFF.toInt()
            canvas.drawLine(w * .46f, h * .70f, w * .50f, h * .77f, paint)
            canvas.drawLine(w * .54f, h * .70f, w * .50f, h * .77f, paint)
            canvas.drawLine(w * .50f, h * .77f, w * .50f, h * .89f, paint)
            paint.style = Paint.Style.FILL
        }
        if (bottomStyle == "skirt" || topStyle == "dress") {
            paint.color = if (topStyle == "dress") outfit else pants
            val skirt = Path().apply {
                moveTo(w * .39f, h * .84f); quadTo(w * .50f, h * .88f, w * .61f, h * .84f)
                lineTo(w * .69f, h * .95f); quadTo(w * .50f, h * .98f, w * .31f, h * .95f); close()
            }
            canvas.drawPath(skirt, paint)
        } else {
            paint.color = pants
            val legTop = if (bottomStyle == "shorts") .86f else .86f
            val legBottom = if (bottomStyle == "shorts") .91f else .95f
            canvas.drawRoundRect(RectF(w * .40f, h * legTop, w * .49f, h * legBottom), w * .035f, w * .035f, paint)
            canvas.drawRoundRect(RectF(w * .51f, h * legTop, w * .60f, h * legBottom), w * .035f, w * .035f, paint)
        }
        paint.color = shoes
        val shoeTop = if (shoeStyle == "boots") .89f else .93f
        canvas.drawRoundRect(RectF(w * .37f, h * shoeTop, w * .49f, h * .975f), w * .025f, w * .025f, paint)
        canvas.drawRoundRect(RectF(w * .51f, h * shoeTop, w * .63f, h * .975f), w * .025f, w * .025f, paint)
        if (shoeStyle == "maryjane" || shoeStyle == "loafers") {
            paint.color = 0x8849352F.toInt(); paint.strokeWidth = 1f * density; paint.style = Paint.Style.STROKE
            canvas.drawLine(w * .40f, h * .94f, w * .46f, h * .94f, paint)
            canvas.drawLine(w * .54f, h * .94f, w * .60f, h * .94f, paint)
            paint.style = Paint.Style.FILL
        }
        paint.color = skin
        paint.strokeWidth = 4.5f * density; paint.strokeCap = Paint.Cap.ROUND; paint.style = Paint.Style.STROKE
        canvas.drawLine(w * .40f, h * .74f, w * (.33f - .04f * armLift), h * (.83f - .10f * armLift), paint)
        canvas.drawLine(w * .60f, h * .74f, w * (.67f + .04f * armLift), h * (.83f - .10f * armLift), paint)
        paint.style = Paint.Style.FILL
        canvas.restoreToCount(bodySave)

        // Head has its own transform: tilt/anticipation no longer rotates the whole character.
        val headSave = canvas.save()
        val tilt = when (petPhase) {
            "apology" -> if (who == "role") 9f else -4f
            "interaction" -> if (action == "kiss") -6f else 0f
            "holding" -> if (who == "role") -2.5f else 2.5f
            "resisting" -> if (who == "role") -10f else 10f
            else -> kotlin.math.sin(elapsed * 1.4f) * 1.2f
        }
        canvas.rotate(tilt, cx, h * .42f)
        paint.reset(); paint.isAntiAlias = true; paint.color = hair
        when {
            hairStyle in setOf("long","wavy-long","wolf","hime","braids") -> {
                canvas.drawRoundRect(RectF(w * .12f, h * .25f, w * .29f, h * .84f), w * .08f, w * .08f, paint)
                canvas.drawRoundRect(RectF(w * .71f, h * .25f, w * .88f, h * .84f), w * .08f, w * .08f, paint)
                if (hairStyle == "wavy-long" || hairStyle == "wolf") {
                    canvas.drawCircle(w * .16f, h * .78f, w * .07f, paint)
                    canvas.drawCircle(w * .84f, h * .78f, w * .07f, paint)
                }
            }
            hairStyle == "twin" -> {
                canvas.drawCircle(w * .13f, h * .35f, w * .105f, paint)
                canvas.drawCircle(w * .87f, h * .35f, w * .105f, paint)
            }
            hairStyle == "high-ponytail" -> {
                canvas.drawOval(RectF(w * .65f, h * .02f, w * .94f, h * .32f), paint)
                canvas.drawCircle(w * .78f, h * .22f, w * .10f, paint)
            }
            hairStyle == "low-ponytail" -> canvas.drawOval(RectF(w * .72f, h * .35f, w * .96f, h * .67f), paint)
            hairStyle == "bun" -> canvas.drawCircle(w * .72f, h * .10f, w * .13f, paint)
            hairStyle == "curly" -> {
                for (i in 0..8) canvas.drawCircle(w * (.17f + i * .082f), h * .20f + if (i % 2 == 0) -w * .035f else 0f, w * .10f, paint)
            }
            hairStyle == "braids" -> {
                for (i in 0..3) {
                    canvas.drawCircle(w * .18f, h * (.52f + i * .09f), w * .055f, paint)
                    canvas.drawCircle(w * .82f, h * (.52f + i * .09f), w * .055f, paint)
                }
            }
        }
        // Oversized rounded face.
        paint.color = skin
        canvas.drawOval(RectF(w * .15f, h * .12f, w * .85f, h * .77f), paint)
        // Hair cap and separated fringe silhouette.
        paint.color = hair
        canvas.drawOval(RectF(w * .13f, h * .07f, w * .87f, h * .43f), paint)
        val fringe = Path().apply {
            when (hairStyle) {
                "american-spike" -> {
                    moveTo(w * .15f, h * .37f); lineTo(w * .22f, h * .19f); lineTo(w * .31f, h * .29f)
                    lineTo(w * .39f, h * .08f); lineTo(w * .47f, h * .27f); lineTo(w * .56f, h * .10f)
                    lineTo(w * .62f, h * .29f); lineTo(w * .77f, h * .16f); lineTo(w * .73f, h * .34f)
                    lineTo(w * .86f, h * .23f); lineTo(w * .84f, h * .39f)
                    quadTo(w * .68f, h * .30f, w * .58f, h * .39f); lineTo(w * .48f, h * .31f)
                    lineTo(w * .37f, h * .40f); lineTo(w * .27f, h * .33f); close()
                }
                "side-part" -> {
                    moveTo(w * .15f, h * .37f); quadTo(w * .18f, h * .08f, w * .52f, h * .09f)
                    quadTo(w * .79f, h * .08f, w * .86f, h * .37f); quadTo(w * .66f, h * .32f, w * .58f, h * .18f)
                    quadTo(w * .49f, h * .37f, w * .15f, h * .41f); close()
                }
                "curtain" -> {
                    moveTo(w * .15f, h * .37f); quadTo(w * .19f, h * .08f, w * .50f, h * .09f)
                    quadTo(w * .81f, h * .08f, w * .85f, h * .37f); quadTo(w * .70f, h * .31f, w * .58f, h * .34f)
                    quadTo(w * .54f, h * .49f, w * .50f, h * .48f); quadTo(w * .46f, h * .35f, w * .41f, h * .34f)
                    quadTo(w * .27f, h * .31f, w * .15f, h * .41f); close()
                }
                "comma" -> {
                    moveTo(w * .16f, h * .38f); quadTo(w * .18f, h * .09f, w * .51f, h * .09f)
                    quadTo(w * .83f, h * .10f, w * .85f, h * .39f); quadTo(w * .72f, h * .29f, w * .64f, h * .34f)
                    quadTo(w * .62f, h * .48f, w * .49f, h * .46f); quadTo(w * .61f, h * .34f, w * .50f, h * .28f)
                    quadTo(w * .32f, h * .23f, w * .16f, h * .42f); close()
                }
                "textured-crop", "micro-fringe" -> {
                    moveTo(w * .16f, h * .38f); quadTo(w * .20f, h * .09f, w * .50f, h * .09f)
                    quadTo(w * .81f, h * .09f, w * .85f, h * .38f); quadTo(w * .74f, h * .29f, w * .65f, h * .36f)
                    lineTo(w * .57f, h * .28f); lineTo(w * .50f, h * .36f); lineTo(w * .42f, h * .28f)
                    lineTo(w * .34f, h * .37f); quadTo(w * .25f, h * .30f, w * .16f, h * .41f); close()
                }
                else -> {
                    moveTo(w * .16f, h * .34f); quadTo(w * .25f, h * .13f, w * .43f, h * .25f)
                    quadTo(w * .51f, h * .13f, w * .62f, h * .25f); quadTo(w * .76f, h * .16f, w * .84f, h * .36f)
                    quadTo(w * .68f, h * .29f, w * .58f, h * .37f); quadTo(w * .44f, h * .29f, w * .33f, h * .38f)
                    close()
                }
            }
        }
        canvas.drawPath(fringe, paint)
        if (hairStyle in setOf("bob","short-bob","hime")) {
            canvas.drawRoundRect(RectF(w * .14f, h * .32f, w * .25f, h * .63f), w * .06f, w * .06f, paint)
            canvas.drawRoundRect(RectF(w * .75f, h * .32f, w * .86f, h * .63f), w * .06f, w * .06f, paint)
        }
        // Brows.
        paint.reset(); paint.isAntiAlias = true; paint.color = hair; paint.style = Paint.Style.STROKE
        paint.strokeWidth = 1.8f * density; paint.strokeCap = Paint.Cap.ROUND
        val angry = mood == "angry"; val sad = mood == "sad" || mood == "hurt"
        val browY = h * .355f
        if (angry) {
            canvas.drawLine(w * .30f, browY, w * .43f, browY + w * .035f, paint)
            canvas.drawLine(w * .57f, browY + w * .035f, w * .70f, browY, paint)
        } else {
            canvas.drawLine(w * .30f, browY + if (sad) w * .025f else 0f, w * .43f, browY, paint)
            canvas.drawLine(w * .57f, browY, w * .70f, browY + if (sad) w * .025f else 0f, paint)
        }
        // Iris, pupil and catchlights.
        paint.style = Paint.Style.FILL
        val blink = mood == "tired" || mood == "sad" || petPhase == "apology" || (elapsed % 4.1f) > 3.96f
        for (x in listOf(w * .37f, w * .63f)) {
            if (blink) {
                paint.color = eyes; paint.style = Paint.Style.STROKE; paint.strokeWidth = 2f * density
                canvas.drawArc(RectF(x - w * .065f, h * .39f, x + w * .065f, h * .48f), 10f, 160f, false, paint)
                paint.style = Paint.Style.FILL
            } else {
                paint.color = Color.WHITE
                canvas.drawOval(RectF(x - w * .065f, h * .385f, x + w * .065f, h * .51f), paint)
                paint.color = eyes
                val irisW = if (eyeStyle == "cat" || eyeStyle == "phoenix") w * .035f else w * .045f
                val irisTop = if (eyeStyle == "sleepy") h * .425f else h * .405f
                canvas.drawOval(RectF(x - irisW, irisTop, x + irisW, h * .50f), paint)
                paint.color = 0xFF211D25.toInt()
                canvas.drawOval(RectF(x - w * .018f, h * .415f, x + w * .018f, h * .49f), paint)
                paint.color = Color.WHITE
                canvas.drawCircle(x - w * .018f, h * .42f, w * .018f, paint)
                if (eyeStyle == "sparkle") canvas.drawCircle(x + w * .025f, h * .46f, w * .012f, paint)
            }
        }
        // Cheeks and mouth.
        paint.color = 0x99EF929C.toInt()
        canvas.drawOval(RectF(w * .22f, h * .52f, w * .36f, h * .58f), paint)
        canvas.drawOval(RectF(w * .64f, h * .52f, w * .78f, h * .58f), paint)
        paint.color = 0xFFA85E67.toInt(); paint.style = Paint.Style.STROKE; paint.strokeWidth = 1.8f * density
        val mouth = Path().apply {
            when {
                angry -> { moveTo(w * .44f, h * .63f); lineTo(w * .56f, h * .61f) }
                sad -> { moveTo(w * .44f, h * .64f); quadTo(w * .50f, h * .57f, w * .56f, h * .64f) }
                mood == "happy" || mood == "shy" -> { moveTo(w * .43f, h * .60f); quadTo(w * .50f, h * .69f, w * .57f, h * .60f) }
                else -> { moveTo(w * .46f, h * .62f); quadTo(w * .50f, h * .66f, w * .54f, h * .62f) }
            }
        }
        canvas.drawPath(mouth, paint)
        if (accessory == "glasses") {
            paint.color = 0xFF49352F.toInt(); paint.style = Paint.Style.STROKE; paint.strokeWidth = 1.6f * density
            canvas.drawCircle(w * .37f, h * .45f, w * .095f, paint); canvas.drawCircle(w * .63f, h * .45f, w * .095f, paint)
            canvas.drawLine(w * .465f, h * .45f, w * .535f, h * .45f, paint)
        } else if (accessory == "hairpin") {
            paint.color = 0xFFF4C86A.toInt(); paint.strokeWidth = 3f * density
            canvas.drawLine(w * .67f, h * .22f, w * .77f, h * .25f, paint)
        } else if (accessory == "cap") {
            paint.color = outfit; paint.style = Paint.Style.FILL
            canvas.drawArc(RectF(w * .13f, h * .02f, w * .87f, h * .31f), 180f, 180f, true, paint)
        }
        canvas.restoreToCount(headSave)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return
        val elapsed = (android.os.SystemClock.uptimeMillis() - startedAt) / 1000f
        val wave = kotlin.math.sin(elapsed * 2.15f)
        val fast = kotlin.math.sin(elapsed * 10.5f)
        val facing = if (who == "role") 1f else -1f
        var dx = 0f
        var dy = wave * 1.8f * density
        var rotation = wave * 1.2f
        var sx = 1f + kotlin.math.sin(elapsed * 2.15f) * .012f
        var sy = 1f - kotlin.math.sin(elapsed * 2.15f) * .012f
        var armLift = 0f
        var blush = mood == "shy"
        var effect = ""

        when (petPhase) {
            "approach" -> {
                val p = (elapsed * 1.9f).coerceIn(0f, 1f)
                dx = facing * p * 5.5f * density
                rotation = -facing * (5f * (1f - p)) + wave
                sx = 1f + .055f * p
                sy = 1f - .035f * p
                armLift = p
            }
            "interaction" -> when (action) {
                "kiss" -> { dx = facing * (4f + wave * 1.5f) * density; dy -= 2f * density; rotation = -facing * 5f + wave * 2f; sx = 1.04f; sy = .97f; blush = true; effect = "hearts" }
                "hug" -> { dx = facing * 3f * density; sx = 1.09f + wave * .018f; sy = .94f - wave * .018f; armLift = 1f; effect = "hearts" }
                "pat" -> { dy += abs(fast) * 2.2f * density; rotation = wave * 2f; armLift = .9f; blush = true; effect = "sparkle" }
                "bonk", "scold" -> {
                    if (who == "role") { dx = -facing * abs(fast) * 7f * density; rotation = -facing * abs(fast) * 10f; sx = .92f; sy = 1.06f; effect = "impact" }
                    else { rotation = fast * 5f; effect = "anger" }
                }
                "makeup" -> { dy += abs(wave) * 3f * density; rotation = wave * 2f; effect = "hearts" }
            }
            "holding" -> {
                dx = facing * (2.2f + wave * 1.2f) * density
                rotation = -facing * (2f + wave * 1.5f)
                sx = 1.025f + wave * .012f
                sy = .98f - wave * .012f
                armLift = 1f
                if (action == "hand") effect = "hearts"
            }
            "resisting" -> {
                dx = facing * (5f + abs(wave) * 2f) * density
                rotation = -facing * (8f + abs(wave) * 5f)
                sx = .91f; sy = 1.08f; armLift = 1f
                effect = "strain"
            }
            "argument" -> {
                if (who == "user") { rotation = fast * 8f; sx = 1.035f; effect = "anger" }
                else { dx = -facing * (4f + abs(fast) * 3f) * density; rotation = -facing * 9f; sx = .93f; sy = 1.05f; effect = "impact" }
            }
            "apology" -> {
                if (who == "role") { dy += 7f * density + abs(wave) * 2f * density; rotation = facing * 3f; sx = 1.06f; sy = .82f; armLift = .45f; effect = "sweat" }
                else { rotation = -5f; effect = "anger" }
            }
        }
        if (mood == "angry") effect = if (effect.isEmpty()) "anger" else effect
        if (mood == "sad" || mood == "hurt") effect = if (effect.isEmpty()) "sweat" else effect

        val cx = w / 2f
        val cy = h * .48f
        val save = canvas.save()
        canvas.translate(cx + dx, cy + dy)
        canvas.rotate(rotation, 0f, h * .02f)
        canvas.scale(sx, sy, 0f, h * .02f)
        canvas.translate(-cx, -cy)

        // Ground shadow follows squash/stretch to make the character feel weighted.
        paint.reset(); paint.isAntiAlias = true; paint.color = 0x30000000; paint.alpha = (48 * opacity).roundToInt()
        canvas.drawOval(RectF(w * .20f, h * .84f, w * .80f, h * .92f), paint)

        if (avatar != null) {
            // Keep the whole square sprite visible and leave the bottom strip for the label.
            val spriteSide = minOf(w * .96f, h * .88f)
            val spriteLeft = (w - spriteSide) / 2f
            val spriteBottom = h * .90f
            val dst = RectF(spriteLeft, spriteBottom - spriteSide, spriteLeft + spriteSide, spriteBottom)
            paint.reset(); paint.isAntiAlias = true; paint.isFilterBitmap = true
            paint.alpha = (255 * opacity).roundToInt()
            canvas.drawBitmap(avatar, null, dst, paint)
            // The sprite already has resting arms; only draw the native reaching
            // arm during contact so idle has no duplicate arm.
            if (armLift > .05f) {
                paint.reset(); paint.isAntiAlias = true; paint.style = Paint.Style.STROKE
                paint.strokeCap = Paint.Cap.ROUND; paint.strokeWidth = 5.5f * density
                paint.color = bodyColor; paint.alpha = (235 * opacity).roundToInt()
                val shoulderX = cx + facing * w * .20f
                val handX = cx + facing * w * (.35f + .17f * armLift)
                val shoulderY = h * .59f
                val handY = h * (.70f - .13f * armLift)
                val armPath = Path().apply {
                    moveTo(shoulderX, shoulderY)
                    cubicTo(shoulderX + facing * w * .13f, shoulderY + 2f * density, handX - facing * w * .04f, handY, handX, handY)
                }
                canvas.drawPath(armPath, paint)
                paint.style = Paint.Style.FILL
                paint.color = skinColor
                canvas.drawCircle(handX, handY, 4.2f * density, paint)
            }
            // A soft cheek tint makes shy/kiss reactions readable even with uploaded art.
            if (blush) {
                paint.color = 0x88F18DA8.toInt()
                canvas.drawCircle(cx - w * .19f, h * .43f, 4.5f * density, paint)
                canvas.drawCircle(cx + w * .19f, h * .43f, 4.5f * density, paint)
            }
        } else {
            drawChibi(canvas, cx, cy, w, h, elapsed, armLift, blush)
        }
        canvas.restoreToCount(save)

        // Effects are intentionally outside the body transform so they float independently.
        val floatY = wave * 3.5f * density
        when (effect) {
            "hearts" -> {
                drawHeart(canvas, cx + facing * w * .30f, h * .17f - abs(wave) * 5f * density, 15f * density, 230)
                if (petPhase == "holding") drawHeart(canvas, cx - facing * w * .28f, h * .27f + floatY, 10f * density, 150)
            }
            "sparkle" -> {
                text(canvas, "✦", cx + facing * w * .31f, h * .20f + floatY, 16f * density, 0xFFFFD47D.toInt(), 235)
                text(canvas, "✧", cx - facing * w * .27f, h * .33f - floatY, 11f * density, 0xFFFFD47D.toInt(), 200)
            }
            "impact" -> {
                text(canvas, "✦", cx - facing * w * .27f, h * .20f, 19f * density, 0xFFFFC46B.toInt(), 235)
                text(canvas, "!", cx + facing * w * .30f, h * .16f, 17f * density, 0xFFE87878.toInt(), 255)
            }
            "anger" -> {
                text(canvas, "💢", cx + facing * w * .28f, h * .17f + floatY, 17f * density, 0xFFE87878.toInt(), 255)
            }
            "sweat" -> {
                text(canvas, "💧", cx + facing * w * .28f, h * .19f + floatY, 15f * density, 0xFF80B9E8.toInt(), 230)
            }
            "strain" -> {
                text(canvas, "〰", cx + facing * w * .29f, h * .20f + floatY, 18f * density, 0xFFE88EAE.toInt(), 230)
            }
        }


    }
}