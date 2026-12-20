package com.facehub.app;

import android.text.TextUtils;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/**
 * Extends Capacitor's own service so FCM token rotation and its foreground
 * event bridge remain intact. Data-only Messenger messages can now create
 * Android conversation bubbles while the WebView is backgrounded or absent.
 */
public class FaceHubMessagingService extends MessagingService {
    @Override
    public void onMessageReceived(RemoteMessage message) {
        super.onMessageReceived(message);

        Map<String, String> data = message.getData();
        if (data == null || !"message".equals(data.get("kind"))
                || !"conversation".equals(data.get("entity_type"))) {
            return;
        }

        String conversationId = data.get("entity_id");
        if (TextUtils.isEmpty(conversationId) || conversationId.length() > 128) return;

        String title = data.get("title");
        String body = data.get("body");
        if (TextUtils.isEmpty(title)) title = "FaceHUB";
        if (TextUtils.isEmpty(body)) body = "New message";

        ChatBubblePlugin.postMessage(getApplicationContext(), conversationId, title, body);
    }
}
