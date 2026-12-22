# FaceHUB official Android publishing

This is the release runbook for the official, production-signed Android APK. The publishing workflow is intentionally separate from normal PR and debug builds.

## Where to publish

Open **GitHub → Actions → FaceHUB Official APK Publish → Run workflow**:

The workflow deploys through the GitHub Environment named `facehub-production`. In **Settings → Environments → facehub-production**, configure required reviewers and deployment branch restrictions if you want GitHub to require an additional human approval before the publish job proceeds. The workflow references this environment; the approval policy itself must be configured in repository settings.

- Repository: `cedgroup-bot/FaceHUB`
- Workflow file: `.github/workflows/official-apk-publish.yml`
- Branch: `main` (the publisher checks out the main-branch validation scripts)

## Release sequence

1. Run **FaceHUB Android APK** manually on `main` with production signing secrets available.
2. Wait for the complete run to finish successfully. The `build` job must pass and must upload exactly one non-empty, non-expired `FaceHUB-v1.1.3-release` artifact.
3. Copy that successful workflow run ID into `source_run_id`.
4. Enter `1.1.3` as `version`, enable `confirm_publish`, and dispatch **FaceHUB Official APK Publish**.
5. The publisher checks the source run's workflow, event, branch, completion, build job, source commit version, and release artifact. It then checks APK package/version/minimum SDK and the pinned production certificate, computes SHA-256, and validates an in-place update on Android 8/API 26 against the current published v1.1.2 APK.
6. Only after all checks pass does it create the GitHub release and attach the APK plus checksum.

## Required repository secrets

- `FACEHUB_RELEASE_CERT_SHA256` — SHA-256 fingerprint of the existing production signing certificate.
- `FACEHUB_KEYSTORE_BASE64` — production keystore encoded as Base64.
- `FACEHUB_KEYSTORE_PASSWORD`
- `FACEHUB_KEY_ALIAS`
- `FACEHUB_KEY_PASSWORD`

Do not replace the production keystore or certificate to work around a signing failure. A certificate mismatch must block publication because it can prevent users from updating their installed app in place.

## Safety rules

- Do not use a PR, push, debug-only, failed, in-progress, or expired source build.
- Do not publish if the package is not `com.facehub.app`, the APK version differs from the requested version, or the production certificate does not match.
- Do not publish unless Android 8/API 26 confirms the update installs over v1.1.2 without uninstalling and the app data directory remains intact.
- This workflow refuses to overwrite an existing release tag. A failed run must be corrected and rerun; never upload an unverified APK manually.
- Current target is **v1.1.3**. Do not increment the app version just to retry publishing.

## Output

A successful run creates `v1.1.3` with `FaceHUB-v1.1.3-release.apk` and its `.sha256` checksum. The release is the official download source for the in-app updater.
