#!/usr/bin/env bash
set -euo pipefail

BASELINE_APK="${1:?Usage: test-production-update.sh BASELINE_APK UPDATE_APK}"
UPDATE_APK="${2:?Usage: test-production-update.sh BASELINE_APK UPDATE_APK}"
PACKAGE="com.facehub.app"
EXPECTED_BASELINE_VERSION="${FACEHUB_EXPECTED_BASELINE_VERSION:?FACEHUB_EXPECTED_BASELINE_VERSION must come from the selected stable release}"
EXPECTED_UPDATE_VERSION="${FACEHUB_EXPECTED_UPDATE_VERSION:?FACEHUB_EXPECTED_UPDATE_VERSION must come from the requested APK version}"
RESULTS="${FACEHUB_UPDATE_RESULTS:-facehub-android8-update-validation.txt}"
SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$SDK_ROOT" ] || { echo "Android SDK path is not configured."; exit 1; }
BUILD_TOOLS="${ANDROID_BUILD_TOOLS:-$(find "$SDK_ROOT/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)}"
AAPT="$BUILD_TOOLS/aapt"
APKSIGNER="$BUILD_TOOLS/apksigner"

test -s "$BASELINE_APK"
test -s "$UPDATE_APK"
test -x "$AAPT"
test -x "$APKSIGNER"

badging() { "$AAPT" dump badging "$1"; }
version_code() { badging "$1" | sed -nE "s/^package:.*versionCode='([0-9]+)'.*/\1/p" | head -1; }
version_name() { badging "$1" | sed -nE "s/^package:.*versionName='([^']*)'.*/\1/p" | head -1; }
package_name() { badging "$1" | sed -nE "s/^package: name='([^']*)'.*/\1/p" | head -1; }
cert_sha() {
  "$APKSIGNER" verify --print-certs "$1" |
    sed -n 's/.*certificate SHA-256 digest: //p' |
    head -1 | tr -d ':[:space:]' | tr '[:upper:]' '[:lower:]'
}

BASELINE_CODE="$(version_code "$BASELINE_APK")"
UPDATE_CODE="$(version_code "$UPDATE_APK")"
BASELINE_CERT="$(cert_sha "$BASELINE_APK")"
UPDATE_CERT="$(cert_sha "$UPDATE_APK")"

{
  echo "FaceHUB Android 8 production update validation"
  echo "Package: $(package_name "$BASELINE_APK")"
  echo "Baseline: v$(version_name "$BASELINE_APK") (versionCode $BASELINE_CODE)"
  echo "Update: v$(version_name "$UPDATE_APK") (versionCode $UPDATE_CODE)"
  echo "Expected baseline: v$EXPECTED_BASELINE_VERSION"
  echo "Expected update: v$EXPECTED_UPDATE_VERSION"
  echo "Production certificate SHA-256: $UPDATE_CERT"
} | tee "$RESULTS"

[ "$(package_name "$BASELINE_APK")" = "$PACKAGE" ] || { echo "Baseline package mismatch." | tee -a "$RESULTS"; exit 1; }
[ "$(package_name "$UPDATE_APK")" = "$PACKAGE" ] || { echo "Update package mismatch." | tee -a "$RESULTS"; exit 1; }
[ "$(version_name "$BASELINE_APK")" = "$EXPECTED_BASELINE_VERSION" ] || { echo "Baseline must be the official FaceHUB v$EXPECTED_BASELINE_VERSION APK." | tee -a "$RESULTS"; exit 1; }
[ "$(version_name "$UPDATE_APK")" = "$EXPECTED_UPDATE_VERSION" ] || { echo "Update APK must be FaceHUB v$EXPECTED_UPDATE_VERSION." | tee -a "$RESULTS"; exit 1; }
[ -n "$BASELINE_CODE" ] && [ -n "$UPDATE_CODE" ] || { echo "Could not read APK version codes." | tee -a "$RESULTS"; exit 1; }
[ "$UPDATE_CODE" -gt "$BASELINE_CODE" ] || { echo "Update versionCode must be greater than baseline." | tee -a "$RESULTS"; exit 1; }
[ -n "$BASELINE_CERT" ] && [ "$BASELINE_CERT" = "$UPDATE_CERT" ] || { echo "Production signing certificate mismatch." | tee -a "$RESULTS"; exit 1; }

# IMPORTANT: adb install -r only exercises Android's package manager directly.
# It bypasses FaceHUBUpdaterPlugin, its private-file staging, FileProvider URI grants,
# unknown-source permission recovery, and the app's Retry install path. Treating that
# as an updater E2E test produced a false-positive release gate.
#
# Do not publish until a real app-driven test harness invokes the native plugin on API 26,
# accepts the Android installer UI, and verifies installed version + preserved app data.
echo "BLOCKED: production APK signatures and version metadata match, but this script cannot prove the in-app updater handoff."
echo "Required: API 26 app-driven test of FaceHUBUpdaterPlugin -> FileProvider -> ACTION_INSTALL_PACKAGE."
echo "No adb install -r fallback is permitted as a substitute for that test."
exit 1
