-- Firebase identity bridge for FaceHUB.
-- This is an additive compatibility layer only: it does NOT change RLS policies,
-- existing profile UUIDs, foreign keys, or the current Supabase Auth login flow.
-- Deploy only after the Firebase issuer and Supabase Third-Party Auth settings
-- have been independently verified.

-- The existing profiles table predates Firebase identity mapping. Add a nullable
-- UID column without changing profile UUIDs or any existing foreign keys.
alter table public.profiles
  add column if not exists firebase_uid text;

create unique index if not exists profiles_firebase_uid_unique
  on public.profiles (firebase_uid)
  where firebase_uid is not null;

create or replace function private.current_facehub_profile_id()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  jwt_issuer text := auth.jwt() ->> 'iss';
  jwt_subject text := auth.jwt() ->> 'sub';
  resolved_profile_id uuid;
begin
  if jwt_subject is null or jwt_subject = '' then
    return null;
  end if;

  -- Firebase ID tokens use this issuer format. Never cast a Firebase UID to UUID.
  if jwt_issuer = 'https://securetoken.google.com/facehub-f81c3' then
    select p.id
      into resolved_profile_id
      from public.profiles as p
     where p.firebase_uid = jwt_subject
     limit 1;
    return resolved_profile_id;
  end if;

  -- Preserve existing Supabase Auth accounts during the staged migration.
  if jwt_subject ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select p.id
      into resolved_profile_id
      from public.profiles as p
     where p.id = jwt_subject::uuid
       and p.firebase_uid is null
     limit 1;
    return resolved_profile_id;
  end if;

  return null;
end;
$function$;

revoke all on function private.current_facehub_profile_id() from public;
revoke all on function private.current_facehub_profile_id() from anon;
grant usage on schema private to authenticated;
grant execute on function private.current_facehub_profile_id() to authenticated;

comment on function private.current_facehub_profile_id() is
  'Maps the verified FaceHUB Firebase UID to the existing profiles.id UUID; preserves legacy Supabase Auth UUID sessions during staged migration.';
