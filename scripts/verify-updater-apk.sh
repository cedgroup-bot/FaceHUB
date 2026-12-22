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

# Read the merged manifest through AAPT2.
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

# AAPT2's --file lookup is inconsistent for compiled resource entries across
# build-tools revisions. Confirm the exact ZIP entry exists, then inspect its
# compiled Android binary-XML string pool directly instead of asking AAPT2 to
# resolve a source-style resource path.
RESOURCE='res/xml/facehub_update_file_paths.xml'
if ! unzip -Z1 "$APK" | grep -Fxq "$RESOURCE"; then
  echo "::error::Packaged updater FileProvider XML resource is missing: $RESOURCE"
  echo "Available XML resources:"
  unzip -Z1 "$APK" | grep -E '^res/xml/.*\.xml$' || true
  exit 1
fi
unzip -p "$APK" "$RESOURCE" > "$TMP/paths.binary.xml"
test -s "$TMP/paths.binary.xml" || { echo "::error::Packaged updater FileProvider XML resource is empty."; exit 1; }
strings "$TMP/paths.binary.xml" > "$TMP/paths.txt"
grep -Fq 'facehub_update_cache' "$TMP/paths.txt" || { echo "::error::Packaged cache FileProvider root missing."; exit 1; }
grep -Fq 'facehub_updates' "$TMP/paths.txt" || { echo "::error::Packaged saved-update FileProvider root missing."; exit 1; }
echo "PASS: generated APK includes updater bytecode, merged provider authority, install permission, and both packaged FileProvider roots."
