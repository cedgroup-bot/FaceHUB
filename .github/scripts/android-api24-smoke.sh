#!/usr/bin/env bash
set -Eeuo pipefail

WORKSPACE="${GITHUB_WORKSPACE:?GITHUB_WORKSPACE is required}"
PACKAGE="com.facehub.app"
EXPECTED_API_LEVEL="${FACEHUB_EXPECTED_API_LEVEL:-24}"
APK="$(find "$WORKSPACE" -type f -path '*/outputs/apk/debug/*.apk' -print -quit)"

diagnostics() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::error::Android API $EXPECTED_API_LEVEL smoke test failed (exit $status)"
    echo "::group::Android API $EXPECTED_API_LEVEL emulator diagnostics"
    echo "APK path: ${APK:-<not found>}"
    if [ -n "${APK:-}" ]; then ls -l "$(dirname "$APK")" || true; fi
    adb devices -l || true
    adb shell getprop sys.boot_completed || true
    adb shell service check package || true
    adb shell service check activity || true
    adb shell dumpsys activity activities | tail -n 100 || true
    adb shell dumpsys package "$PACKAGE" | tail -n 100 || true
    adb logcat -d -b all -v threadtime -t 500 || true
    echo "::endgroup::"
  fi
  exit "$status"
}
trap diagnostics EXIT

if [ -z "$APK" ] || [ ! -s "$APK" ]; then
  echo "::error::Debug APK was not found or is empty under $WORKSPACE."
  find "$WORKSPACE/android" -maxdepth 9 -type f -name '*.apk' -print || true
  exit 1
fi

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

DEVICE_API="$(adb shell getprop ro.build.version.sdk | tr -d '\\r')"
if [ "$DEVICE_API" != "$EXPECTED_API_LEVEL" ]; then
  echo "::error::Expected Android API $EXPECTED_API_LEVEL but emulator reports API $DEVICE_API."
  exit 1
fi

BUILD_TOOLS="$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)"
BADGING="$("$BUILD_TOOLS/aapt" dump badging "$APK")"
printf '%s\n' "$BADGING" | grep -q "package: name='$PACKAGE'"
printf '%s\n' "$BADGING" | grep -q "sdkVersion:'24'"
printf '%s\n' "$BADGING" | grep -q "targetSdkVersion:'36'"

adb install -r "$APK"
adb shell am force-stop "$PACKAGE"
adb logcat -c || true
adb shell monkey -p "$PACKAGE" 1
get_app_pid() {
  adb shell ps 2>/dev/null | awk -v package="$PACKAGE" '$NF == package { print $2; exit }' | tr -d '\r'
}
APP_PID=""
for attempt in $(seq 1 30); do
  APP_PID="$(get_app_pid)"
  if [ -n "$APP_PID" ]; then break; fi
  sleep 2
done
[ -n "$APP_PID" ] || { echo "::error::FaceHUB process did not start."; exit 1; }

echo "FaceHUB started with PID $APP_PID; checking startup stability."
sleep 15
CURRENT_PIDS="$(adb shell ps 2>/dev/null | awk -v package="$PACKAGE" '$NF == package { print $2 }' | tr -d '\r')"
case " $CURRENT_PIDS " in
  *" $APP_PID "*) ;;
  *) echo "::error::FaceHUB process $APP_PID did not remain alive for 15 seconds (current PIDs: $CURRENT_PIDS)."; exit 1 ;;
esac

echo "PASS: FaceHUB installed, launched, and remained alive on Android API $EXPECTED_API_LEVEL (PID $APP_PID)."

