#!/usr/bin/env bash
set -euo pipefail

BASELINE_APK="${1:?Usage: test-production-update.sh BASELINE_APK UPDATE_APK}"
UPDATE_APK="${2:?Usage: test-production-update.sh BASELINE_APK UPDATE_APK}"
PACKAGE="com.facehub.app"
EXPECTED_BASELINE_VERSION="${FACEHUB_EXPECTED_BASELINE_VERSION:-1.1.0}"
EXPECTED_UPDATE_VERSION="${FACEHUB_EXPECTED_UPDATE_VERSION:-1.1.1}"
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
version_code() { badging "$1" | sed -nE "s/^package:.*versionCode='([0-9]+)'.*/\\1/p" | head -1; }
version_name() { badging "$1" | sed -nE "s/^package:.*versionName='([^']*)'.*/\\1/p" | head -1; }
package_name() { badging "$1" | sed -nE "s/^package: name='([^']*)'.*/\\1/p" | head -1; }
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

adb wait-for-device
API_LEVEL="$(adb shell getprop ro.build.version.sdk | tr -d '\\r')"
[ "$API_LEVEL" = "26" ] || { echo "Production update validation must run on Android 8/API 26." | tee -a "$RESULTS"; exit 1; }
adb shell getprop sys.boot_completed | grep -q "1"
adb install "$BASELINE_APK" | tee -a "$RESULTS"
adb shell am force-stop "$PACKAGE"
adb shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 | tee -a "$RESULTS"
sleep 15
BASELINE_PID="$(adb shell pidof "$PACKAGE" | tr -d '\\r')"
[ -n "$BASELINE_PID" ] || { echo "Baseline app did not remain running after cold start." | tee -a "$RESULTS"; exit 1; }
BASELINE_DATA_DIR="$(adb shell dumpsys package "$PACKAGE" | sed -n 's/^[[:space:]]*dataDir=//p' | head -1 | tr -d '\\r')"
[ -n "$BASELINE_DATA_DIR" ] || { echo "Could not read baseline app data directory." | tee -a "$RESULTS"; exit 1; }

adb install -r "$UPDATE_APK" | tee -a "$RESULTS"
UPDATED_CODE="$(adb shell dumpsys package "$PACKAGE" | sed -nE 's/.*versionCode=([0-9]+).*/\\1/p' | head -1 | tr -d '\\r')"
UPDATED_DATA_DIR="$(adb shell dumpsys package "$PACKAGE" | sed -n 's/^[[:space:]]*dataDir=//p' | head -1 | tr -d '\\r')"
[ "$UPDATED_CODE" = "$UPDATE_CODE" ] || { echo "Installed versionCode does not match update APK." | tee -a "$RESULTS"; exit 1; }
[ "$UPDATED_DATA_DIR" = "$BASELINE_DATA_DIR" ] || { echo "App data directory changed during in-place update." | tee -a "$RESULTS"; exit 1; }

adb shell am force-stop "$PACKAGE"
adb shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 | tee -a "$RESULTS"
sleep 15
UPDATED_PID="$(adb shell pidof "$PACKAGE" | tr -d '\\r')"
[ -n "$UPDATED_PID" ] || { echo "Updated app did not remain running after cold start." | tee -a "$RESULTS"; exit 1; }
echo "PASS: production-signed in-place update preserved app data directory and cold-started on Android 8/API 26." | tee -a "$RESULTS"
