package com.facehub.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;

@CapacitorPlugin(name = "ChatBubbles")
public class ChatBubblePlugin extends Plugin {
    private static final String CHANNEL_ID = "facehub_messages";
    private static final String TAG = "FaceHUBBubbles";

    @Override
    public void load() {
        ensureChannel(getContext());
    }

    @PluginMethod
    public void showBubble(PluginCall call) {
        String conversationId = call.getString("conversationId");
        String title = call.getString("title", "FaceHUB");
        String body = call.getString("body", "New message");
        if (conversationId == null || conversationId.trim().isEmpty() || conversationId.length() > 128) {
            call.reject("A valid conversationId is required");
            return;
        }
        postMessage(getContext(), conversationId, title, body);
        JSObject result = new JSObject();
        result.put("shown", Build.VERSION.SDK_INT >= 29);
        result.put("fallback", Build.VERSION.SDK_INT < 29);
        call.resolve(result);
    }

    @PluginMethod
    public void hideBubble(PluginCall call) {
        String conversationId = call.getString("conversationId");
        if (conversationId == null || conversationId.trim().isEmpty()) {
            call.reject("A valid conversationId is required");
            return;
        }
        NotificationManager manager = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(conversationId.hashCode());
        call.resolve();
    }

    static void postMessage(Context context, String conversationId, String title, String body) {
        ensureChannel(context);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        String shortcutId = "facehub-conversation-" + conversationId;
        Intent open = new Intent(context, MainActivity.class);
        open.setAction(Intent.ACTION_VIEW);
        open.setData(Uri.parse("facehub://conversation/" + Uri.encode(conversationId)));
        open.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int requestCode = conversationId.hashCode();
        PendingIntent content = PendingIntent.getActivity(context, requestCode, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Icon icon = Icon.createWithResource(context, R.mipmap.ic_launcher);
        if (Build.VERSION.SDK_INT >= 25) {
            ShortcutManager shortcuts = context.getSystemService(ShortcutManager.class);
            if (shortcuts != null) {
                ShortcutInfo.Builder shortcutBuilder = new ShortcutInfo.Builder(context, shortcutId)
                        .setShortLabel(title.length() > 25 ? title.substring(0, 25) : title)
                        .setLongLabel(title)
                        .setIcon(icon)
                        .setIntent(open);
                if (Build.VERSION.SDK_INT >= 30) shortcutBuilder.setLongLived(true);
                ShortcutInfo shortcut = shortcutBuilder.build();
                try { shortcuts.addDynamicShortcuts(Collections.singletonList(shortcut)); }
                catch (RuntimeException ignored) { /* User or launcher may limit dynamic shortcuts. */ }
            }
        }

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);
        builder.setSmallIcon(R.drawable.ic_stat_facehub)
                .setContentTitle(title)
                .setContentText(body)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(content)
                .setGroup("facehub-messages");
        if (Build.VERSION.SDK_INT >= 24) {
            Notification.MessagingStyle style = new Notification.MessagingStyle(title);
            style.addMessage(body, System.currentTimeMillis(), title);
            builder.setStyle(style);
        }
        if (Build.VERSION.SDK_INT >= 26) builder.setShortcutId(shortcutId);

        if (Build.VERSION.SDK_INT >= 29) {
            builder.setLocusId(new android.content.LocusId(shortcutId));
        }
        if (Build.VERSION.SDK_INT >= 30) {
            // Android 11+ requires the conversation shortcut association.
            Notification.BubbleMetadata bubble = new Notification.BubbleMetadata.Builder(shortcutId)
                    .setDesiredHeight(560)
                    .build();
            builder.setBubbleMetadata(bubble);
        } else if (Build.VERSION.SDK_INT >= 29) {
            // Android 10 uses the original PendingIntent + icon bubble contract.
            Notification.BubbleMetadata bubble = new Notification.BubbleMetadata.Builder(content, icon)
                    .setDesiredHeight(560)
                    .setAutoExpandBubble(false)
                    .setSuppressNotification(false)
                    .build();
            builder.setBubbleMetadata(bubble);
        }
        manager.notify(requestCode, builder.build());
    }

    private static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Messenger messages",
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Direct messages and floating conversation bubbles");
        if (Build.VERSION.SDK_INT >= 29) channel.setAllowBubbles(true);
        manager.createNotificationChannel(channel);
    }
}
