package com.facehub.app;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "ReleaseUpdate")
public class ReleaseUpdatePlugin extends Plugin {
    private static final String TAG = "FaceHUB-Updater";
    private static final String RELEASE_API =
        "https://api.github.com/repos/cedgroup-bot/FaceHUB/releases/latest";
    private static final String APK_ASSET = "FaceHUB.apk";
    private static final String CHECKSUM_ASSET = "FaceHUB.apk.sha256";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        executor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                JSONObject release = fetchRelease();
                int latestCode = releaseVersionCode(release.optString("tag_name", ""));
                long installedCode = installedVersionCode();
                JSObject result = new JSObject();
                result.put("updateAvailable", latestCode > installedCode);
                result.put("latestVersionCode", latestCode);
                result.put("installedVersionCode", installedCode);
                result.put("tag", release.optString("tag_name", ""));
                result.put("name", release.optString("name", "FaceHUB update"));
                result.put("notes", release.optString("body", ""));
                getActivity().runOnUiThread(() -> call.resolve(result));
            } catch (Exception error) {
                Log.w(TAG, "Update check failed", error);
                getActivity().runOnUiThread(() -> call.reject("Could not check for updates. Please try again later.", error));
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        executor.execute(() -> {
            try {
                JSONObject release = fetchRelease();
                String tag = release.optString("tag_name", "");
                int latestCode = releaseVersionCode(tag);
                if (latestCode <= installedVersionCode()) {
                    throw new IllegalStateException("No newer FaceHUB release is available.");
                }
                JSONArray assets = release.optJSONArray("assets");
                String apkUrl = assetUrl(assets, APK_ASSET);
                String checksumUrl = assetUrl(assets, CHECKSUM_ASSET);
                if (apkUrl == null || checksumUrl == null) {
                    throw new IllegalStateException("The release is missing its APK or checksum.");
                }

                File apk = new File(getContext().getCacheDir(), "FaceHUB-update.apk");
                File checksum = new File(getContext().getCacheDir(), "FaceHUB-update.sha256");
                download(checksumUrl, checksum);
                String expected = readText(checksum).trim().split("\\s+")[0].toLowerCase(Locale.ROOT);
                if (!expected.matches("[0-9a-f]{64}")) {
                    checksum.delete();
                    throw new SecurityException("Release checksum file is invalid.");
                }
                // Reuse a previously verified download after installer cancellation or
                // an unknown-sources permission round trip; never prompt repeatedly.
                if (!apk.isFile() || !expected.equals(sha256(apk))) {
                    apk.delete();
                    download(apkUrl, apk);
                }
                String actual = sha256(apk);
                if (!expected.equals(actual)) {
                    apk.delete();
                    checksum.delete();
                    throw new SecurityException("Downloaded APK checksum verification failed.");
                }
                checksum.delete();

                Uri contentUri = FileProvider.getUriForFile(
                    getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent install = new Intent(Intent.ACTION_INSTALL_PACKAGE);
                install.setData(contentUri);
                install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                install.putExtra(Intent.EXTRA_RETURN_RESULT, true);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    !getContext().getPackageManager().canRequestPackageInstalls()) {
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
                    settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getActivity().runOnUiThread(() -> {
                        getContext().startActivity(settings);
                        JSObject result = new JSObject();
                        result.put("needsUnknownSourcesPermission", true);
                        result.put("settingsOpened", true);
                        call.resolve(result);
                    });
                    return;
                }
                getContext().startActivity(install);
                JSObject result = new JSObject();
                result.put("installerOpened", true);
                result.put("checksumSha256", actual);
                getActivity().runOnUiThread(() -> call.resolve(result));
            } catch (Exception error) {
                Log.e(TAG, "Update download/install failed", error);
                getActivity().runOnUiThread(() -> call.reject(
                    "Update could not be installed. The verified download is retained when possible; retry from Check for updates. " +
                    error.getMessage()));
            }
        });
    }

    private JSONObject fetchRelease() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(RELEASE_API).openConnection();
        connection.setRequestMethod("GET");
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(20000);
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        connection.setRequestProperty("User-Agent", "FaceHUB-Android-Updater");
        try (InputStream input = connection.getInputStream()) {
            byte[] bytes = readAll(input);
            return new JSONObject(new String(bytes, java.nio.charset.StandardCharsets.UTF_8));
        } finally {
            connection.disconnect();
        }
    }

    private String assetUrl(JSONArray assets, String name) {
        if (assets == null) return null;
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.optJSONObject(i);
            if (asset != null && name.equals(asset.optString("name"))) {
                return asset.optString("browser_download_url", null);
            }
        }
        return null;
    }

    private int releaseVersionCode(String tag) {
        Matcher matcher = Pattern.compile("-build\\.(\\d+)$").matcher(tag);
        if (!matcher.find()) return -1;
        try { return Integer.parseInt(matcher.group(1)); }
        catch (NumberFormatException ignored) { return -1; }
    }

    private long installedVersionCode() throws Exception {
        PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private void download(String url, File destination) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(20000);
        connection.setReadTimeout(60000);
        connection.setInstanceFollowRedirects(true);
        connection.setRequestProperty("User-Agent", "FaceHUB-Android-Updater");
        try {
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) throw new IllegalStateException("Download server returned HTTP " + status);
            try (InputStream input = new BufferedInputStream(connection.getInputStream());
                 FileOutputStream output = new FileOutputStream(destination)) {
                byte[] buffer = new byte[16384];
                int count;
                long total = 0;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > 250L * 1024L * 1024L) throw new IllegalStateException("APK exceeds the 250 MB safety limit.");
                    output.write(buffer, 0, count);
                }
                output.getFD().sync();
            }
            if (!destination.isFile() || destination.length() == 0) throw new IllegalStateException("Downloaded APK is empty.");
        } finally {
            connection.disconnect();
        }
    }

    private String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new BufferedInputStream(new java.io.FileInputStream(file))) {
            byte[] buffer = new byte[16384];
            int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        StringBuilder hex = new StringBuilder();
        for (byte value : digest.digest()) hex.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return hex.toString();
    }

    private String readText(File file) throws Exception {
        try (InputStream input = new java.io.FileInputStream(file)) {
            return new String(readAll(input), java.nio.charset.StandardCharsets.UTF_8);
        }
    }

    private byte[] readAll(InputStream input) throws Exception {
        java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
        return output.toByteArray();
    }
}
