#!/usr/bin/env bash
# Inspect the generated APK artifact. Source-template checks alone cannot detect
# missing Capacitor registration, merged manifest entries, or packaged XML.
set -euo pipefail
APK="${1:?Usage: verify-updater-apk.sh path/to/app.apk}"
SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$SDK_ROOT" ] || { echo "::error::Android SDK path is not configured."; exit 1; }
BT="${ANDROID_BUILD_TOOLS:-$(find "$SDK_ROOT/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)}"
AAPT="$BT/aapt"
AAPT2="$BT/aapt2"
[ -x "$AAPT" ] || { echo "::error::aapt was not found in $BT."; exit 1; }
[ -x "$AAPT2" ] || { echo "::error::aapt2 was not found in $BT."; exit 1; }
test -s "$APK"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Inspect the merged manifest and resolve the FileProvider resource reference.
"$AAPT2" dump xmltree "$APK" --file AndroidManifest.xml > "$TMP/manifest.txt"
grep -Fq 'androidx.core.content.FileProvider' "$TMP/manifest.txt" || { echo "::error::FileProvider class missing from merged APK manifest."; exit 1; }
grep -Fq 'com.facehub.app.updates.fileprovider' "$TMP/manifest.txt" || { echo "::error::Updater FileProvider authority missing or incorrect."; exit 1; }
grep -Fq 'android.permission.REQUEST_INSTALL_PACKAGES' "$TMP/manifest.txt" || { echo "::error::REQUEST_INSTALL_PACKAGES missing."; exit 1; }

# D8 may split the application into multiple dex files; inspect every dex entry.
unzip -Z1 "$APK" | grep -E '^classes([0-9]+)?\.dex$' > "$TMP/dex-list.txt" || true
test -s "$TMP/dex-list.txt" || { echo "::error::No DEX bytecode found in APK."; exit 1; }
: > "$TMP/dex-strings.txt"
while IFS= read -r dex; do
  unzip -p "$APK" "$dex" | strings >> "$TMP/dex-strings.txt"
done < "$TMP/dex-list.txt"
grep -Fq 'FaceHUBUpdaterPlugin' "$TMP/dex-strings.txt" || { echo "::error::FaceHUBUpdaterPlugin is absent from all DEX files."; exit 1; }
grep -Fq 'FaceHUBUpdater' "$TMP/dex-strings.txt" || { echo "::error::Capacitor updater plugin name is absent from all DEX files."; exit 1; }

# Do not infer resource presence from ZIP member names. Android's resource table
# is authoritative and aapt resolves compiled binary XML through that table.
RESOURCE_NAME='com.facehub.app:xml/facehub_update_file_paths'
"$AAPT" dump resources "$APK" > "$TMP/resources.txt"
if ! grep -Fq "$RESOURCE_NAME" "$TMP/resources.txt"; then
  echo "::error::Updater FileProvider XML is not registered in the packaged Android resource table."
  echo "Resource-table entries matching FaceHUB/updater/xml:"
  grep -Ei 'facehub|updater|xml/' "$TMP/resources.txt" | head -80 || true
  echo "APK XML ZIP members:"
  unzip -Z1 "$APK" | grep -E '(^|/)res/xml/|resources\.arsc' || true
  exit 1
fi

# Decode through aapt's resource-aware XML dumper. This works with compiled
# binary XML and avoids depending on a particular ZIP member layout.
if ! "$AAPT" dump xmltree "$APK" res/xml/facehub_update_file_paths.xml > "$TMP/paths.txt" 2>"$TMP/paths-error.txt"; then
  echo "::error::Updater XML is present in resources.arsc but could not be decoded by aapt."
  cat "$TMP/paths-error.txt" || true
  grep -F "$RESOURCE_NAME" "$TMP/resources.txt" || true
  exit 1
fi
grep -Fq 'facehub_update_cache' "$TMP/paths.txt" || { echo "::error::Packaged cache FileProvider root missing."; cat "$TMP/paths.txt"; exit 1; }
grep -Fq 'facehub_updates' "$TMP/paths.txt" || { echo "::error::Packaged saved-update FileProvider root missing."; cat "$TMP/paths.txt"; exit 1; }
echo "PASS: generated APK includes updater bytecode, merged provider authority, install permission, and both resource-table-resolved FileProvider roots."
