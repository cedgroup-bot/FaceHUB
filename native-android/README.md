# FaceHUB native Messenger bubbles

This module is copied into the generated Capacitor Android project by the Android CI workflow.

- Android 10+ (API 29+): posts a conversation notification with Android BubbleMetadata and a long-lived conversation shortcut.
- Android 6–9: posts a standard high-importance notification; the OS does not support native notification bubbles.
- The user and launcher must allow bubbles for the FaceHUB message channel. The app cannot silently override a user's bubble preference.
- The current FCM delivery path is still handled by the Capacitor push plugin. This bridge is a native UI foundation for messages received while the app is active; background/killed-app push-to-bubble delivery requires a dedicated FirebaseMessagingService integration that must preserve Capacitor token registration. It is intentionally not claimed as complete here.
- Bubble taps use facehub://conversation/{id}; the web app must route that deep link to the matching conversation.
