package com.hackifypro.mymoney.upi

import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject

/**
 * Always-On Right-Edge Side Bubble + Cross-App Instant Expense Popup (SYSTEM_ALERT_WINDOW).
 * Runs outside the main app so when any UPI payment finishes (GPay/PhonePe/Paytm/BHIM),
 * an overlay card pops up over the screen where the user simply types "Kis ke liye kharch kiya?"
 * and it automatically categorizes & saves to My Money Manager by HackifyPro.
 */
class FloatingQuickExpenseService : Service() {

    companion object {
        const val ACTION_SHOW_BUBBLE = "com.hackifypro.mymoney.ACTION_SHOW_SIDE_BUBBLE"
        const val ACTION_SHOW_PAYMENT_POPUP = "com.hackifypro.mymoney.ACTION_SHOW_PAYMENT_POPUP"
        const val ACTION_HIDE_BUBBLE = "com.hackifypro.mymoney.ACTION_HIDE_SIDE_BUBBLE"
        const val EXTRA_PAYMENT_JSON = "extra_payment_json"

        fun startSideBubble(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(context)) {
                return
            }
            val intent = Intent(context, FloatingQuickExpenseService::class.java).apply {
                action = ACTION_SHOW_BUBBLE
            }
            context.startService(intent)
        }

