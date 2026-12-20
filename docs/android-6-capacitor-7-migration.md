# Android 6 compatibility migration

## Scope

This branch is an isolated compatibility experiment. The Capacitor 9 application and its release branch remain unchanged.

The selected compatibility line is:

- `@capacitor/core`, `@capacitor/android`, `@capacitor/cli`: 7.6.11
- `@capacitor/app`: 7.1.2
- `@capacitor/push-notifications`: 7.0.7
- Android minimum SDK: API 23 (Android 6.0)
- Android compile/target SDK: 35, as required by Capacitor 7
- Java: 21

The custom FaceHUB updater plugin now declares a Capacitor 7 peer dependency. Its AndroidX Activity dependency is aligned to 1.9.2, the Capacitor 7 baseline.

## Lifecycle and security warning

As of 2026-12-20, Capacitor 7 has passed its published maintenance and extended-support end date (2026-12-08). This branch exists only to evaluate the Android 6 requirement. It must not be treated as a supported long-term production baseline without an explicit security-maintenance plan.

Capacitor 8 does not meet the Android 6 requirement (its documented Android minimum is API 24). Capacitor 9 requires API 26. Capacitor 7 is the current practical Capacitor line for API 23, but is now out of upstream support.

## Validation gates

1. Install dependencies and run the existing JavaScript, update-manifest, and updater checks.
2. Generate a clean Android project with the pinned Capacitor 7 CLI.
3. Sync every native plugin.
4. Confirm the generated app and plugin manifests resolve to minSdk 23.
5. Build the debug APK with JDK 21 and Gradle.
6. Follow with an API 23 emulator/device install, cold-start, authentication, push-registration, updater-download, signature-verification, and installer-handoff test.

A successful Gradle build alone does not prove Android 6 runtime compatibility. No release APK may be published from this branch until the device-level gates pass.

## Release protection

- No version bump.
- No production signing key or secret changes.
- No database migrations.
- No merge to main.
- No production APK publication.
