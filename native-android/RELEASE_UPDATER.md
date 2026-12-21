# FaceHUB production APK updater

The Android build workflow copies `ReleaseUpdatePlugin.java` into the generated Capacitor Android project, registers it in `MainActivity`, and configures a private AndroidX `FileProvider`.

## Release contract

- The package ID remains `com.facehub.app`.
- The app version name remains the `package.json` version (`1.1.0`).
- Android `versionCode` is the GitHub Actions run number.
- A manually dispatched workflow creates a GitHub Release tagged `v1.1.0-build.<run-number>` only after the APK signature matches `FACEHUB_RELEASE_CERT_SHA256`.
- Each release contains `FaceHUB.apk` and `FaceHUB.apk.sha256`.

## Client behavior

- Check the latest GitHub Release at app launch and resume.
- Offer the update to the user; never silently install.
- Download to the app cache and verify SHA-256 before opening Android Package Installer.
- Reuse a verified cached APK after cancellation or install-permission setup.
- Android Package Installer enforces package/signature compatibility with the currently installed app.

## Required validation before merge or release

1. Complete the Android Gradle build and inspect Java/manifest merge output.
2. Confirm a manual production build verifies the existing signing certificate and publishes the expected release assets.
3. Install an older production-signed build, publish a newer build with the same certificate, and verify in-app discovery and update.
4. Cancel the installer and confirm the cached verified APK can be retried without downloading again.
5. Test the Android unknown-apps permission flow and resume behavior on a physical device.

A successful debug build does not prove production signing, release publication, or in-place update compatibility.