        fun showPaymentPopup(context: Context, txJson: String) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(context)) {
                return
            }
            val intent = Intent(context, FloatingQuickExpenseService::class.java).apply {
                action = ACTION_SHOW_PAYMENT_POPUP
                putExtra(EXTRA_PAYMENT_JSON, txJson)
            }
            context.startService(intent)
        }
    }

    private lateinit var windowManager: WindowManager
    private var bubbleView: View? = null
    private var popupView: View? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var autoSaveRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            stopSelf()
            return START_NOT_STICKY
        }

        when (intent?.action) {
            ACTION_HIDE_BUBBLE -> {
                removePopup()
                removeBubble()
                stopSelf()
            }
            ACTION_SHOW_PAYMENT_POPUP -> {
                ensureSideBubble()
                val raw = intent.getStringExtra(EXTRA_PAYMENT_JSON)
                val obj = try { JSONObject(raw ?: "{}") } catch (_: Exception) { null }
                showQuickAddOverlayCard(obj)
            }
            else -> {
                ensureSideBubble()
            }
        }
        return START_STICKY
    }

    private fun overlayWindowType(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun ensureSideBubble() {
        if (bubbleView != null) return

        val bg = GradientDrawable().apply {
            setColor(Color.parseColor("#059669"))
            cornerRadii = floatArrayOf(dp(16).toFloat(), dp(16).toFloat(), 0f, 0f, 0f, 0f, dp(16).toFloat(), dp(16).toFloat())
            setStroke(dp(1), Color.parseColor("#34D399"))
        }

        val label = TextView(this).apply {
            text = "₹\nADD"
            textSize = 11f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            background = bg
            setPadding(dp(10), dp(10), dp(8), dp(10))
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            x = 0
            y = 0
        }

        var initialY = 0
        var touchStartY = 0f
        var moved = false

        label.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialY = params.y
                    touchStartY = event.rawY
                    moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dy = (event.rawY - touchStartY).toInt()
                    if (kotlin.math.abs(dy) > dp(6)) {
                        moved = true
                        params.y = initialY + dy
                        windowManager.updateViewLayout(label, params)
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        showQuickAddOverlayCard(null)
                    }
                    true
                }
                else -> false
            }
        }

        bubbleView = label
        windowManager.addView(label, params)
    }

    private fun showQuickAddOverlayCard(detected: JSONObject?) {
        removePopup()

        val cardBg = GradientDrawable().apply {
            setColor(Color.parseColor("#FFFFFF"))
            cornerRadius = dp(16).toFloat()
            setStroke(dp(1), Color.parseColor("#CBD5E1"))
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }

        val detectedId = detected?.optString("id")?.takeIf { it.isNotBlank() }
        val amountPaise = detected?.optLong("amountPaise", 0L) ?: 0L
        val merchant = detected?.optString("merchantName")?.takeIf { it.isNotBlank() && it != "null" }
        val sourceApp = detected?.optString("sourceApp")?.takeIf { it.isNotBlank() } ?: "UPI Quick Add"
        val utr = detected?.optString("utrNumber")?.takeIf { it.isNotBlank() && it != "null" }

        val titleText = TextView(this).apply {
            text = if (amountPaise > 0) {
                val rupees = "₹${"%.2f".format(amountPaise / 100.0).removeSuffix(".00")}"
                "$rupees · $sourceApp" + (merchant?.let { " · $it" } ?: "")
            } else {
                "Quick Expense Add"
            }
            textSize = 14f
            setTextColor(Color.parseColor("#0F172A"))
        }
        root.addView(titleText)

        if (!utr.isNullOrBlank()) {
            val refTv = TextView(this).apply {
                text = "Auto-detected · Ref $utr"
                textSize = 11f
                setTextColor(Color.parseColor("#475569"))
                setPadding(0, dp(2), 0, dp(6))
            }
            root.addView(refTv)
        }

        val amountInput = if (amountPaise <= 0) {
            EditText(this).apply {
                hint = "Amount ₹ (e.g. 120)"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
                setTextColor(Color.parseColor("#0F172A"))
                setHintTextColor(Color.parseColor("#94A3B8"))
            }
        } else null
        if (amountInput != null) {
            root.addView(amountInput)
        }

        val reasonInput = EditText(this).apply {
            hint = "Kis chiz ke liye kharch kiya? (e.g. Chai, Petrol, Sabzi)"
            setTextColor(Color.parseColor("#0F172A"))
            setHintTextColor(Color.parseColor("#94A3B8"))
        }
        root.addView(reasonInput)

        val statusLabel = TextView(this).apply {
            text = "Category, payment method & date auto-fill after you type"
            textSize = 11f
            setTextColor(Color.parseColor("#047857"))
            setPadding(0, dp(4), 0, dp(10))
        }
        root.addView(statusLabel)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
        }

        val closeBtnBg = GradientDrawable().apply {
            setColor(Color.parseColor("#F1F5F9"))
            cornerRadius = dp(8).toFloat()
        }
        val closeBtn = Button(this).apply {
            text = "Close"
            background = closeBtnBg
            setTextColor(Color.parseColor("#334155"))
            setPadding(dp(14), dp(6), dp(14), dp(6))
            setOnClickListener { removePopup() }
        }
        val addBtnBg = GradientDrawable().apply {
            setColor(Color.parseColor("#059669"))
            cornerRadius = dp(8).toFloat()
        }
        val addBtn = Button(this).apply {
            text = "Save"
            background = addBtnBg
            setTextColor(Color.WHITE)
            setPadding(dp(16), dp(6), dp(16), dp(6))
        }
        btnRow.addView(closeBtn)
        btnRow.addView(addBtn)
        root.addView(btnRow)

        val submitExpense: () -> Unit = submit@{
            val cleanReason = reasonInput.text.toString().trim()
            val finalPaise = if (amountPaise > 0) {
                amountPaise
            } else {
                val entered = amountInput?.text?.toString()?.trim()?.toDoubleOrNull() ?: 0.0
                (entered * 100).toLong()
            }
            if (cleanReason.length < 2 || finalPaise <= 0) {
                statusLabel.text = "Enter amount & what it was spent for."
                return@submit
            }
            addBtn.isEnabled = false
            statusLabel.text = "Adding transaction..."
            QuickReplyExpenseReceiver.submitQuickExpenseBackground(
                context = this,
                detectedId = detectedId,
                amountPaise = finalPaise,
                reason = cleanReason,
                sourceApp = sourceApp,
                merchantName = merchant,
                utrNumber = utr
            ) { _, cat ->
                mainHandler.post {
                    statusLabel.text = "Saved to $cat!"
                    mainHandler.postDelayed({ removePopup() }, 850L)
                }
            }
        }

        addBtn.setOnClickListener {
            autoSaveRunnable?.let { mainHandler.removeCallbacks(it) }
            submitExpense()
        }

        val prefs = getSharedPreferences(UpiNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE)
        val autoSaveEnabled = prefs.getBoolean(UpiNotificationListenerService.KEY_AUTO_ADD_ON_REASON, true)

        reasonInput.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                val clean = s?.toString()?.trim().orEmpty()
                val previewCat = QuickReplyExpenseReceiver.inferCategory(clean, merchant)
                statusLabel.text = if (clean.length >= 2 && autoSaveEnabled) {
                    "Auto: $previewCat · Adding automatically..."
                } else {
                    "Auto: $previewCat"
                }
                autoSaveRunnable?.let { mainHandler.removeCallbacks(it) }
                if (autoSaveEnabled && clean.length >= 2) {
                    val r = Runnable { submitExpense() }
                    autoSaveRunnable = r
                    mainHandler.postDelayed(r, 1400L)
                }
            }
        })

        val params = WindowManager.LayoutParams(
            resources.displayMetrics.widthPixels - dp(32),
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.CENTER_HORIZONTAL or Gravity.TOP
            y = dp(90)
        }

        popupView = root
        windowManager.addView(root, params)
        reasonInput.requestFocus()
    }

    private fun removeBubble() {
        bubbleView?.let {
            try { windowManager.removeView(it) } catch (_: Exception) {}
        }
        bubbleView = null
    }

    private fun removePopup() {
        autoSaveRunnable?.let { mainHandler.removeCallbacks(it) }
        popupView?.let {
            try { windowManager.removeView(it) } catch (_: Exception) {}
        }
        popupView = null
    }

    override fun onDestroy() {
        removePopup()
        removeBubble()
        super.onDestroy()
    }
}
