# Messenger TURN relay configuration

Messenger requests ICE servers from the authenticated
`messenger-turn-credentials` Supabase Edge Function. Provider credentials stay
server-side; the function returns only the ICE server configuration needed by WebRTC.

## Metered (preferred when configured)

Create a TURN credential in the Metered dashboard first. Use the credential's
**Get credential → Show API Key** value, not the account-wide Developers Secret Key.
The credential API key is scoped to that one TURN credential.

Set these Supabase Edge Function secrets:

```sh
supabase secrets set METERED_DOMAIN='yourappname.metered.live'
supabase secrets set METERED_CREDENTIAL_API_KEY='<credential-scoped-api-key>'
```

The domain may be entered with or without the `https://` prefix. The function calls
`GET /api/v1/turn/credentials?apiKey=...` from the server, validates the returned
STUN/TURN URLs and requires username/password on every TURN server entry. The API key
is never sent to the Android/web client or written to logs.

Use a pre-created credential. Metered documents that a newly created credential can
take up to two minutes to propagate across its relay network. Its Get Credential
endpoint returns the ICE server array but does not include an expiry timestamp, so the
function intentionally returns `expiresAt: null` rather than guessing. Ensure the
Metered credential lifetime covers expected call durations and rotate it before expiry.
The current client will not schedule Coturn-style HMAC renewal for Metered credentials.

## Coturn alternative

If the two Metered secrets are absent, the function uses Coturn REST credentials.
Configure a Coturn-compatible server with the same shared secret, then set:

```sh
supabase secrets set TURN_SHARED_SECRET='<long-random-secret-at-least-32-characters>'
supabase secrets set TURN_URLS='turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:5349?transport=tcp'
supabase secrets set STUN_URLS='stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302'
```

The Coturn username is `<unix-expiry>:<authenticated-user-id>`; the password is the
Base64-encoded HMAC-SHA1 of that username using the shared secret. Configure
`use-auth-secret` and `static-auth-secret` on Coturn to match. Restrict relay port
ranges and expose the configured UDP/TCP/TLS listener ports in the firewall.

## Deploy and validate

```sh
supabase functions deploy messenger-turn-credentials
deno test --allow-net supabase/functions/messenger-turn-credentials/turn-credentials_test.ts
```

The Firebase compatibility verifier uses the FaceHUB Android Firebase project validated by CI (`facehub-f81c3`). If the Firebase project is intentionally rotated, set the Edge Function secret `FACEHUB_FIREBASE_PROJECT_ID` to the exact `project_info.project_id` from the same `google-services.json` used to build the app. Do not point the Android app and TURN verifier at different Firebase projects.

The function first verifies the Supabase access token through Supabase Auth, matching the current FaceHUB web client session, and resolves its user ID to `profiles.id`. For compatibility, it also accepts a valid Firebase ID token from the configured Firebase project (with verified email) and resolves that UID through `profiles.firebase_uid`. Both paths then require active call participation and current membership of exactly the two direct-conversation participants. The service-role key remains server-side.
Responses use `Cache-Control: no-store`. STUN-only fallback in the client may fail on
restrictive networks. Production acceptance still requires two-account real-device
tests on mobile data, restrictive Wi-Fi, UDP-blocked networks, and TCP/TLS relay paths.
