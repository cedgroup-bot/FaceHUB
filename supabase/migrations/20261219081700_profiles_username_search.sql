-- Stable, unique public usernames for authenticated profile discovery.
alter table public.profiles
  add column if not exists username text;

create or replace function public.facehub_generate_profile_username()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  base_name text;
begin
  if new.username is null or btrim(new.username) = '' then
    base_name := lower(regexp_replace(coalesce(new.display_name, 'member'), '[^a-zA-Z0-9]+', '.', 'g'));
    base_name := trim(both '.' from base_name);
    if base_name = '' then base_name := 'member'; end if;
    new.username := left(base_name, 20) || '.' || left(replace(new.id::text, '-', ''), 6);
  else
    new.username := lower(regexp_replace(trim(both '@' from btrim(new.username)), '[^a-zA-Z0-9._]', '', 'g'));
  end if;
  if length(new.username) < 3 or length(new.username) > 30 then
    raise exception 'Username must be between 3 and 30 characters';
  end if;
  return new;
end;
$$;

drop trigger if exists facehub_profiles_username_default on public.profiles;
create trigger facehub_profiles_username_default
before insert or update of username on public.profiles
for each row execute function public.facehub_generate_profile_username();

update public.profiles
set username = null
where username is null or btrim(username) = '';

create unique index if not exists profiles_username_lower_unique
  on public.profiles (lower(username))
  where username is not null;

create index if not exists profiles_display_name_search
  on public.profiles using gin (display_name gin_trgm_ops);

-- Username is public profile identity, while email and auth metadata remain private.
comment on column public.profiles.username is
  'Public, unique FaceHUB username used for profile discovery; never an email address.';
