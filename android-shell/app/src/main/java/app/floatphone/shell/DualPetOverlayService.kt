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
            val visualKeys = listOf("userLabel", "roleLabel", "scale", "opacity", "userMood", "roleMood", "affection", "phase", "action", "interactionPosition", "roleCharacterId", "roleAvatarData", "userAvatarData")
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
        menuView = null; userView = null; roleView = null; userParams = null; roleParams = null
    }

    private fun showPets() {
        if (userView != null || roleView != null || !Settings.canDrawOverlays(this)) return
        val config = readConfig()
        scale = config.optDouble("scale", 1.0).toFloat().coerceIn(.75f, 1.35f)
        opacity = config.optDouble("opacity", 1.0).toFloat().coerceIn(.35f, 1f)
        val phase = config.optString("phase", "idle")
        val interacting = phase in setOf("approach", "interaction", "holding", "resisting")
        val metrics = resources.displayMetrics
        val width = metrics.widthPixels; val height = metrics.heightPixels
        val petWidth = dp(76f * scale); val petHeight = dp(92f * scale)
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
        roleView = createPetView("role", config.optString("roleMood", "neutral"), config.optString("roleLabel", "TA"), config.optString("roleAvatarData", ""), phase, config.optString("action", "")).also { view ->
            runCatching { wm.addView(view, roleLp) }.onFailure { roleView = null }
        }
        val userLp = createParams(petWidth, petHeight, userX, userY); userParams = userLp
        userView = createPetView("user", config.optString("userMood", "neutral"), config.optString("userLabel", "我"), config.optString("userAvatarData", ""), phase, config.optString("action", "")).also { view ->
            runCatching { wm.addView(view, userLp) }.onFailure { userView = null }
        }
    }
    private fun createParams(width: Int, height: Int, x: Int, y: Int) = WindowManager.LayoutParams(
        width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }

    private fun createPetView(who: String, mood: String, label: String, avatarData: String, phase: String, action: String) = PetAvatarView(this, who, mood, label, avatarData, opacity, phase, action).apply {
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
                        val config = readConfig()
                        val characterId = config.optString("roleCharacterId", "")
                        val name = config.optString("roleLabel", "TA")
                        val avatar = config.optString("roleAvatarData", "")
                        if (characterId.isNotBlank()) CheckInService.show(this, characterId, name, avatar, CheckInService.SOURCE_USER)
                        else emitEvent("role", "tap")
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
                Triple("💋", "亲亲", "kiss"), Triple("🤗", "抱抱", "hug"), Triple("🫳", "摸头", "pat"),
                Triple("👊", "爆锤", "bonk"), Triple("👎", "谴责", "scold"),
            )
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
                "kiss", "hug", "pat" -> config.put("phase", "approach")
                "bonk", "scold" -> config.put("phase", "approach")
            }
            if (choice in setOf("kiss", "hug", "pat")) {
                config.put("roleMood", if (choice == "kiss") "shy" else "happy")
                config.put("affection", (config.optInt("affection", 50) + if (choice == "pat") 2 else 3).coerceAtMost(100))
            } else if (choice == "bonk" || choice == "scold") {
                config.put("userMood", "angry").put("roleMood", "sad")
                config.put("affection", (config.optInt("affection", 50) - if (choice == "bonk") 5 else 3).coerceAtLeast(0))
            }
        }
        saveConfig(config)
        if (who == "role" && choice in setOf("kiss", "hug", "pat", "bonk", "scold")) animatePetsTogether() else rebuildPets()
        emitEvent(who, choice)
        if (who == "role" && choice in setOf("kiss", "hug", "pat")) {
            main.postDelayed({
                val next = readConfig()
                if (next.optString("phase") == "approach") { next.put("phase", "interaction"); saveConfig(next); rebuildPets() }
            }, 450L)
            main.postDelayed({
                val next = readConfig()
                if (next.optString("phase") == "interaction") { next.put("phase", "holding").put("action", "hand"); saveConfig(next); rebuildPets() }
            }, 1500L)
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
    private val bodyColor = if (who == "role") Color.rgb(190, 169, 226) else Color.rgb(247, 190, 190)
    private val skinColor = Color.rgb(255, 229, 213)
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
            // Keep the entire transparent Q-pet visible; never crop it into a rounded card.
            val dst = RectF(w * .025f, h * .015f, w * .975f, h * .875f)
            paint.reset(); paint.isAntiAlias = true; paint.isFilterBitmap = true
            paint.alpha = (255 * opacity).roundToInt()
            canvas.drawBitmap(avatar, null, dst, paint)
            // Animated inward-reaching arms remain visible over generated full-body art.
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
            // A soft cheek tint makes shy/kiss reactions readable even with uploaded art.
            if (blush) {
                paint.color = 0x88F18DA8.toInt()
                canvas.drawCircle(cx - w * .19f, h * .43f, 4.5f * density, paint)
                canvas.drawCircle(cx + w * .19f, h * .43f, 4.5f * density, paint)
            }
        } else {
            // Soft chibi fallback with separately animated arms, body and face.
            paint.reset(); paint.isAntiAlias = true; paint.style = Paint.Style.STROKE
            paint.strokeCap = Paint.Cap.ROUND; paint.strokeWidth = 7f * density; paint.color = bodyColor
            canvas.drawLine(w * .31f, h * .59f, w * (.16f + .08f * armLift), h * (.76f - .12f * armLift), paint)
            canvas.drawLine(w * .69f, h * .59f, w * (.84f - .08f * armLift), h * (.76f - .12f * armLift), paint)
            paint.strokeWidth = 5.5f * density
            val shoulderX = cx + facing * w * .20f
            val handX = cx + facing * w * (.35f + .17f * armLift)
            val shoulderY = h * .59f
            val handY = h * (.70f - .13f * armLift)
            canvas.drawLine(shoulderX, shoulderY, handX, handY, paint)
            paint.style = Paint.Style.FILL; paint.color = skinColor
            canvas.drawCircle(handX, handY, 4.2f * density, paint)
            canvas.drawLine(w * .42f, h * .78f, w * .37f, h * .88f, paint)
            canvas.drawLine(w * .58f, h * .78f, w * .63f, h * .88f, paint)
            paint.style = Paint.Style.FILL; paint.color = bodyColor
            canvas.drawRoundRect(RectF(w * .25f, h * .48f, w * .75f, h * .83f), w * .22f, w * .22f, paint)
            paint.color = skinColor
            canvas.drawCircle(cx, h * .30f, w * .29f, paint)
            paint.color = accentColor
            canvas.drawCircle(cx - w * .19f, h * .11f, w * .09f, paint)
            canvas.drawCircle(cx + w * .19f, h * .11f, w * .09f, paint)
            paint.color = Color.rgb(70, 55, 67); paint.strokeWidth = 2.2f * density
            val blink = (elapsed % 4.4f) > 4.27f
            if (!blink) {
                canvas.drawCircle(cx - w * .105f, h * .30f, w * .025f, paint)
                canvas.drawCircle(cx + w * .105f, h * .30f, w * .025f, paint)
            } else {
                canvas.drawLine(cx - w * .14f, h * .30f, cx - w * .07f, h * .30f, paint)
                canvas.drawLine(cx + w * .07f, h * .30f, cx + w * .14f, h * .30f, paint)
            }
            paint.style = Paint.Style.STROKE; paint.strokeWidth = 1.8f * density
            when (mood) {
                "happy" -> canvas.drawArc(RectF(cx - w * .07f, h * .32f, cx + w * .07f, h * .43f), 10f, 160f, false, paint)
                "sad", "hurt" -> canvas.drawArc(RectF(cx - w * .06f, h * .37f, cx + w * .06f, h * .45f), 190f, 160f, false, paint)
                "angry" -> {
                    canvas.drawLine(cx - w * .17f, h * .23f, cx - w * .05f, h * .28f, paint)
                    canvas.drawLine(cx + w * .05f, h * .28f, cx + w * .17f, h * .23f, paint)
                    canvas.drawCircle(cx, h * .39f, w * .025f, paint)
                }
                else -> canvas.drawCircle(cx, h * .38f, w * .025f, paint)
            }
            if (blush) {
                paint.style = Paint.Style.FILL; paint.color = 0x88F18DA8.toInt()
                canvas.drawCircle(cx - w * .18f, h * .37f, w * .055f, paint)
                canvas.drawCircle(cx + w * .18f, h * .37f, w * .055f, paint)
            }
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

        // Nameplate remains crisp and stationary while the character body animates.
        paint.reset(); paint.isAntiAlias = true; paint.color = 0xEFFFFFFF.toInt()
        canvas.drawRoundRect(RectF(cx - w * .34f, h * .865f, cx + w * .34f, h * .99f), 9f * density, 9f * density, paint)
        text(canvas, label.take(8), cx, h * .955f, 10f * density, 0xFF51445F.toInt())
    }
}