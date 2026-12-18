-- Prevent same-owner duplicate Page/Channel names across sessions and devices.
-- Advisory transaction locks serialize concurrent inserts without touching existing rows.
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
  identity_key := lower(btrim(new.name));
  perform pg_advisory_xact_lock(
    hashtextextended(tg_table_name || ':' || new.created_by::text || ':' || identity_key, 0)
  );

  if tg_table_name = 'pages' then
    select exists (
      select 1 from public.pages p
      where p.created_by = new.created_by
        and lower(btrim(p.name)) = identity_key
    ) into duplicate_exists;
  elsif tg_table_name = 'channels' then
    select exists (
      select 1 from public.channels c
      where c.created_by = new.created_by
        and lower(btrim(c.name)) = identity_key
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

drop trigger if exists facehub_reject_duplicate_page_name on public.pages;
create trigger facehub_reject_duplicate_page_name
before insert on public.pages
for each row execute function private.facehub_reject_duplicate_social_identity();

drop trigger if exists facehub_reject_duplicate_channel_name on public.channels;
create trigger facehub_reject_duplicate_channel_name
before insert on public.channels
for each row execute function private.facehub_reject_duplicate_social_identity();

-- Use a narrowly scoped, non-exposed helper to avoid an RLS cycle:
-- channels SELECT checks channel_members, while channel_members INSERT/DELETE
-- policies check channels. SECURITY DEFINER is required only for this lookup;
-- it is restricted to the caller's own membership and granted only to authenticated.
create or replace function private.facehub_is_channel_member(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.channel_members cm
    where cm.channel_id = p_channel_id
      and cm.user_id = (select auth.uid())
  );
$$;

revoke all on function private.facehub_is_channel_member(uuid) from public, anon;
grant execute on function private.facehub_is_channel_member(uuid) to authenticated;

-- Members of private Channels must be able to load the Channel row itself.
-- The prior policy allowed only public Channels or the creator, which blocked
-- invited members before their dashboard could be loaded.
drop policy if exists channels_read_authenticated on public.channels;
create policy channels_read_authenticated on public.channels
for select to authenticated
using (
  is_public
  or created_by = (select auth.uid())
  or private.facehub_is_channel_member(channels.id)
);
