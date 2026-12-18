-- Preserve the creator's owner membership for every Channel.
-- The channel creator is the stable ownership authority used by RLS policies.
create or replace function private.facehub_protect_channel_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  creator_id uuid;
begin
  select c.created_by into creator_id
  from public.channels c
  where c.id = old.channel_id;

  if old.user_id = creator_id and old.role = 'owner' then
    if tg_op = 'DELETE' then
      raise exception 'The Channel owner membership cannot be deleted.';
    end if;
    if new.role <> 'owner' or new.user_id <> old.user_id or new.channel_id <> old.channel_id then
      raise exception 'The Channel owner membership cannot be changed.';
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function private.facehub_protect_channel_owner_membership() from public, anon, authenticated;

drop trigger if exists facehub_protect_channel_owner_membership on public.channel_members;
create trigger facehub_protect_channel_owner_membership
before update or delete on public.channel_members
for each row execute function private.facehub_protect_channel_owner_membership();
