# Messenger TURN relay configuration

The Messenger WebRTC client requests short-lived TURN credentials from the authenticated
`messenger-turn-credentials` Edge Function for each call. The shared secret is never
included in the Android/web client or repository.

Configure a Coturn-compatible TURN REST API server with the same shared secret, then set
these Supabase Edge Function secrets:

```sh
supabase secrets set TURN_SHARED_SECRET='<long-random-secret-at-least-32-characters>'
supabase secrets set TURN_URLS='turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:5349?transport=tcp'
supabase secrets set STUN_URLS='stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302'
```

The TURN server must be configured for the Coturn REST credential scheme: username is
`<unix-expiry>:<authenticated-user-id>`, and password is the Base64-encoded HMAC-SHA1
of that username using the shared secret. Set the TURN server's `use-auth-secret` and
`static-auth-secret` to match. Restrict relay port ranges and expose the configured
UDP/TCP/TLS listener ports in the firewall.

Deploy after setting secrets:

```sh
supabase functions deploy messenger-turn-credentials
```

The function verifies the caller's Supabase access token, returns no-store responses,
and issues credentials valid for ten minutes. If TURN is not configured or unavailable,
the client currently falls back to STUN; calls may then fail on restrictive networks.
Production acceptance requires configured TURN plus real-device tests on restrictive
Wi-Fi/mobile networks, UDP-blocked networks, and TCP/TLS relay paths.
