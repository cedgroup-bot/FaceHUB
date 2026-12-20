# FaceHUB native Messenger bubbles

This native bridge is copied into the generated Capacitor Android project by both Android CI workflows.

- Android 10+ (API 29+): posts a conversation notification with Android BubbleMetadata and a long-lived conversation shortcut. The MainActivity is resizable so Android can present it in a bubble window.
- Android 6–9: posts a high-importance standard notification; those OS versions do not support native notification bubbles.
- The user, Android system, and launcher must allow bubbles for the FaceHUB Messenger channel. The app cannot override a user's bubble preference.
- `FaceHubMessagingService` subclasses Capacitor's `MessagingService`, calls its implementation first, and keeps token-rotation and foreground-event behavior. The generated manifest points the existing Firebase Messaging intent filter to this subclass.
- Messenger notifications use high-priority data-only FCM payloads. The native service can create a conversation bubble when the WebView is backgrounded or not running. Other notification types keep the normal FCM notification payload.
- Bubble taps use `facehub://conversation/{id}`. The web app loads the conversation through the authenticated API; Supabase row-level security remains the authority for membership/access.
- Android force-stop, denied notification permission, disabled bubbles, Do Not Disturb, device power management, and network conditions can still prevent or delay delivery.

The service delegates token refresh to Capacitor's original service before handling message UI; the existing Supabase registration RPC remains the owner of per-account device-token association.

Physical-device verification is still required before treating background delivery and bubble rendering as release-verified across Android versions and OEM launchers. CI validates build and integration, not real-device notification behavior.
