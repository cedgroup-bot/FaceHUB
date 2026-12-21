-- Verify profile About fields are durable and isolated by authenticated user.
-- Run against a disposable Supabase database after applying all migrations.
begin;

insert into auth.users (
  id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'profile-about-a@example.invalid', '', now(), now(), now()),
  ('b2000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'profile-about-b@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

-- Create matching application profiles as the database owner. The test is
-- specifically about authenticated profile reads/updates, not auth triggers.
insert into public.profiles (id, display_name)
values
  ('a1000000-0000-4000-8000-000000000001', 'Profile About A'),
  ('b2000000-0000-4000-8000-000000000002', 'Profile About B')
on conflict (id) do nothing;

set local role authenticated;
select set_config('request.jwt.claim.sub',
  'a1000000-0000-4000-8000-000000000001', true);

update public.profiles
set work = 'Engineer', education = 'University', hometown = 'Iloilo',
    relationship = 'Prefer not to say', status_note = 'Account A status'
where id = auth.uid();

do $test$
declare
  own_profile record;
  other_count integer;
begin
  select work, education, hometown, relationship, status_note into own_profile from public.profiles where id = auth.uid();
  if own_profile.work <> 'Engineer'
     or own_profile.education <> 'University'
     or own_profile.hometown <> 'Iloilo'
     or own_profile.relationship <> 'Prefer not to say'
     or own_profile.status_note <> 'Account A status' then
    raise exception 'Account A About fields did not persist';
  end if;

  select count(*) into other_count from public.profiles
  where id = 'b2000000-0000-4000-8000-000000000002';
  if other_count <> 0 then
    raise exception 'Account A can read another account profile row';
  end if;
end;
$test$;

select set_config('request.jwt.claim.sub',
  'b2000000-0000-4000-8000-000000000002', true);
update public.profiles
set work = 'Designer', hometown = 'Cebu', status_note = 'Account B status'
where id = auth.uid();

do $test$
declare
  own_profile public.profiles%rowtype;
begin
  select * into own_profile from public.profiles where id = auth.uid();
  if own_profile.work <> 'Designer'
     or own_profile.hometown <> 'Cebu'
     or own_profile.status_note <> 'Account B status' then
    raise exception 'Account B About fields did not persist independently';
  end if;
end;
$test$;

rollback;
