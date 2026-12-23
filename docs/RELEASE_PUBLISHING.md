# FaceHUB official Android publishing

This runbook describes how to validate and, only after explicit approval, publish a production-signed Android APK. Normal PR and debug builds do not publish releases.

## Source of truth

- Repository: `cedgroup-bot/FaceHUB`
- Package: `com.facehub.app`
- Version: the `version` field in the checked-out `package.json`
- Build workflow: `.github/workflows/android-debug.yml`
- Publisher workflow: `.github/workflows/official-apk-publish.yml`
- Production signing environment: `facehub-production`

Never type a version from an old runbook or an old APK filename. Confirm the version from the exact source commit being built.

## Validation sequence

1. Run **FaceHUB Android APK** on `main` with the production signing secrets configured.
2. Wait for the complete run to succeed. The production build now validates the signed APK on Android API 24, 25, 26, and 33 before uploading its release artifact.
3. Confirm that the source run contains exactly one non-empty, non-expired artifact named `FaceHUB-v<package.json version>-release`.
4. For a newer release, dispatch **FaceHUB Official APK Publish** on `main` using that successful source run ID and the exact version from its source commit.
5. Keep `validation_only` enabled to run the publisher's read-only checks. The publisher verifies source-run provenance, artifact contents, package/version/minSdk, v2 signature, pinned production certificate, checksum, updater integration, and an Android 8/API 26 in-place upgrade over the latest stable release.
6. Review the validation log and artifact before any publication decision.

The in-place update validation requires a target version newer than the latest stable release. A same-version rebuild is not an app update and must not be presented as one.

## Explicit publication

Publishing is a separate action. Only when a release is intentionally approved:
- Run the publisher from `main`.
- Disable `validation_only`.
- Enable `confirm_publish`.
- Verify the version and source run ID again before dispatch.

The publish job refuses to overwrite an existing release tag. It uploads the validated APK and SHA-256 checksum, then attempts the configured update notification.

## Required repository secrets

- `FACEHUB_RELEASE_CERT_SHA256` — SHA-256 fingerprint of the existing production signing certificate.
- `FACEHUB_KEYSTORE_BASE64` — production keystore encoded as Base64.
- `FACEHUB_KEYSTORE_PASSWORD`
- `FACEHUB_KEY_ALIAS`
- `FACEHUB_KEY_PASSWORD`

Do not replace the production keystore or certificate to work around a signing failure. A certificate mismatch can prevent existing users from updating in place and must block publication.

## Safety rules

- Never use a PR, debug-only, failed, in-progress, cancelled, or expired source build for publication.
- Never publish if package identity, source version, minimum SDK, signature, certificate, checksum, updater integration, or in-place update validation fails.
- Never uninstall the baseline app to make an update test pass.
- Never overwrite an existing release tag or upload an APK manually as a workaround.
- Do not bump the app version merely to retry a workflow. Keep the current `package.json` version unchanged unless a new app release is intentionally authorized.
- A successful validation-only run does not publish, replace, or modify any GitHub Release.
