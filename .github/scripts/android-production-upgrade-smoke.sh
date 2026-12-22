#!/usr/bin/env bash
set -Eeuo pipefail

# This legacy helper previously used `adb install -r` to simulate an in-place
# update. That bypasses FaceHUBUpdaterPlugin, FileProvider URI grants, Android 8+
# unknown-source permission recovery, and the in-app retry flow. It is not a
# valid updater end-to-end test and must never be used as a publishing gate.
#
# Keep this file fail-closed so future workflow edits cannot accidentally restore
# the false-positive package-manager-only test. The canonical release gate is
# scripts/test-production-update.sh, which also intentionally blocks publishing
# until a real API 26 app-driven installer harness is available.

echo "::error::Legacy Android upgrade smoke test is disabled: adb install -r does not test FaceHUB's in-app updater."
echo "Required: invoke FaceHUBUpdaterPlugin from the installed baseline app, exercise FileProvider and ACTION_INSTALL_PACKAGE on API 26, then verify the resulting installed version and preserved app data."
exit 1
