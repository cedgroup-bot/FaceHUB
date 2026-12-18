-- Normalize all whitespace when enforcing same-owner Page and Channel names.
-- This follow-up also serializes equivalent names such as "My  Page" and "My Page".
create or replace function private.facehub_reject_duplicate_social_identity()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  identity_key text;
  duplicate_exists boolean;
begin
  identity_key := lower(regexp_replace(btrim(new.name), '\\s+', ' ', 'g'));

  perform pg_advisory_xact_lock(
    hashtextextended(tg_table_name || ':' || new.created_by::text || ':' || identity_key, 0)
  );

  if tg_table_name = 'pages' then
    select exists (
      select 1
      from public.pages p
      where p.created_by = new.created_by
        and lower(regexp_replace(btrim(p.name), '\\s+', ' ', 'g')) = identity_key
    ) into duplicate_exists;
  elsif tg_table_name = 'channels' then
    select exists (
      select 1
      from public.channels c
      where c.created_by = new.created_by
        and lower(regexp_replace(btrim(c.name), '\\s+', ' ', 'g')) = identity_key
    ) into duplicate_exists;
  else
    raise exception 'Unsupported social identity table: %', tg_table_name;
  end if;

  if duplicate_exists then
    raise exception 'You already created a Page or Channel with this name.'
      using errcode = '23505', constraint = 'social_identity_owner_name_unique';
  end if;

  return new;
end;
$$;

revoke all on function private.facehub_reject_duplicate_social_identity() from public, anon, authenticated;
