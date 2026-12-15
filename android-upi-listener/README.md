# Android Native UPI Notification Listener & Out-of-App Overlay Module

**Product:** My Money Manager by HackifyPro

## Overview
This directory contains the native Android Kotlin implementation for automatic UPI payment detection outside the main app via Android's `NotificationListenerService`, `RemoteInput` inline notification reply, and an opt-in `SYSTEM_ALERT_WINDOW` floating side bubble & popup.

Because standard web browsers and iOS do not permit third-party apps to read notifications posted by other applications (Google Pay, PhonePe, Paytm, BHIM), live background notification capture and out-of-app floating overlays require wrapping the web app inside an Android WebView or Capacitor shell with this module attached.

## Included Files
- `DetectedTransactionModels.kt` — Normalized transaction DTOs using integer paise (`amountPaise`) and nullable provider references.
- `UpiNotificationParsers.kt` — Parser registry (`GooglePayNotificationParser`, `PhonePeNotificationParser`, `PaytmNotificationParser`, `BHIMNotificationParser`, `GenericUpiNotificationParser`) with strict OTP/PIN/incoming/failed rejection and deduplication.
- `UpiNotificationListenerService.kt` — Extends `NotificationListenerService`, captures outgoing UPI payments immediately once Notification Access is granted, queues offline detections safely, posts inline-reply categorization notifications, and triggers `FloatingQuickExpenseService` over other apps.
- `FloatingQuickExpenseService.kt` — Renders an always-on draggable right-edge side bubble (`₹`) and auto-pops a clean single-input quick-add card over GPay/PhonePe/Paytm/BHIM when a payment finishes; typing what it was spent on automatically infers the category and saves the transaction.
- `QuickReplyExpenseReceiver.kt` — Handles `RemoteInput` inline notification replies directly from the Android notification shade without opening the app.
- `UpiDetectionBridge.kt` — Exposes `window.HackifyProUpiBridge` to the web application for permission status checks (`getNotificationAccessStatus()`, `getOverlayPermissionStatus()`), opening OS permission screens, syncing session auth config, and draining offline detections.
- `AndroidManifest.xml` — Service, receiver, and permission declarations (`BIND_NOTIFICATION_LISTENER_SERVICE`, `POST_NOTIFICATIONS`, `SYSTEM_ALERT_WINDOW`).

## Integration Steps (Android Studio / Capacitor)
1. Copy `src/main/java/com/hackifypro/mymoney/upi/*` into your Android project's `app/src/main/java/com/hackifypro/mymoney/upi/`.
2. Merge the permissions, `<service>`, and `<receiver>` entries from `AndroidManifest.xml` into your `app/src/main/AndroidManifest.xml`.
3. Register the JavaScript bridge on your host `WebView`:
   ```kotlin
   webView.addJavascriptInterface(UpiDetectionBridge(this), "HackifyProUpiBridge")
   ```
4. Register a `BroadcastReceiver` in your host `Activity` for `UpiNotificationListenerService.ACTION_UPI_EXPENSE_DETECTED` and forward the JSON payload to the web app via:
   ```kotlin
   webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('hackifypro:upi-detected', { detail: $json }));", null)
   ```
5. Build a debug APK in Android Studio (`./gradlew assembleDebug`), grant Notification Access (and optionally Display Over Other Apps) in Android Settings, and test with GPay/PhonePe/Paytm/BHIM payments.
