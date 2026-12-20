package com.facehub.updater;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;

import androidx.core.content.FileProvider;

import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "FaceHUBUpdater")
public class FaceHUBUpdaterPlugin extends Plugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile File verifiedApk;

    @PluginMethod
    public void getInstalledInfo(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(
                getContext().getPackageName(),
                Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES
            );
            JSObject result = new JSObject();
            result.put("packageName", getContext().getPackageName());
            if (Build.VERSION.SDK_INT >= 28) result.put("versionCode", info.getLongVersionCode());
            else result.put("versionCode", info.versionCode);
            result.put("versionName", info.versionName == null ? "" : info.versionName);
            result.put("signingCertificateSha256", installedCertificateDigest(info));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to read installed app identity", error);
        }
    }

    @PluginMethod
    public void canInstallPackages(PluginCall call) {
        JSObject result = new JSObject();
        result.put("allowed", Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(result);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls()) {
            call.resolve();
            return;
        }
        Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getActivity().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void downloadVerifiedApk(PluginCall call) {
        String url = call.getString("url");
        String expectedSha256 = call.getString("sha256");
        String expectedCertificate = call.getString("certificateSha256");
        long expectedSize = call.getLong("sizeBytes", -1L);
        long versionCode = call.getLong("versionCode", -1L);
        if (url == null || expectedSha256 == null || expectedCertificate == null ||
            !url.startsWith("https://") || !expectedSha256.matches("(?i)[a-f0-9]{64}") ||
            !expectedCertificate.matches("(?i)[a-f0-9]{64}") ||
            expectedSize < 1 || expectedSize > 250L * 1024L * 1024L || versionCode < 1) {
            call.reject("Invalid or incomplete update download parameters");
            return;
        }
        executor.execute(() -> {
            HttpURLConnection connection = null;
            File temp = null;
            try {
                File directory = new File(getContext().getFilesDir(), "facehub-updates");
                if (!directory.exists() && !directory.mkdirs()) throw new Exception("Unable to create update cache");
                File cached = new File(directory, "FaceHUB-" + versionCode + ".apk");
                if (cached.isFile()) {
                    try {
                        verifyCachedApk(cached, versionCode, expectedSha256, expectedCertificate);
                        verifiedApk = cached;
                        JSObject cachedResult = new JSObject();
                        cachedResult.put("verified", true);
                        cachedResult.put("path", cached.getName());
                        cachedResult.put("sizeBytes", cached.length());
                        cachedResult.put("sha256", expectedSha256);
                        cachedResult.put("versionCode", versionCode);
                        call.resolve(cachedResult);
                        return;
                    } catch (Exception staleCache) {
                        if (!cached.delete()) throw new Exception("Cached APK is invalid and could not be removed");
                    }
                }
                connection = openHttpsDownloadConnection(new URL(url));
                int status = connection.getResponseCode();
                if (status != HttpURLConnection.HTTP_OK) throw new Exception("Download server returned HTTP " + status);
                String contentType = connection.getContentType();
                if (contentType != null && !contentType.toLowerCase().contains("application/vnd.android.package-archive") &&
                    !contentType.toLowerCase().contains("application/octet-stream")) {
                    throw new Exception("Unexpected APK content type");
                }
                long contentLength = connection.getContentLengthLong();
                if (contentLength > 0 && contentLength != expectedSize) throw new Exception("APK size does not match release manifest");
                temp = new File(directory, "FaceHUB-" + versionCode + ".apk.part");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long total = 0;
                try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(temp, false)) {
                    byte[] buffer = new byte[64 * 1024];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        total += count;
                        if (total > expectedSize || total > 250L * 1024L * 1024L) throw new Exception("APK exceeds expected size");
                        digest.update(buffer, 0, count);
                        output.write(buffer, 0, count);
                        JSObject progress = new JSObject();
                        progress.put("downloadedBytes", total);
                        progress.put("totalBytes", expectedSize);
                        notifyListeners("downloadProgress", progress);
                    }
                    output.getFD().sync();
                }
                if (total != expectedSize) throw new Exception("Downloaded APK size does not match manifest");
                String actualSha = toHex(digest.digest());
                if (!actualSha.equalsIgnoreCase(expectedSha256)) throw new Exception("APK SHA-256 verification failed");
                PackageInfo archive = getContext().getPackageManager().getPackageArchiveInfo(
                    temp.getAbsolutePath(),
                    Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES
                );
                if (archive == null || !getContext().getPackageName().equals(archive.packageName)) {
                    throw new Exception("Downloaded APK is not the FaceHUB package");
                }
                if (Build.VERSION.SDK_INT >= 28 && archive.getLongVersionCode() != versionCode) {
                    throw new Exception("APK versionCode does not match manifest");
                }
                if (Build.VERSION.SDK_INT < 28 && archive.versionCode != versionCode) {
                    throw new Exception("APK versionCode does not match manifest");
                }
                String apkCert = archiveCertificateDigest(archive);
                if (apkCert == null || !apkCert.equalsIgnoreCase(expectedCertificate)) {
                    throw new Exception("APK signing certificate does not match installed release identity");
                }
                File verified = new File(directory, "FaceHUB-" + versionCode + ".apk");
                if (verified.exists() && !verified.delete()) throw new Exception("Unable to replace stale verified APK");
                if (!temp.renameTo(verified)) throw new Exception("Unable to finalize verified APK");
                verifiedApk = verified;
                JSObject result = new JSObject();
                result.put("verified", true);
                result.put("path", verified.getName());
                result.put("sizeBytes", total);
                result.put("sha256", actualSha);
                result.put("versionCode", versionCode);
                call.resolve(result);
            } catch (Exception error) {
                if (temp != null && temp.exists()) temp.delete();
                call.reject("Update download/verification failed: " + error.getMessage(), error);
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    @PluginMethod
    public void installVerifiedApk(PluginCall call) {
        long versionCode = call.getLong("versionCode", -1L);
        String expectedSha = call.getString("sha256");
        String expectedCertificate = call.getString("certificateSha256");
        if (versionCode < 1 || expectedSha == null || expectedCertificate == null ||
            !expectedSha.matches("(?i)[a-f0-9]{64}") || !expectedCertificate.matches("(?i)[a-f0-9]{64}")) {
            call.reject("Install request is missing trusted release metadata.");
            return;
        }
        File directory = new File(getContext().getFilesDir(), "facehub-updates");
        File apk = new File(directory, "FaceHUB-" + versionCode + ".apk");
        try {
            if (!apk.isFile() || apk.length() == 0) {
                call.reject("No cached verified APK is available. Download it first.");
                return;
            }
            verifyCachedApk(apk, versionCode, expectedSha, expectedCertificate);
            verifiedApk = apk;
            if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
                call.reject("Allow FaceHUB to install unknown apps in Android settings first.");
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(),
                getContext().getPackageName() + ".facehub-updates.fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE);
            intent.setData(uri);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra(Intent.EXTRA_RETURN_RESULT, true);
            startActivityForResult(call, intent, "handleInstallResult");
        } catch (Exception error) {
            call.reject("Unable to verify or open cached APK: " + error.getMessage(), error);
        }
    }

    @ActivityCallback
    private void handleInstallResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_OK) {
            File apk = verifiedApk;
            if (apk != null && apk.exists()) apk.delete();
            verifiedApk = null;
            JSObject installResult = new JSObject();
            installResult.put("installed", true);
            call.resolve(installResult);
        } else {
            // Keep the verified APK so the user can retry without downloading it again.
            call.reject("Installation was cancelled or did not complete. The verified APK has been kept for retry.");
        }
    }

    /**
     * Follow a small, bounded number of HTTPS redirects. Supabase Storage may
     * redirect public-object downloads to its storage/CDN host. Redirects are
     * safe here because the final bytes must still match the signed manifest's
     * exact SHA-256, package, version, and signing-certificate identity.
     */
    private HttpURLConnection openHttpsDownloadConnection(URL initialUrl) throws Exception {
        URL current = initialUrl;
        for (int redirects = 0; redirects <= 5; redirects++) {
            if (!"https".equalsIgnoreCase(current.getProtocol()) ||
                current.getHost() == null || current.getHost().isEmpty() ||
                current.getUserInfo() != null) {
                throw new Exception("APK download redirect must use a valid HTTPS URL");
            }
            HttpURLConnection candidate = (HttpURLConnection) current.openConnection();
            candidate.setConnectTimeout(15000);
            candidate.setReadTimeout(30000);
            candidate.setInstanceFollowRedirects(false);
            int status = candidate.getResponseCode();
            if (status == HttpURLConnection.HTTP_MOVED_PERM ||
                status == HttpURLConnection.HTTP_MOVED_TEMP ||
                status == HttpURLConnection.HTTP_SEE_OTHER ||
                status == 307 || status == 308) {
                String location = candidate.getHeaderField("Location");
                candidate.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new Exception("Download redirect did not include a destination");
                }
                if (redirects == 5) throw new Exception("APK download exceeded the redirect limit");
                current = new URL(current, location);
                continue;
            }
            return candidate;
        }
        throw new Exception("APK download exceeded the redirect limit");
    }

    private void verifyCachedApk(File apk, long versionCode, String expectedSha, String expectedCertificate) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(apk)) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        if (!toHex(digest.digest()).equalsIgnoreCase(expectedSha)) throw new Exception("Cached APK SHA-256 mismatch");
        PackageInfo archive = getContext().getPackageManager().getPackageArchiveInfo(
            apk.getAbsolutePath(),
            Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES
        );
        if (archive == null || !getContext().getPackageName().equals(archive.packageName)) {
            throw new Exception("Cached APK package identity mismatch");
        }
        long archiveVersion = Build.VERSION.SDK_INT >= 28 ? archive.getLongVersionCode() : archive.versionCode;
        if (archiveVersion != versionCode) throw new Exception("Cached APK versionCode mismatch");
        String cert = archiveCertificateDigest(archive);
        if (cert == null || !cert.equalsIgnoreCase(expectedCertificate)) {
            throw new Exception("Cached APK signing certificate mismatch");
        }
    }

    @PluginMethod
    public void clearVerifiedApk(PluginCall call) {
        File apk = verifiedApk;
        if (apk != null && apk.exists()) apk.delete();
        verifiedApk = null;
        call.resolve();
    }

    private String installedCertificateDigest(PackageInfo info) throws Exception {
        if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) {
            android.content.pm.Signature[] certs = info.signingInfo.getApkContentsSigners();
            return certs.length == 0 ? null : signatureDigest(certs[0]);
        }
        if (info.signatures != null && info.signatures.length > 0) {
            return toHex(MessageDigest.getInstance("SHA-256").digest(info.signatures[0].toByteArray()));
        }
        return null;
    }

    private String archiveCertificateDigest(PackageInfo info) throws Exception {
        if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) {
            android.content.pm.Signature[] certs = info.signingInfo.getApkContentsSigners();
            return certs.length == 0 ? null : signatureDigest(certs[0]);
        }
        if (info.signatures != null && info.signatures.length > 0) {
            return toHex(MessageDigest.getInstance("SHA-256").digest(info.signatures[0].toByteArray()));
        }
        return null;
    }

    private String signatureDigest(android.content.pm.Signature signature) throws Exception {
        return toHex(MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()));
    }

    private String toHex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) out.append(String.format(java.util.Locale.US, "%02x", value & 0xff));
        return out.toString();
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
        super.handleOnDestroy();
    }
}
