package com.facehub.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "FaceHUBUpdater")
public class FaceHUBUpdaterPlugin extends Plugin {
    private static final long MAX_APK_BYTES = 300L * 1024L * 1024L;
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final String APK_NAME = "facehub-update.apk";

    @PluginMethod
    public void status(PluginCall call) {
        try {
            Context appContext = getContext();
            PackageManager packageManager = appContext.getPackageManager();
            int signatureFlags = Build.VERSION.SDK_INT >= 28
                    ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo installed = packageManager.getPackageInfo(appContext.getPackageName(), signatureFlags);
            long installedCode = versionCode(installed);
            File apk = savedApk();
            PackageInfo pending = apk.isFile() ? packageManager.getPackageArchiveInfo(
                    apk.getAbsolutePath(), signatureFlags) : null;
            boolean pendingIdentityValid = pending != null &&
                    appContext.getPackageName().equals(pending.packageName) &&
                    hasSameSigningIdentity(pending, installed);
            boolean downloaded = pendingIdentityValid && versionCode(pending) > installedCode;
            // Never delete a saved update merely because package parsing failed.
            // A transient PackageManager/read failure must not destroy the user's
            // verified download or break "Retry install without downloading again".
            // Delete only when PackageManager positively identifies this as a FaceHUB
            // APK and confirms its version is already installed or older.
            boolean conclusivelyInstalledOrOlder = pending != null &&
                    getContext().getPackageName().equals(pending.packageName) &&
                    versionCode(pending) <= installedCode;
            if (apk.isFile() && conclusivelyInstalledOrOlder) {
                // Successful in-place update: the retained APK is no longer needed.
                apk.delete();
            }
            JSObject out = new JSObject();
            out.put("downloaded", downloaded);
            // Presence is distinct from parseability: retain a verified saved APK
            // through transient PackageManager failures and still expose a retry path.
            out.put("savedUpdatePresent", apk.isFile() && apk.length() > 0);
            out.put("savedUpdateVerified", downloaded);
            out.put("pendingMetadataAvailable", pending != null);
            out.put("pendingIdentityValid", pendingIdentityValid);
            out.put("size", apk.isFile() ? apk.length() : 0);
            out.put("currentVersionName", installed.versionName);
            out.put("currentVersionCode", installedCode);
            out.put("pendingVersionName", downloaded ? pending.versionName : "");
            out.put("pendingVersionCode", downloaded ? versionCode(pending) : 0);
            out.put("canInstallPackages", Build.VERSION.SDK_INT < 26 ||
                    getContext().getPackageManager().canRequestPackageInstalls());
            out.put("installPermissionRequired", Build.VERSION.SDK_INT >= 26 &&
                    !getContext().getPackageManager().canRequestPackageInstalls());
            call.resolve(out);
        } catch (Exception error) {
            call.reject("Could not inspect the installed FaceHUB version: " + error.getMessage());
        }
    }

    private boolean hasSameSigningIdentity(PackageInfo candidate, PackageInfo installed) throws Exception {
        Signature[] candidateSigners;
        Signature[] installedSigners;
        if (Build.VERSION.SDK_INT >= 28) {
            SigningInfo candidateInfo = candidate.signingInfo;
            SigningInfo installedInfo = installed.signingInfo;
            if (candidateInfo == null || installedInfo == null ||
                    candidateInfo.hasMultipleSigners() != installedInfo.hasMultipleSigners()) return false;
            candidateSigners = candidateInfo.getApkContentsSigners();
            installedSigners = installedInfo.getApkContentsSigners();
        } else {
            candidateSigners = candidate.signatures;
            installedSigners = installed.signatures;
        }
        if (candidateSigners == null || installedSigners == null ||
                candidateSigners.length != installedSigners.length) return false;
        String[] candidateDigests = new String[candidateSigners.length];
        String[] installedDigests = new String[installedSigners.length];
        for (int i = 0; i < candidateSigners.length; i++) {
            candidateDigests[i] = signatureDigest(candidateSigners[i]);
            installedDigests[i] = signatureDigest(installedSigners[i]);
        }
        Arrays.sort(candidateDigests);
        Arrays.sort(installedDigests);
        return Arrays.equals(candidateDigests, installedDigests);
    }

