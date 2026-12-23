#!/usr/bin/env bash
# Android 8 production-signed in-place upgrade smoke test.
# The publisher separately verifies the packaged native updater plugin and
# FileProvider manifest/resource. This test validates API 26 PackageManager
# upgrade compatibility and that Android updates the existing installed package rather than uninstalling and reinstalling it.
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
ADB="${ADB:-$(command -v adb)}"

test -s "$BASELINE_APK"
test -s "$UPDATE_APK"
test -x "$AAPT"
test -x "$APKSIGNER"
test -x "$ADB"

badging() { "$AAPT" dump badging "$1"; }
version_code() { badging "$1" | sed -nE "s/^package:.*versionCode='([0-9]+)'.*/\1/p" | head -1; }
version_name() { badging "$1" | sed -nE "s/^package:.*versionName='([^']*)'.*/\1/p" | head -1; }
package_name() { badging "$1" | sed -nE "s/^package: name='([^']*)'.*/\1/p" | head -1; }
cert_sha() {
  "$APKSIGNER" verify --print-certs "$1" |
    sed -n 's/.*certificate SHA-256 digest: //p' |
    head -1 | tr -d ':[:space:]' | tr '[:upper:]' '[:lower:]'
}
fail() { echo "FAIL: $*" | tee -a "$RESULTS"; exit 1; }
installed_version() {
  # dumpsys output differs across API levels; extract the field independently
  # of the surrounding package-record formatting and CRLF behavior.
  "$ADB" shell dumpsys package "$PACKAGE" 2>/dev/null |
    tr -d '\r' |
    awk '
      /versionName=/ {
        sub(/^.*versionName=/, "")
        sub(/[[:space:]].*$/, "")
        print
        exit
      }
    '
}
package_is_installed() {
  "$ADB" shell pm path "$PACKAGE" 2>/dev/null | tr -d '\r' | grep -q '^package:'
}
wait_for_package() {
  local expected="$1" attempt actual
  for attempt in $(seq 1 45); do
    if package_is_installed; then
      actual="$(installed_version || true)"
      [ "$actual" = "$expected" ] && return 0
    fi
    sleep 2
  done
  echo "Diagnostic: pm path:" >&2
  "$ADB" shell pm path "$PACKAGE" >&2 || true
  echo "Diagnostic: package dump version fields:" >&2
  "$ADB" shell dumpsys package "$PACKAGE" 2>&1 | grep -E 'Package \[|versionCode=|versionName=|firstInstallTime=' >&2 || true
  return 1
}
first_install_time() {
  "$ADB" shell dumpsys package "$PACKAGE" |
    sed -nE 's/.*firstInstallTime=([^[:space:]]+).*/\1/p' | head -1 | tr -d '\r'
}


BASELINE_CODE="$(version_code "$BASELINE_APK")"
UPDATE_CODE="$(version_code "$UPDATE_APK")"
BASELINE_CERT="$(cert_sha "$BASELINE_APK")"
UPDATE_CERT="$(cert_sha "$UPDATE_APK")"
{
  echo "FaceHUB Android 8/API 26 production in-place update validation"
  echo "Package: $(package_name "$BASELINE_APK")"
  echo "Baseline: v$(version_name "$BASELINE_APK") (versionCode $BASELINE_CODE)"
  echo "Update: v$(version_name "$UPDATE_APK") (versionCode $UPDATE_CODE)"
  echo "Expected baseline: v$EXPECTED_BASELINE_VERSION"
  echo "Expected update: v$EXPECTED_UPDATE_VERSION"
  echo "Production certificate SHA-256: $UPDATE_CERT"
} | tee "$RESULTS"

