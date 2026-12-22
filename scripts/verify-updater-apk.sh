#!/usr/bin/env bash
# Validate updater integration in the final APK, including builds where AGP
# resource shrinking has collapsed/obfuscated physical res/ filenames.
set -euo pipefail
APK="${1:?Usage: verify-updater-apk.sh path/to/app.apk}"
SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$SDK_ROOT" ] || { echo "::error::Android SDK path is not configured."; exit 1; }
BT="${ANDROID_BUILD_TOOLS:-$(find "$SDK_ROOT/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)}"
AAPT="$BT/aapt"
[ -x "$AAPT" ] || { echo "::error::aapt was not found in $BT."; exit 1; }
test -s "$APK"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Decode the final merged binary manifest. The manifest's resource ID, not a
# ZIP filename, is the authoritative link to the FileProvider XML resource.
"$AAPT" dump xmltree "$APK" AndroidManifest.xml > "$TMP/manifest.txt"
grep -Fq 'androidx.core.content.FileProvider' "$TMP/manifest.txt" || { echo "::error::FileProvider class missing from merged APK manifest."; exit 1; }
grep -Fq 'com.facehub.app.updates.fileprovider' "$TMP/manifest.txt" || { echo "::error::Updater FileProvider authority missing or incorrect."; exit 1; }
grep -Fq 'android.permission.REQUEST_INSTALL_PACKAGES' "$TMP/manifest.txt" || { echo "::error::REQUEST_INSTALL_PACKAGES missing."; exit 1; }
grep -Fq 'android.support.FILE_PROVIDER_PATHS' "$TMP/manifest.txt" || { echo "::error::FileProvider paths metadata missing from merged APK manifest."; exit 1; }

# D8 may split the application into multiple dex files; inspect every dex entry.
unzip -Z1 "$APK" | grep -E '^classes([0-9]+)?\.dex$' > "$TMP/dex-list.txt" || true
test -s "$TMP/dex-list.txt" || { echo "::error::No DEX bytecode found in APK."; exit 1; }
: > "$TMP/dex-strings.txt"
while IFS= read -r dex; do
  unzip -p "$APK" "$dex" | strings >> "$TMP/dex-strings.txt"
done < "$TMP/dex-list.txt"
grep -Fq 'FaceHUBUpdaterPlugin' "$TMP/dex-strings.txt" || { echo "::error::FaceHUBUpdaterPlugin is absent from all DEX files."; exit 1; }
grep -Fq 'FaceHUBUpdater' "$TMP/dex-strings.txt" || { echo "::error::Capacitor updater plugin name is absent from all DEX files."; exit 1; }

# Resource shrinking can rename physical APK members (for example res/-8.xml)
# while retaining the logical resource name/ID in resources.arsc. Never use
# unzip -Z1 | grep 'res/xml/facehub_update_file_paths.xml' as a presence test.
"$AAPT" dump resources "$APK" > "$TMP/resources.txt"
RESOURCE_LINE="$(grep -F 'com.facehub.app:xml/facehub_update_file_paths' "$TMP/resources.txt" | head -1 || true)"
if [ -z "$RESOURCE_LINE" ]; then
  echo "::error::Updater XML logical resource is absent from the packaged Android resource table."
  echo "Relevant packaged resource-table entries:"
  grep -Ei 'facehub|file_provider|xml/' "$TMP/resources.txt" | head -100 || true
  echo "Physical XML members (may be renamed by resource shrinking):"
  unzip -Z1 "$APK" | grep -E '^res/.*\.xml$' | head -100 || true
  exit 1
fi

# Resolve the resource ID from resources.arsc and confirm the merged manifest
# references that same ID. The source XML's exact contents are checked before
# compilation by the native-updater staging step in android-debug.yml.
RESOURCE_ID="$(awk -v name='com.facehub.app:xml/facehub_update_file_paths' '
  $1 == "resource" && index($0, name) { print $2; exit }
' "$TMP/resources.txt")"
if [ -z "$RESOURCE_ID" ]; then
  echo "::error::Could not resolve updater XML resource ID from resources.arsc."
  echo "$RESOURCE_LINE"
  exit 1
fi
if ! grep -Fq "$RESOURCE_ID" "$TMP/manifest.txt"; then
  echo "::error::Merged FileProvider manifest does not reference the packaged updater XML resource ID $RESOURCE_ID."
  grep -A12 -B5 'FILE_PROVIDER_PATHS' "$TMP/manifest.txt" || true
  exit 1
fi

echo "PASS: final APK contains updater plugin bytecode and a FileProvider manifest reference to the logical updater XML resource ($RESOURCE_ID). Physical resource filename obfuscation is supported."
