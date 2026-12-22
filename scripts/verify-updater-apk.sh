#!/usr/bin/env bash
# Validate the generated APK, not just the native source files. This catches
# CI generation/registration regressions before any release validation begins.
set -euo pipefail
APK="${1:?Usage: verify-updater-apk.sh app.apk}"
SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$SDK_ROOT" ] || { echo "Android SDK path is not configured."; exit 1; }
BT="${ANDROID_BUILD_TOOLS:-$(find "$SDK_ROOT/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)}"
AAPT="$BT/aapt"
[ -x "$AAPT" ] || { echo "aapt was not found."; exit 1; }
test -s "$APK"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
"$AAPT" dump xmltree "$APK" AndroidManifest.xml > "$TMP/manifest.txt"
# The merged manifest must contain the exact non-exported FileProvider authority.
grep -Fq 'androidx.core.content.FileProvider' "$TMP/manifest.txt" || { echo "Generated APK is missing AndroidX FileProvider."; exit 1; }
grep -Fq 'com.facehub.app.updates.fileprovider' "$TMP/manifest.txt" || { echo "Generated APK has the wrong/missing updater FileProvider authority."; exit 1; }
grep -Fq 'android.permission.REQUEST_INSTALL_PACKAGES' "$TMP/manifest.txt" || { echo "Generated APK is missing REQUEST_INSTALL_PACKAGES."; exit 1; }
# Confirm both native class bytecode and its Capacitor plugin registration survived packaging.
unzip -p "$APK" classes.dex > "$TMP/classes.dex"
strings "$TMP/classes.dex" > "$TMP/dex-strings.txt"
grep -Fq 'FaceHUBUpdaterPlugin' "$TMP/dex-strings.txt" || { echo "Updater plugin class is absent from classes.dex."; exit 1; }
grep -Fq 'FaceHUBUpdater' "$TMP/dex-strings.txt" || { echo "Capacitor updater plugin name is absent from classes.dex."; exit 1; }
# Verify the packaged FileProvider path resource exists and contains both cache and
# saved-update roots (aapt decodes compiled XML from the actual APK).
"$AAPT" dump xmltree "$APK" res/xml/facehub_update_file_paths.xml > "$TMP/paths.txt"
grep -Fq 'facehub_update_cache' "$TMP/paths.txt" || { echo "Packaged FileProvider cache root is missing."; exit 1; }
grep -Fq 'facehub_updates' "$TMP/paths.txt" || { echo "Packaged FileProvider saved-update root is missing."; exit 1; }
echo "PASS: generated APK contains updater bytecode, FileProvider authority, install permission, and both packaged provider roots."
