#!/usr/bin/env bash
# Install and cold-start the actual production-signed APK on a clean emulator.
set -Eeuo pipefail

APK="${1:?Usage: install-production-apk-smoke.sh APK_PATH EXPECTED_API_LEVEL}"
EXPECTED_API_LEVEL="${2:?Usage: install-production-apk-smoke.sh APK_PATH EXPECTED_API_LEVEL}"
PACKAGE="com.facehub.app"
RESULTS="${FACEHUB_PRODUCTION_INSTALL_RESULTS:-production-apk-install-api-${EXPECTED_API_LEVEL}.txt}"

diagnostics() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::error::Production APK install/cold-start failed on Android API $EXPECTED_API_LEVEL (exit $status)"
    echo "::group::Production APK Android API $EXPECTED_API_LEVEL diagnostics"
    echo "APK: $APK"
    ls -l "$APK" 2>/dev/null || true
    adb devices -l || true
    adb shell getprop sys.boot_completed || true
    adb shell service check package || true
    adb shell service check activity || true
    adb shell dumpsys package "$PACKAGE" | tail -n 100 || true
    adb logcat -d -b all -v threadtime -t 700 || true
    echo "::endgroup::"
  fi
  exit "$status"
}
trap diagnostics EXIT

[ -s "$APK" ] || { echo "::error::Production APK is missing or empty: $APK"; exit 1; }
for service in package activity; do
  ready=false
  for attempt in $(seq 1 90); do
    if adb shell service check "$service" 2>/dev/null | grep -q found; then
      ready=true
      break
    fi
    sleep 2
  done
  [ "$ready" = true ] || { echo "::error::Android service $service did not become ready."; exit 1; }
done

DEVICE_API="$(adb shell getprop ro.build.version.sdk | tr -d '\r')"
[ "$DEVICE_API" = "$EXPECTED_API_LEVEL" ] || {
  echo "::error::Expected Android API $EXPECTED_API_LEVEL but emulator reports API $DEVICE_API."
  exit 1
}

BUILD_TOOLS="$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)"
BADGING="$("$BUILD_TOOLS/aapt" dump badging "$APK")"
printf '%s\n' "$BADGING" | grep -q "package: name='$PACKAGE'"
printf '%s\n' "$BADGING" | grep -q "sdkVersion:'24'"
SIGNATURE_REPORT="$("$BUILD_TOOLS/apksigner" verify --verbose --print-certs "$APK")"
printf '%s\n' "$SIGNATURE_REPORT" | grep -Fq 'Verified using v2 scheme (APK Signature Scheme v2): true'

{
  echo "Production APK install validation"
  echo "Expected API: $EXPECTED_API_LEVEL"
  echo "APK: $APK"
  printf '%s\n' "$BADGING" | grep '^package:'
  printf '%s\n' "$SIGNATURE_REPORT" | grep -E 'Verified using v[12] scheme|Signer #1 certificate SHA-256 digest'
} | tee "$RESULTS"

adb install -r "$APK" 2>&1 | tee -a "$RESULTS"
adb shell am force-stop "$PACKAGE"
adb logcat -c || true
adb shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 2>&1 | tee -a "$RESULTS"

get_app_pid() {
  adb shell ps 2>/dev/null | awk -v package="$PACKAGE" '$NF == package { print $2; exit }' | tr -d '\r'
}
APP_PID=""
for attempt in $(seq 1 30); do
  APP_PID="$(get_app_pid)"
  [ -n "$APP_PID" ] && break
  sleep 2
done
[ -n "$APP_PID" ] || { echo "::error::Production FaceHUB process did not start."; exit 1; }
sleep 15
CURRENT_PIDS="$(adb shell ps 2>/dev/null | awk -v package="$PACKAGE" '$NF == package { print $2 }' | tr -d '\r')"
case " $CURRENT_PIDS " in
  *" $APP_PID "*) ;;
  *) echo "::error::Production FaceHUB process $APP_PID did not remain alive for 15 seconds (current PIDs: $CURRENT_PIDS)."; exit 1 ;;
esac

echo "PASS: production-signed FaceHUB installed, launched, and remained alive on Android API $EXPECTED_API_LEVEL (PID $APP_PID)." | tee -a "$RESULTS"
