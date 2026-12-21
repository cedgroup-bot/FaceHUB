-- Keep Firebase identity linkage server-managed.
-- Firebase Edge Functions use the service_role key for linking and lookup;
-- authenticated browser clients only receive public profile columns.

revoke all privileges on table public.profiles from anon, authenticated;
revoke all privileges (
  id, display_name, bio, created_at, updated_at, avatar_url, cover_url,
  location, website, work, education, hometown, relationship, status_note,
  username, firebase_uid
) on table public.profiles from anon, authenticated;

grant select (
  id, display_name, bio, created_at, updated_at, avatar_url, cover_url,
  location, website, work, education, hometown, relationship, status_note,
  username
) on table public.profiles to authenticated;

-- Profile bootstrap inserts only the caller's auth UUID and display name.
grant insert (id, display_name) on table public.profiles to authenticated;

-- Match the exact fields accepted by www/src/backend.js:updateProfile().
-- Do not grant UPDATE on id, timestamps, or firebase_uid.
grant update (
  display_name, bio, avatar_url, cover_url, location, website, work,
  education, hometown, relationship, status_note, username
) on table public.profiles to authenticated;
