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
            val visualKeys = listOf("userLabel", "roleLabel", "scale", "opacity", "userMood", "roleMood", "affection", "phase", "interactionPosition", "roleCharacterId", "roleAvatarData", "userAvatarData")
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
        roleView = createPetView("role", config.optString("roleMood", "neutral"), config.optString("roleLabel", "TA"), config.optString("roleAvatarData", "")).also { view ->
            runCatching { wm.addView(view, roleLp) }.onFailure { roleView = null }
        }
        val userLp = createParams(petWidth, petHeight, userX, userY); userParams = userLp
        userView = createPetView("user", config.optString("userMood", "neutral"), config.optString("userLabel", "我"), config.optString("userAvatarData", "")).also { view ->
            runCatching { wm.addView(view, userLp) }.onFailure { userView = null }
        }
        if (phase == "apology") startKneelAnimation()
    }
    private fun createParams(width: Int, height: Int, x: Int, y: Int) = WindowManager.LayoutParams(
        width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }

    private fun createPetView(who: String, mood: String, label: String, avatarData: String) = PetAvatarView(this, who, mood, label, avatarData, opacity).apply {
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

    private fun startKneelAnimation() {
        val role = roleView ?: return
        role.animate().translationY(dp(12f).toFloat()).scaleY(.82f).setDuration(420L).withEndAction {
            role.animate().translationY(0f).scaleY(1f).setDuration(420L).withEndAction {
                if (readConfig().optString("phase") == "apology" && roleView === role) startKneelAnimation()
            }.start()
        }.start()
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

/** Small animated Q-style native avatar; unlike the former emoji TextView it has a
 * soft shaded body, face, limbs, blink/bob motion and reacts to touch/drag transforms. */
private class PetAvatarView(
    context: Context, private val who: String, private var mood: String, private val label: String, avatarData: String, private val opacity: Float,
) : View(context) {
    private val density = resources.displayMetrics.density
    private val avatar: Bitmap? = runCatching {
        val encoded = avatarData.substringAfter(",", avatarData)
        if (encoded.isBlank()) null else Base64.decode(encoded, Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) }
    }.getOrNull()
    private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { alpha = (opacity * 255).roundToInt() }
    private val body = if (who == "role") Color.rgb(190, 169, 226) else Color.rgb(247, 190, 190)
    private val face = Color.rgb(255, 229, 213)
    private var phase = 0f
    private val animator = object : Runnable {
        override fun run() { phase += .09f; invalidate(); postDelayed(this, 42L) }
    }
    init { post(animator); contentDescription = label }
    override fun onDetachedFromWindow() { removeCallbacks(animator); super.onDetachedFromWindow() }
    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat(); val h = height.toFloat()
        val bob = kotlin.math.sin(phase.toDouble()).toFloat() * 2.4f * density
        val cx = w / 2f; val headY = h * .30f + bob
        if (avatar != null) {
            val dst = RectF(w*.08f, h*.02f + bob, w*.92f, h*.84f + bob)
            val save = canvas.save()
            val clip = Path().apply { addRoundRect(dst, 22f*density, 22f*density, Path.Direction.CW) }
            canvas.clipPath(clip)
            p.alpha = (opacity * 255).roundToInt()
            canvas.drawBitmap(avatar, null, dst, p)
            canvas.restoreToCount(save)
            p.style = Paint.Style.FILL
            p.color = 0xF8FFFFFF.toInt()
            canvas.drawCircle(w*.79f, h*.12f + bob, 12f*density, p)
            p.color = 0xFF51445F.toInt(); p.textAlign = Paint.Align.CENTER; p.textSize = 12f*density
            canvas.drawText(when(mood) { "happy" -> "☺"; "sad" -> "☹"; "angry" -> "ಠ"; "shy" -> "♡"; else -> "•" }, w*.79f, h*.16f + bob, p)
            p.color = 0xFF51445F.toInt(); p.typeface = Typeface.create(Typeface.DEFAULT,Typeface.BOLD); p.textAlign = Paint.Align.CENTER; p.textSize = 10f*density
            canvas.drawText(label.take(8),cx,h-2f*density,p)
            return
        }
        p.style = Paint.Style.FILL
        p.color = 0x22000000; canvas.drawOval(RectF(w*.17f,h*.83f,w*.83f,h*.91f),p)
        // tiny arms and legs
        p.strokeWidth = 7f*density; p.strokeCap = Paint.Cap.ROUND; p.color = body
        canvas.drawLine(w*.30f,h*.64f,w*.16f,h*.77f,p); canvas.drawLine(w*.70f,h*.64f,w*.84f,h*.77f,p)
        canvas.drawLine(w*.42f,h*.78f,w*.37f,h*.88f,p); canvas.drawLine(w*.58f,h*.78f,w*.63f,h*.88f,p)
        p.style = Paint.Style.FILL
        p.color = body; canvas.drawRoundRect(RectF(w*.24f,h*.48f+bob,w*.76f,h*.83f+bob),w*.22f,w*.22f,p)
        p.color = face; canvas.drawCircle(cx,headY,w*.29f,p)
        p.color = if (who=="role") 0xFF8D75A7.toInt() else 0xFFC27C85.toInt()
        canvas.drawCircle(cx-w*.19f,headY-w*.19f,w*.09f,p); canvas.drawCircle(cx+w*.19f,headY-w*.19f,w*.09f,p)
        p.color = Color.rgb(70,55,67); p.strokeWidth = 2.2f*density
        val blink = phase % 38f > 36.5f
        if (!blink) { canvas.drawCircle(cx-w*.105f,headY,w*.025f,p); canvas.drawCircle(cx+w*.105f,headY,w*.025f,p) }
        else { canvas.drawLine(cx-w*.14f,headY,cx-w*.07f,headY,p); canvas.drawLine(cx+w*.07f,headY,cx+w*.14f,headY,p) }
        p.style = Paint.Style.STROKE; p.strokeWidth = 1.8f*density
        when(mood) {
            "happy" -> canvas.drawArc(RectF(cx-w*.07f,headY+w*.02f,cx+w*.07f,headY+w*.13f),10f,160f,false,p)
            "sad" -> canvas.drawArc(RectF(cx-w*.06f,headY+w*.09f,cx+w*.06f,headY+w*.17f),190f,160f,false,p)
            "angry" -> { canvas.drawLine(cx-w*.17f,headY-w*.07f,cx-w*.05f,headY-w*.02f,p); canvas.drawLine(cx+w*.05f,headY-w*.02f,cx+w*.17f,headY-w*.07f,p); canvas.drawCircle(cx,headY+w*.09f,w*.025f,p) }
            else -> canvas.drawCircle(cx,headY+w*.08f,w*.025f,p)
        }
        p.style = Paint.Style.FILL; p.typeface = Typeface.create(Typeface.DEFAULT,Typeface.BOLD); p.textAlign = Paint.Align.CENTER; p.textSize = 10f*density; p.color = 0xFF51445F.toInt()
        canvas.drawText(label.take(8),cx,h-2f*density,p)
    }
}
