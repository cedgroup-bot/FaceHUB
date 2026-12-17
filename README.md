# FaceHUB

FaceHUB is an independent Android-first social network project. It is intentionally separate from PeopleHub.

## Original interface
- `www/index.html` contains the uploaded FaceHUB interface.
- The original screen structure, styling, navigation, and feature labels are retained as the baseline.
- Changes should be additive; do not redesign, remove, or rename existing features without approval.

## Stack
- Android packaging: Capacitor 9
- Backend: Supabase Auth, PostgreSQL, Row Level Security, Storage, and Realtime
- The app uses a Supabase publishable key. Never add a service-role key or database password to the client or repository.

## Setup
1. Install Node.js 24+ and Android Studio 2026.1.4+.
2. Run `npm install`.
3. Run `npx cap add android` once.
4. Run `npx cap sync android`.
5. Open with `npx cap open android`.

Capacitor 9 supports Android API 26+ (Android 8+). See the [official Android guide](https://capacitorjs.com/docs/android).

## Backend
The FaceHUB Supabase project is configured in `www/config.js`. Social tables and RLS policies are defined in `supabase/migrations`. Existing project tables are retained.

## Implementation status
The original HTML has demo/localStorage behavior. The Supabase client and social schema are now scaffolded, but the current UI still needs its authentication, feed, media, chat, stories, pages, channels, and notifications actions connected and tested against the backend. Do not treat this baseline as a finished online app or distribute it as a production APK.