    private String signatureDigest(Signature signature) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(signature.toByteArray());
        StringBuilder result = new StringBuilder();
        for (byte value : digest) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }

    private long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private String sha256(InputStream input) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[64 * 1024];
        int count;
        while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        StringBuilder result = new StringBuilder();
        for (byte value : digest.digest()) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }

    private String sha256File(File file) throws Exception {
        try (InputStream input = new java.io.FileInputStream(file)) {
            return sha256(input);
        }
    }


    @PluginMethod
    public void downloadAndVerify(PluginCall call) {
        // Capture application-scoped state before background work. The Activity can
        // be recreated while a large APK is downloading; filesystem and PackageManager
        // access must not depend on a live Plugin Activity.
        final Context appContext = getContext() == null ? null : getContext().getApplicationContext();
        if (appContext == null) {
            call.reject("FaceHUB is not attached. Reopen the app and retry the update download.");
            return;
        }
        String rawUrl = call.getString("url");
        String expected = call.getString("sha256");
        if (rawUrl == null || expected == null || !expected.matches("(?i)[a-f0-9]{64}")) {
            call.reject("A release APK URL and valid SHA-256 checksum are required.");
            return;
        }
        IO.execute(() -> {
            File temp = new File(appContext.getFilesDir(), APK_NAME + ".part");
            File target = savedApk(appContext);
            HttpURLConnection connection = null;
            try {
                URL url = new URL(rawUrl);
                if (!"https".equalsIgnoreCase(url.getProtocol()) ||
                        !("github.com".equalsIgnoreCase(url.getHost()) ||
                          "objects.githubusercontent.com".equalsIgnoreCase(url.getHost()) ||
                          "release-assets.githubusercontent.com".equalsIgnoreCase(url.getHost()))) {
                    throw new SecurityException("Only HTTPS GitHub release assets are allowed.");
                }
                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(20000);
                connection.setReadTimeout(30000);
                connection.setRequestProperty("User-Agent", "FaceHUB-Android-Updater");
                connection.connect();
                int status = connection.getResponseCode();
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new IllegalStateException("APK download failed with HTTP " + status);
                }
                URL finalUrl = connection.getURL();
                String host = finalUrl.getHost().toLowerCase(Locale.ROOT);
                if (!"https".equalsIgnoreCase(finalUrl.getProtocol()) ||
                        !(host.equals("github.com") || host.equals("objects.githubusercontent.com") ||
                          host.equals("release-assets.githubusercontent.com"))) {
                    throw new SecurityException("GitHub redirected the APK download to an untrusted host.");
                }
                long length = connection.getContentLengthLong();
                if (length > MAX_APK_BYTES) throw new IllegalStateException("APK exceeds the 300 MB safety limit.");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long total = 0;
                byte[] buffer = new byte[64 * 1024];
                try (InputStream in = connection.getInputStream();
                     FileOutputStream out = new FileOutputStream(temp)) {
                    int count;
                    while ((count = in.read(buffer)) != -1) {
                        total += count;
                        if (total > MAX_APK_BYTES) throw new IllegalStateException("APK exceeds the 300 MB safety limit.");
                        digest.update(buffer, 0, count);
                        out.write(buffer, 0, count);
                    }
                    out.getFD().sync();
                }
                StringBuilder actual = new StringBuilder();
                for (byte b : digest.digest()) actual.append(String.format(Locale.ROOT, "%02x", b & 0xff));
                if (!actual.toString().equalsIgnoreCase(expected)) {
                    throw new SecurityException("Downloaded APK SHA-256 does not match the release checksum.");
                }
                if (total == 0) throw new IllegalStateException("Downloaded APK is empty.");
                int signatureFlags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
                PackageInfo candidate = appContext.getPackageManager()
                        .getPackageArchiveInfo(temp.getAbsolutePath(), signatureFlags);
                if (candidate == null || !appContext.getPackageName().equals(candidate.packageName)) {
                    throw new SecurityException("Downloaded file is not a FaceHUB APK.");
                }
                PackageInfo installed = appContext.getPackageManager()
                        .getPackageInfo(appContext.getPackageName(), signatureFlags);
                if (!hasSameSigningIdentity(candidate, installed)) {
                    throw new SecurityException("Downloaded APK is not signed with the installed FaceHUB production certificate.");
                }
                long candidateCode = versionCode(candidate);
                long installedCode = versionCode(installed);
                if (candidateCode <= installedCode) {
                    throw new IllegalStateException("Downloaded APK is not newer than the installed FaceHUB version.");
                }
                File backup = new File(target.getParentFile(), APK_NAME + ".previous");
                if (backup.exists() && !backup.delete()) {
                    throw new IllegalStateException("Could not clear the previous update backup.");
                }
                if (target.exists() && !target.renameTo(backup)) {
                    throw new IllegalStateException("Could not preserve the previous verified APK.");
                }
                if (!temp.renameTo(target)) {
                    if (backup.exists()) backup.renameTo(target);
                    throw new IllegalStateException("Could not save the newly verified APK; previous update was restored.");
                }
                if (backup.exists()) backup.delete();
                JSObject out = new JSObject();
                out.put("verified", true);
                out.put("size", total);
                out.put("sha256", actual.toString());
                out.put("versionCode", candidateCode);
                call.resolve(out);
            } catch (Exception error) {
                // Keep any previously verified APK; remove only the incomplete temporary download.
                if (temp.exists()) temp.delete();
                call.reject(error.getMessage() == null ? "APK download or verification failed." : error.getMessage());
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    @PluginMethod
    public void install(PluginCall call) {
        // Capture lifecycle-bound objects before dispatching background work. Capacitor may
        // detach the plugin while the APK is being hashed or staged.
        final Activity activity = getActivity();
        final Context appContext = getContext();
        if (activity == null || appContext == null) {
            call.reject("FaceHUB is not attached to an active screen. Reopen the app and retry installation.");
            return;
        }
        // All APK disk I/O, package parsing and hashing must stay off Android's UI thread.
        IO.execute(() -> {
            File updatesDir = new File(appContext.getFilesDir(), "updates");
            if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                call.reject("Could not access FaceHUB's saved update folder.");
                return;
            }
            File apk = new File(updatesDir, APK_NAME);
            if (!apk.isFile() || apk.length() == 0) {
                call.reject("No verified update APK is saved. Download the update first.");
                return;
            }
            try {
                int signatureFlags = Build.VERSION.SDK_INT >= 28
                        ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
                PackageInfo candidate = appContext.getPackageManager()
                        .getPackageArchiveInfo(apk.getAbsolutePath(), signatureFlags);
                PackageInfo installed = appContext.getPackageManager()
                        .getPackageInfo(appContext.getPackageName(), signatureFlags);
                if (candidate == null || !appContext.getPackageName().equals(candidate.packageName) ||
                        !hasSameSigningIdentity(candidate, installed) ||
                        versionCode(candidate) <= versionCode(installed)) {
                    call.reject("The saved APK is not a newer FaceHUB update.");
                    return;
                }

                // Preserve the verified source in files/updates for retry after cancellation/failure.
                File stagingDir = new File(appContext.getCacheDir(), "facehub-update");
                if (!stagingDir.exists() && !stagingDir.mkdirs()) {
                    throw new IllegalStateException("Could not create the private installer staging directory.");
                }
                File stagedTemp = new File(stagingDir, APK_NAME + ".part");
                File stagedApk = new File(stagingDir, APK_NAME);
                if (stagedTemp.exists() && !stagedTemp.delete()) {
                    throw new IllegalStateException("Could not clear the incomplete installer staging file.");
                }
                try (InputStream in = new java.io.FileInputStream(apk);
                     FileOutputStream out = new FileOutputStream(stagedTemp)) {
                    byte[] buffer = new byte[64 * 1024];
                    int count;
                    long copied = 0;
                    while ((count = in.read(buffer)) != -1) {
                        copied += count;
                        if (copied > MAX_APK_BYTES) {
                            throw new IllegalStateException("Saved update exceeds the APK safety limit.");
                        }
                        out.write(buffer, 0, count);
                    }
                    out.getFD().sync();
                    if (copied != apk.length()) {
                        throw new IllegalStateException("Installer staging copy is incomplete.");
                    }
                }

                PackageInfo installedForStaging = appContext.getPackageManager()
                        .getPackageInfo(appContext.getPackageName(), signatureFlags);
                PackageInfo originalForStaging = appContext.getPackageManager()
                        .getPackageArchiveInfo(apk.getAbsolutePath(), signatureFlags);
                PackageInfo staged = appContext.getPackageManager()
                        .getPackageArchiveInfo(stagedTemp.getAbsolutePath(), signatureFlags);
                if (originalForStaging == null || staged == null ||
                        !appContext.getPackageName().equals(staged.packageName) ||
                        !hasSameSigningIdentity(originalForStaging, installedForStaging) ||
                        !hasSameSigningIdentity(staged, installedForStaging) ||
                        versionCode(staged) != versionCode(originalForStaging)) {
                    stagedTemp.delete();
                    throw new SecurityException("Installer staging copy failed APK identity verification.");
                }
                if (stagedApk.exists() && !stagedApk.delete()) {
                    stagedTemp.delete();
                    throw new IllegalStateException("Could not replace the previous installer staging file.");
                }
                if (!stagedTemp.renameTo(stagedApk)) {
                    stagedTemp.delete();
                    throw new IllegalStateException("Could not finalize the private installer staging copy.");
                }

                String sourceDigest = sha256File(apk);
                String stagedDigest = sha256File(stagedApk);
                if (!sourceDigest.equals(stagedDigest)) {
                    stagedApk.delete();
                    throw new SecurityException("Installer staging copy checksum does not match the saved verified APK.");
                }
                Uri uri = FileProvider.getUriForFile(appContext,
                        appContext.getPackageName() + ".updates.fileprovider", stagedApk);
                String providerDigest;
                try (InputStream providerStream = appContext.getContentResolver().openInputStream(uri)) {
                    if (providerStream == null) {
                        throw new IllegalStateException("Android could not open the private installer content URI.");
                    }
                    providerDigest = sha256(providerStream);
                }
                if (!sourceDigest.equals(providerDigest)) {
                    stagedApk.delete();
                    throw new SecurityException("FileProvider returned APK bytes that do not match the verified update.");
                }

                // Only UI/navigation work is posted back to the Android main thread.
                activity.runOnUiThread(() -> {
                    // Do not launch Android's installer from a stale/destroyed Activity.
                    if (activity.isFinishing() || (Build.VERSION.SDK_INT >= 17 && activity.isDestroyed())) {
                        call.reject("FaceHUB closed before the installer could open. Your verified APK is saved; tap Retry install.");
                        return;
                    }
                    try {
                        if (Build.VERSION.SDK_INT >= 26 &&
                                !appContext.getPackageManager().canRequestPackageInstalls()) {
                            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + appContext.getPackageName()));
                            // Launch settings from the same live Activity that initiated
                            // the update. This keeps Android's permission round-trip tied
                            // to FaceHUB's foreground task on API 26+.
                            activity.startActivity(settings);
                            JSObject permission = new JSObject();
                            permission.put("permissionRequired", true);
                            call.resolve(permission);
                            return;
                        }
                        // ACTION_VIEW with the APK MIME type is broadly handled by OEM
                        // package installers, including Samsung's installer.
                        // ACTION_INSTALL_PACKAGE is not consistently routed by OEM
                        // installers when the APK is supplied through a content:// URI.
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(uri, "application/vnd.android.package-archive");
                        intent.setClipData(ClipData.newRawUri("FaceHUB update APK", uri));
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        // Keep launch in the foreground Activity task so Android receives
                        // the temporary FileProvider read grant for the exact content URI.
                        if (intent.resolveActivity(appContext.getPackageManager()) == null) {
                            throw new IllegalStateException("No Android package installer can handle an APK content URI.");
                        }
                        activity.startActivity(intent);
                        JSObject result = new JSObject();
                        result.put("installerLaunched", true);
                        call.resolve(result);
                    } catch (Exception error) {
                        call.reject(error.getMessage() == null
                                ? "Could not launch Android's package installer." : error.getMessage());
                    }
                });
            } catch (Exception error) {
                call.reject(error.getMessage() == null
                        ? "Could not prepare the verified APK for installation." : error.getMessage());
            }
        });
    }

    @PluginMethod
    public void discard(PluginCall call) {
        File apk = savedApk();
        boolean removed = !apk.exists() || apk.delete();
        if (removed) call.resolve(); else call.reject("Could not remove the saved update APK.");
    }

    private File savedApk() {
        return savedApk(getContext());
    }

    private File savedApk(Context context) {
        File dir = new File(context.getFilesDir(), "updates");
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, APK_NAME);
    }
}
