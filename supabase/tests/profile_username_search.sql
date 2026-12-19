-- Username generation, normalization, and case-insensitive uniqueness.
begin;

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('e5500000-0000-4000-8000-000000000505','authenticated','authenticated','username-a@example.invalid','',now(),now(),now()),
 ('f6600000-0000-4000-8000-000000000606','authenticated','authenticated','username-b@example.invalid','',now(),now(),now())
on conflict (id) do nothing;

insert into public.profiles (id,display_name)
values
 ('e5500000-0000-4000-8000-000000000505','Jane Doe'),
 ('f6600000-0000-4000-8000-000000000606','John Doe')
on conflict (id) do nothing;

do $test$
declare generated_username text;
begin
  select username into generated_username from public.profiles
  where id='e5500000-0000-4000-8000-000000000505';
  if generated_username !~ '^jane\.doe\.[0-9a-f]{8}$' then
    raise exception 'Unexpected generated username: %', generated_username;
  end if;
end;
$test$;

update public.profiles set username='@Mixed.Name'
where id='e5500000-0000-4000-8000-000000000505';

do $test$
begin
  if (select username from public.profiles
      where id='e5500000-0000-4000-8000-000000000505') <> 'mixed.name' then
    raise exception 'Username was not normalized to lowercase without @';
  end if;
end;
$test$;

do $test$
declare duplicate_rejected boolean := false;
begin
  begin
    update public.profiles set username='MIXED.NAME'
    where id='f6600000-0000-4000-8000-000000000606';
  exception when unique_violation then
    duplicate_rejected := true;
  end;
  if not duplicate_rejected then
    raise exception 'Case-insensitive duplicate username was accepted';
  end if;
end;
$test$;

rollback;
