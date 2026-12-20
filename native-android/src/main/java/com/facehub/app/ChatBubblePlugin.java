package com.facehub.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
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
        boolean posted = postMessage(getContext(), conversationId, title, body);
        JSObject result = new JSObject();
        result.put("posted", posted);
        // Posting BubbleMetadata only requests a bubble; Android, the launcher,
        // and the user's notification settings decide whether it is surfaced.
        result.put("bubbleRequested", posted && Build.VERSION.SDK_INT >= 29);
        result.put("fallback", posted && Build.VERSION.SDK_INT < 29);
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
        if (manager != null) manager.cancel(conversationId, 0);
        call.resolve();
    }

    static boolean postMessage(Context context, String conversationId, String title, String body) {
        ensureChannel(context);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return false;
        if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = manager.getNotificationChannel(CHANNEL_ID);
            if (channel == null || channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
        }

        String safeTitle = title == null || title.trim().isEmpty() ? "FaceHUB" : title;
        String safeBody = body == null || body.trim().isEmpty() ? "New message" : body;
        String shortcutId = "facehub-conversation-" + conversationId;
        Intent open = new Intent(context, MainActivity.class);
        open.setAction(Intent.ACTION_VIEW);
        open.setData(Uri.parse("facehub://conversation/" + Uri.encode(conversationId)));
        open.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        // The unique data URI is part of PendingIntent identity; a constant request code
        // avoids relying on String.hashCode(), which can collide across conversations.
        PendingIntent content = PendingIntent.getActivity(context, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Icon icon = Icon.createWithResource(context, R.mipmap.ic_launcher);
        if (Build.VERSION.SDK_INT >= 25) {
            ShortcutManager shortcuts = context.getSystemService(ShortcutManager.class);
            if (shortcuts != null) {
                ShortcutInfo.Builder shortcutBuilder = new ShortcutInfo.Builder(context, shortcutId)
                        .setShortLabel(safeTitle.length() > 25 ? safeTitle.substring(0, 25) : safeTitle)
                        .setLongLabel(safeTitle)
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
                .setContentTitle(safeTitle)
                .setContentText(safeBody)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(content)
                .setGroup("facehub-messages");
        if (Build.VERSION.SDK_INT >= 24) {
            Notification.MessagingStyle style = new Notification.MessagingStyle(safeTitle);
            style.addMessage(safeBody, System.currentTimeMillis(), safeTitle);
            builder.setStyle(style);
        }
        if (Build.VERSION.SDK_INT >= 26) builder.setShortcutId(shortcutId);

        if (Build.VERSION.SDK_INT >= 29) {
            builder.setLocusId(new android.content.LocusId(shortcutId));
        }
        if (Build.VERSION.SDK_INT >= 30) {
            Notification.BubbleMetadata bubble = new Notification.BubbleMetadata.Builder(shortcutId)
                    .setDesiredHeight(560)
                    .build();
            builder.setBubbleMetadata(bubble);
        } else if (Build.VERSION.SDK_INT >= 29) {
            Notification.BubbleMetadata bubble = new Notification.BubbleMetadata.Builder(content, icon)
                    .setDesiredHeight(560)
                    .setAutoExpandBubble(false)
                    .setSuppressNotification(false)
                    .build();
            builder.setBubbleMetadata(bubble);
        }
        // Use the full conversation ID as the notification tag so hash collisions
        // cannot replace or cancel another conversation's notification.
        manager.notify(conversationId, 0, builder.build());
        return true;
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
