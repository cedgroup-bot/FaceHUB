# FaceHUB self-hosted release publishing

FaceHUB's signed updater publishes an immutable APK to the Supabase `facehub-releases` bucket and then publishes a signed `stable.json` manifest through the `facehub-updates` Edge Function.

## Current release publisher requirements

The GitHub Actions workflow expects these repository Actions secrets:

| Secret | Value |
|---|---|
| `FACEHUB_SUPABASE_URL` | `https://ijhrjrmqmqlwqnwwfoqp.supabase.co` |
| `FACEHUB_SUPABASE_SERVICE_ROLE_KEY` | The project's server-side service-role/secret key. Never use the anon/publishable key. |
| `FACEHUB_RELEASE_ADMIN_TOKEN` | A long random token. It must exactly match the `FACEHUB_RELEASE_ADMIN_TOKEN` Edge Function secret in Supabase. |
| `FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64` | Base64-encoded Ed25519 PKCS#8 private key that matches the public key pinned in the installed app. |
| `FACEHUB_RELEASE_CERT_SHA256` | Existing production APK signing certificate fingerprint. Keep it pinned to the production certificate. |

Add them at **GitHub → cedgroup-bot/FaceHUB → Settings → Secrets and variables → Actions → New repository secret**.

Do not paste service-role keys, admin tokens, or private signing keys into issues, pull requests, commits, or chat messages.

## Critical signing-key match

The current app pins this Ed25519 public key:

```text
LOh1zLVaqZ0zCFRfSFdE4IUh0K7uYgS9bQdEnfwdYqU=
```

The private key supplied as `FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64` **must derive exactly this public key**. A newly generated key pair will not work with already-installed app builds unless the app is rebuilt with the new public key and the Edge Function is updated to trust it. Prefer recovering the original offline private key. Never replace the public key as a shortcut.

The Edge Function must also have these secrets configured under **Supabase → Edge Functions → Secrets**:

- `FACEHUB_UPDATE_PUBLIC_KEY_B64`: the public key above.
- `FACEHUB_RELEASE_ADMIN_TOKEN`: exactly the same random token as the GitHub Actions secret.

The function already uses Supabase's server-side key internally for storage access. Do not expose that key to the Android app.

## Publish and verify

1. Add the GitHub Actions secrets above.
2. Confirm the two Edge Function secrets are set in Supabase.
3. Run the **FaceHUB Android APK** workflow manually on the release candidate branch, or push a commit containing `[publish-release]` to that branch.
4. Confirm the `Publish signed update to Supabase` step reports `published: true`.
5. Confirm `facehub-releases/stable.json` and `facehub-releases/releases/1.0.30/FaceHUB.apk` exist.
6. Check the public update endpoint: `https://ijhrjrmqmqlwqnwwfoqp.supabase.co/functions/v1/facehub-updates`. It should return a signed manifest, not 404.
7. Test update detection on a device with an older production-signed FaceHUB build. Do not treat an APK artifact upload alone as a successful in-app update.

The release publisher checks the APK package ID, production certificate fingerprint, version metadata, and that the APK's pinned Ed25519 public key matches the private signing key before uploading.
