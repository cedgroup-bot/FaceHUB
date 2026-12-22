#!/usr/bin/env bash
set -Eeuo pipefail

PACKAGE="com.facehub.app"
BASELINE="${FACEHUB_BASELINE_APK:?FACEHUB_BASELINE_APK is required}"
UPDATE="${FACEHUB_UPDATE_APK:?FACEHUB_UPDATE_APK is required}"
EXPECTED_VERSION="${FACEHUB_EXPECTED_VERSION:?FACEHUB_EXPECTED_VERSION is required}"
EXPECTED_VERSION_CODE="${FACEHUB_EXPECTED_VERSION_CODE:?FACEHUB_EXPECTED_VERSION_CODE is required}"
EXPECTED_CERT="$(printf '%s' "${FACEHUB_EXPECTED_CERT_SHA256:?FACEHUB_EXPECTED_CERT_SHA256 is required}" | tr -d ':[:space:]' | tr '[:upper:]' '[:lower:]')"
BUILD_TOOLS="$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)"
AAPT="$BUILD_TOOLS/aapt"
APKSIGNER="$BUILD_TOOLS/apksigner"

diagnostics() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::error::Production-signed in-place update test failed (exit $status)."
    echo "::group::Update test diagnostics"
    adb devices -l || true
    adb shell dumpsys package "$PACKAGE" | tail -n 120 || true
    adb logcat -d -b all -v threadtime -t 800 || true
    echo "::endgroup::"
  fi
  exit "$status"
}
trap diagnostics EXIT

test -s "$BASELINE"
test -s "$UPDATE"
[[ "$EXPECTED_CERT" =~ ^[0-9a-f]{64}$ ]]

verify_apk() {
  local apk="$1"
  local expected_code="$2"
  local expected_version="$3"
  "$APKSIGNER" verify --verbose "$apk"
  local cert
  cert="$("$APKSIGNER" verify --print-certs "$apk" | sed -n 's/.*certificate SHA-256 digest: //p' | head -1 | tr -d ':[:space:]' | tr '[:upper:]' '[:lower:]')"
  [ "$cert" = "$EXPECTED_CERT" ] || { echo "::error::APK signing certificate does not match the pinned production certificate."; return 1; }
  local badging
  badging="$("$AAPT" dump badging "$apk")"
  printf '%s\n' "$badging" | grep -q "package: name='$PACKAGE'"
  if [ -n "$expected_code" ]; then
    printf '%s\n' "$badging" | grep -q "versionCode='$expected_code'"
  fi
  if [ -n "$expected_version" ]; then
    printf '%s\n' "$badging" | grep -q "versionName='$expected_version'"
  fi
  printf '%s\n' "$badging" | grep "package: name='$PACKAGE'"
}

BASE_CODE="$( "$AAPT" dump badging "$BASELINE" | sed -n "s/.*versionCode='\\([^']*\\)'.*/\\1/p" | head -1)"
NEW_CODE="$( "$AAPT" dump badging "$UPDATE" | sed -n "s/.*versionCode='\\([^']*\\)'.*/\\1/p" | head -1)"
[ -n "$BASE_CODE" ] && [ -n "$NEW_CODE" ]
[ "$NEW_CODE" -gt "$BASE_CODE" ] || { echo "::error::Update versionCode $NEW_CODE must exceed baseline $BASE_CODE."; exit 1; }

echo "Baseline APK:"
verify_apk "$BASELINE" "$BASE_CODE" ""
echo "Update APK:"
verify_apk "$UPDATE" "$EXPECTED_VERSION_CODE" "$EXPECTED_VERSION"

adb install "$BASELINE"
adb shell monkey -p "$PACKAGE" 1
sleep 5
BASE_DATA_DIR="$(adb shell dumpsys package "$PACKAGE" | sed -n 's/.*dataDir=\([^ ]*\).*/\1/p' | head -1)"
[ -n "$BASE_DATA_DIR" ] || { echo "::error::Could not read installed baseline app data directory."; exit 1; }

echo "Applying the new production-signed APK over the installed baseline without uninstalling."
adb install -r "$UPDATE"
UPDATED_DATA_DIR="$(adb shell dumpsys package "$PACKAGE" | sed -n 's/.*dataDir=\([^ ]*\).*/\1/p' | head -1)"
[ "$UPDATED_DATA_DIR" = "$BASE_DATA_DIR" ] || { echo "::error::App data directory changed during in-place update."; exit 1; }

INSTALLED_VERSION="$(adb shell dumpsys package "$PACKAGE" | grep -m1 -E 'versionName=' | sed -n 's/.*versionName=\([^ ]*\).*/\1/p' | tr -d '\r')"
[ "$INSTALLED_VERSION" = "$EXPECTED_VERSION" ] || { echo "::error::Installed version is '$INSTALLED_VERSION', expected '$EXPECTED_VERSION'."; exit 1; }

adb shell am force-stop "$PACKAGE"
adb logcat -c || true
adb shell monkey -p "$PACKAGE" 1
APP_PID=""
for attempt in $(seq 1 30); do
  APP_PID="$(adb shell pidof "$PACKAGE" 2>/dev/null | tr -d '\r' | awk '{print $1}')"
  if [ -n "$APP_PID" ]; then break; fi
  sleep 2
done
[ -n "$APP_PID" ] || { echo "::error::Updated FaceHUB process did not start."; exit 1; }
sleep 15
CURRENT_PID="$(adb shell pidof "$PACKAGE" 2>/dev/null | tr -d '\r' | awk '{print $1}')"
[ "$CURRENT_PID" = "$APP_PID" ] || { echo "::error::Updated FaceHUB process did not remain stable for 15 seconds."; exit 1; }

echo "PASS: production-signed in-place update $BASE_CODE -> $NEW_CODE ($EXPECTED_VERSION), certificate matched, app data directory preserved, and app remained alive."
