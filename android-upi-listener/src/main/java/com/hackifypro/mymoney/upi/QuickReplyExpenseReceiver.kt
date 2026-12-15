package com.hackifypro.mymoney.upi

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import kotlin.concurrent.thread

/**
 * Handles inline notification quick-reply ("Kis ke liye kharch kiya?") without opening the app.
 * Automatically infers category, posts to /api/upi-detection/quick-add, and removes from pending queue.
 * Product: My Money Manager by HackifyPro
 */
class QuickReplyExpenseReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_QUICK_REPLY_EXPENSE = "com.hackifypro.mymoney.ACTION_QUICK_REPLY_EXPENSE"
        const val KEY_REMOTE_REASON = "key_remote_expense_reason"
        const val EXTRA_DETECTED_ID = "extra_detected_id"
        const val EXTRA_AMOUNT_PAISE = "extra_amount_paise"
        const val EXTRA_MERCHANT = "extra_merchant"
        const val EXTRA_SOURCE_APP = "extra_source_app"
        const val EXTRA_UTR = "extra_utr"
        const val EXTRA_NOTIFICATION_ID = "extra_notification_id"

        fun inferCategory(reason: String, merchant: String? = null): String {
            val text = "${reason.lowercase(Locale.ROOT)} ${(merchant ?: "").lowercase(Locale.ROOT)}"
            return when {
                Regex("(petrol|diesel|cng|fuel|pump|hpcl|bpcl|indian oil)").containsMatchIn(text) -> "Fuel"
                Regex("(dawai|dawa|medicine|pharmacy|chemist|apollo|doctor|hospital|lab)").containsMatchIn(text) -> "Medical"
                Regex("(sabzi|sabji|vegetable|fruit|doodh|milk|kirana|ration|grocery|dmart|blinkit|zepto)").containsMatchIn(text) -> "Groceries"
                Regex("(chai|tea|coffee|nashta|breakfast|lunch|dinner|khana|meal|roti|thali|swiggy|zomato|samosa|cafe|hotel)").containsMatchIn(text) -> "Food"
                Regex("(rent|kiraya|hostel|flat rent|pg rent)").containsMatchIn(text) -> "Rent"
                Regex("(recharge|jio|airtel|vodafone|bsnl|dth|wifi|broadband)").containsMatchIn(text) -> "Recharge"
                Regex("(bill|bijli|electricity|water bill|gas|cylinder|emi|fastag)").containsMatchIn(text) -> "Bills"
                Regex("(auto|cab|uber|ola|rapido|metro|bus|train|irctc|ticket|travel|parking)").containsMatchIn(text) -> "Travel"
                Regex("(fees|tuition|school|college|book|kitab|pen|stationery|exam)").containsMatchIn(text) -> "Education"
                Regex("(movie|cinema|pvr|netflix|prime|spotify|game|party)").containsMatchIn(text) -> "Entertainment"
                Regex("(shop|shopping|kapde|clothes|shoes|amazon|flipkart|myntra|gift)").containsMatchIn(text) -> "Shopping"
                Regex("(haircut|salon|barber|laundry|dhobi|gym)").containsMatchIn(text) -> "Personal"
                else -> "Other"
            }
        }

        fun submitQuickExpenseBackground(
            context: Context,
            detectedId: String?,
            amountPaise: Long,
            reason: String,
            sourceApp: String,
            merchantName: String?,
            utrNumber: String?,
            onDone: ((Boolean, String) -> Unit)? = null
        ) {
            val category = inferCategory(reason, merchantName)
            val prefs = context.getSharedPreferences(UpiNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE)
            val baseUrl = prefs.getString(UpiNotificationListenerService.KEY_API_BASE_URL, "")?.trim().orEmpty()
            val bearer = prefs.getString(UpiNotificationListenerService.KEY_AUTH_TOKEN, "")?.trim().orEmpty()

            // Remove from pending queue immediately
            if (!detectedId.isNullOrBlank()) {
                val rawQueue = prefs.getString(UpiNotificationListenerService.KEY_PENDING_QUEUE, "[]") ?: "[]"
                try {
                    val arr = JSONArray(rawQueue)
                    val next = JSONArray()
                    for (i in 0 until arr.length()) {
                        val obj = arr.getJSONObject(i)
                        if (obj.optString("id") != detectedId) next.put(obj)
                    }
                    prefs.edit().putString(UpiNotificationListenerService.KEY_PENDING_QUEUE, next.toString()).apply()
                } catch (_: Exception) {
                }
            }

            if (baseUrl.isBlank() || bearer.isBlank()) {
                onDone?.invoke(false, category)
                return
            }

            thread(start = true) {
                var ok = false
                try {
                    val url = URL("${baseUrl.trimEnd('/')}/api/upi-detection/quick-add")
                    val conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 7000
                        readTimeout = 7000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer $bearer")
                    }
                    val body = JSONObject().apply {
                        if (!detectedId.isNullOrBlank()) put("detectedId", detectedId)
                        put("amount", amountPaise / 100.0)
                        put("reason", reason)
                        put("category", category)
                        put("sourceApp", sourceApp)
                        if (!merchantName.isNullOrBlank()) put("merchantName", merchantName)
                        if (!utrNumber.isNullOrBlank()) put("utrNumber", utrNumber)
                        put("autoAdded", true)
                    }
                    OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                        writer.write(body.toString())
                    }
                    val code = conn.responseCode
                    ok = code in 200..299
                    conn.disconnect()
                } catch (_: Exception) {
                    ok = false
                }
                onDone?.invoke(ok, category)
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_QUICK_REPLY_EXPENSE) return
        val results = RemoteInput.getResultsFromIntent(intent) ?: return
        val reason = results.getCharSequence(KEY_REMOTE_REASON)?.toString()?.trim().orEmpty()
        if (reason.isEmpty()) return

        val detectedId = intent.getStringExtra(EXTRA_DETECTED_ID)
        val amountPaise = intent.getLongExtra(EXTRA_AMOUNT_PAISE, 0L)
        val merchantName = intent.getStringExtra(EXTRA_MERCHANT)
        val sourceApp = intent.getStringExtra(EXTRA_SOURCE_APP) ?: "UPI"
        val utr = intent.getStringExtra(EXTRA_UTR)
        val notifId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, detectedId.hashCode())

        val pendingResult = goAsync()
        submitQuickExpenseBackground(
            context = context,
            detectedId = detectedId,
            amountPaise = amountPaise,
            reason = reason,
            sourceApp = sourceApp,
            merchantName = merchantName,
            utrNumber = utr
        ) { _, category ->
            val rupees = "₹${"%.2f".format(amountPaise / 100.0).removeSuffix(".00")}"
            val updatedNotif = NotificationCompat.Builder(context, UpiNotificationListenerService.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Added to My Money Manager ($category)")
                .setContentText("$rupees · $reason")
                .setAutoCancel(true)
                .build()
            try {
                NotificationManagerCompat.from(context).notify(notifId, updatedNotif)
            } catch (_: SecurityException) {
            }
            pendingResult.finish()
        }
    }
}