[ "$(package_name "$BASELINE_APK")" = "$PACKAGE" ] || fail "Baseline package mismatch."
[ "$(package_name "$UPDATE_APK")" = "$PACKAGE" ] || fail "Update package mismatch."
[ "$(version_name "$BASELINE_APK")" = "$EXPECTED_BASELINE_VERSION" ] || fail "Baseline must be official FaceHUB v$EXPECTED_BASELINE_VERSION."
[ "$(version_name "$UPDATE_APK")" = "$EXPECTED_UPDATE_VERSION" ] || fail "Update APK must be FaceHUB v$EXPECTED_UPDATE_VERSION."
[ -n "$BASELINE_CODE" ] && [ -n "$UPDATE_CODE" ] || fail "Could not read APK version codes."
[ "$UPDATE_CODE" -gt "$BASELINE_CODE" ] || fail "Update versionCode must be greater than baseline."
[ -n "$BASELINE_CERT" ] && [ "$BASELINE_CERT" = "$UPDATE_CERT" ] || fail "Production signing certificate mismatch."

"$ADB" wait-for-device
"$ADB" shell getprop sys.boot_completed | grep -q 1 || {
  for _ in $(seq 1 60); do
    [ "$("$ADB" shell getprop sys.boot_completed | tr -d '\r')" = "1" ] && break
    sleep 2
  done
}
[ "$("$ADB" shell getprop sys.boot_completed | tr -d '\r')" = "1" ] || fail "Android 8 emulator did not finish booting."

# Start from a clean emulator install, then install the previous official build.
"$ADB" uninstall "$PACKAGE" >/dev/null 2>&1 || true
"$ADB" install "$BASELINE_APK" | tee -a "$RESULTS"
"$ADB" shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
wait_for_package "$EXPECTED_BASELINE_VERSION" || fail "Baseline FaceHUB did not remain installed after launch."
sleep 3
"$ADB" shell pidof "$PACKAGE" >/dev/null 2>&1 || fail "Baseline FaceHUB launcher did not leave a running app process."
BASELINE_FIRST_INSTALL="$(first_install_time)"
[ -n "$BASELINE_FIRST_INSTALL" ] || fail "Could not capture baseline firstInstallTime; same-install identity check would be inconclusive."
echo "Baseline installed; firstInstallTime=$BASELINE_FIRST_INSTALL" | tee -a "$RESULTS"

# This exercises Android 8's real package manager against the production
# signatures and monotonically increasing versionCode. It is intentionally
# not described as a UI-driven FaceHUB plugin test; plugin/manifest wiring is
# independently audited by verify-updater-apk.sh in the publisher workflow.
"$ADB" install -r "$UPDATE_APK" | tee -a "$RESULTS"
wait_for_package "$EXPECTED_UPDATE_VERSION" || fail "Android 8 did not report the target FaceHUB version after in-place upgrade."
UPDATED_FIRST_INSTALL="$(first_install_time)"
[ -n "$UPDATED_FIRST_INSTALL" ] || fail "Could not read firstInstallTime after update."
[ "$UPDATED_FIRST_INSTALL" = "$BASELINE_FIRST_INSTALL" ] || fail "Android appears to have replaced the installed package (firstInstallTime changed from $BASELINE_FIRST_INSTALL to $UPDATED_FIRST_INSTALL)."
"$ADB" shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
sleep 5
wait_for_package "$EXPECTED_UPDATE_VERSION" || fail "Updated FaceHUB did not remain installed after relaunch."
"$ADB" shell pidof "$PACKAGE" >/dev/null 2>&1 || {
  echo "Diagnostic: recent app process/crash information:" | tee -a "$RESULTS"
  "$ADB" logcat -d -t 500 | grep -E 'FATAL EXCEPTION|AndroidRuntime|Process: com.facehub.app|com.facehub.app' | tail -80 | tee -a "$RESULTS" || true
  fail "Updated FaceHUB launcher did not leave a running app process."
}

{
  echo "PASS: Android 8/API 26 accepted the production-signed in-place upgrade."
  echo "PASS: installed version is v$EXPECTED_UPDATE_VERSION."
  echo "PASS: firstInstallTime remained $BASELINE_FIRST_INSTALL; Android kept the same installed package identity without an uninstall/reinstall."
  echo "LIMITATION: this smoke test does not inspect individual app-data records or prove every user record remains intact."
  echo "NOTE: this is a PackageManager upgrade smoke test, not a UI-driven invocation of FaceHUBUpdaterPlugin. The plugin bytecode, FileProvider authority, permission, and resource linkage are checked separately by verify-updater-apk.sh."
} | tee -a "$RESULTS"
