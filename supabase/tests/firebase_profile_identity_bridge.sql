-- Firebase profile identity resolver regression tests.
-- These tests exercise only the isolated local Supabase database.
begin;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('a9010000-0000-4000-8000-000000000901', 'authenticated', 'authenticated', 'firebase-bridge-a@example.invalid', '', now(), now(), now()),
  ('b9020000-0000-4000-8000-000000000902', 'authenticated', 'authenticated', 'firebase-bridge-b@example.invalid', '', now(), now(), now()),
  ('c9030000-0000-4000-8000-000000000903', 'authenticated', 'authenticated', 'firebase-bridge-legacy@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.profiles (id, display_name, firebase_uid)
values
  ('a9010000-0000-4000-8000-000000000901', 'Firebase Bridge A', 'firebase-test-uid-a901'),
  ('b9020000-0000-4000-8000-000000000902', 'Firebase Bridge B', 'firebase-test-uid-b902')
on conflict (id) do update set firebase_uid = excluded.firebase_uid;

insert into public.profiles (id, display_name)
values ('c9030000-0000-4000-8000-000000000903', 'Legacy Supabase Account')
on conflict (id) do nothing;

set local role authenticated;

-- Firebase UID A must resolve only to profile A.
select set_config('request.jwt.claims',
  json_build_object(
    'iss', 'https://securetoken.google.com/facehub-f81c3',
    'sub', 'firebase-test-uid-a901',
    'aud', 'facehub-f81c3',
    'role', 'authenticated'
  )::text, true);

do $test$
begin
  if private.current_facehub_profile_id() <> 'a9010000-0000-4000-8000-000000000901'::uuid then
    raise exception 'Firebase UID A did not resolve to its linked FaceHUB profile';
  end if;
end;
$test$;

-- A second Firebase identity must resolve independently.
select set_config('request.jwt.claims',
  json_build_object(
    'iss', 'https://securetoken.google.com/facehub-f81c3',
    'sub', 'firebase-test-uid-b902',
    'aud', 'facehub-f81c3',
    'role', 'authenticated'
  )::text, true);

do $test$
begin
  if private.current_facehub_profile_id() <> 'b9020000-0000-4000-8000-000000000902'::uuid then
    raise exception 'Firebase UID B did not resolve to its linked FaceHUB profile';
  end if;
  if private.current_facehub_profile_id() = 'a9010000-0000-4000-8000-000000000901'::uuid then
    raise exception 'Firebase UID B resolved to another account';
  end if;
end;
$test$;

-- Unknown Firebase UIDs and untrusted issuers must fail closed.
select set_config('request.jwt.claims',
  json_build_object(
    'iss', 'https://securetoken.google.com/facehub-f81c3',
    'sub', 'unlinked-firebase-uid',
    'aud', 'facehub-f81c3',
    'role', 'authenticated'
  )::text, true);

do $test$
begin
  if private.current_facehub_profile_id() is not null then
    raise exception 'An unlinked Firebase UID resolved to a FaceHUB profile';
  end if;
end;
$test$;

select set_config('request.jwt.claims',
  json_build_object(
    'iss', 'https://attacker.invalid',
    'sub', 'firebase-test-uid-a901',
    'aud', 'facehub-f81c3',
    'role', 'authenticated'
  )::text, true);

do $test$
begin
  if private.current_facehub_profile_id() is not null then
    raise exception 'An untrusted JWT issuer resolved a Firebase profile';
  end if;
end;
$test$;

-- Legacy Supabase Auth UUID subjects continue to resolve only when not Firebase-linked.
select set_config('request.jwt.claims',
  json_build_object(
    'iss', 'http://localhost:54321/auth/v1',
    'sub', 'c9030000-0000-4000-8000-000000000903',
    'aud', 'authenticated',
    'role', 'authenticated'
  )::text, true);

do $test$
begin
  if private.current_facehub_profile_id() <> 'c9030000-0000-4000-8000-000000000903'::uuid then
    raise exception 'Legacy Supabase Auth UUID subject did not resolve';
  end if;
end;
$test$;

reset role;
rollback;
