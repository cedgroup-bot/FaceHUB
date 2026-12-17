# FaceHUB

FaceHUB is an independent Android-first social network project. It is intentionally separate from PeopleHub.

## Distribution
- Android APK is the only intended user-facing deliverable; do not publish or deploy a standalone website.
- `www/` is the bundled Capacitor WebView interface packaged inside the Android app, not a separate website product.

## Original interface
- `www/index.html` contains the uploaded FaceHUB interface.
- The original screen structure, styling, navigation, and feature labels are retained as the baseline.
- Changes should be additive; do not redesign, remove, or rename existing features without approval.

## Stack
- Android packaging: Capacitor 9
- Backend: Supabase Auth, PostgreSQL, Row Level Security, and Storage (Realtime subscriptions are still pending)
- The app uses a Supabase publishable key. Never add a service-role key or database password to the client or repository.

## Implemented online flows
- Email/password account creation and sign-in
- Profile bootstrap and public profile photos/covers
- Feed posts with private Storage media uploads
- Video uploads into the Feed and Video Feed
- Post reactions, comments, bookmarks, and follows
- 24-hour stories
- Direct/group conversation schema, member-scoped messages, chat media, and notification triggers
- Authenticated notification loading and read state

## Still in progress
- Pages and Channels online publishing code and a new database migration are committed; migration application is pending Supabase connector access
- Reposts and share links
- Full profile detail fields and status notes
- Full end-to-end multi-account testing, realtime subscriptions, and device testing
- Release signing and production APK

The original UI contains additional local demo state. Those remaining features must be migrated to Supabase before FaceHUB is considered a complete online social network.

## Android setup
1. Install Node.js 24+ and Android Studio 2026.1.4+.
2. Run `npm install`.
3. Run `npx cap add android` once.
4. Run `npx cap sync android`.
5. Open with `npx cap open android`.

Capacitor 9 supports Android API 26+ (Android 8+). See the [official Android guide](https://capacitorjs.com/docs/android).

## Supabase
The FaceHUB Supabase project is configured in `www/config.js`. Database changes are recorded in `supabase/migrations`. Existing project tables are retained. RLS and Storage policies are the security boundary; the publishable key is not a secret.
