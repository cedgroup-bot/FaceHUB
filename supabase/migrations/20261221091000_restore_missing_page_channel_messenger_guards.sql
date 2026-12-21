-- Restore production authorization and notification safeguards that are
-- present in the repository migration history but absent from the live schema.
-- This patch is intentionally idempotent so it can follow the original migrations.

begin;

-- Delegated Page admins may update Page settings, but cannot transfer ownership.
drop policy if exists pages_update_owner_or_admin on public.pages;
create policy pages_update_owner_or_admin
  on public.pages
  for update to authenticated
  using (public.facehub_is_page_admin(id))
  with check (public.facehub_is_page_admin(id));

create or replace function public.facehub_prevent_page_creator_change()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $facehub$
begin
  if new.created_by is distinct from old.created_by then
    raise exception 'Page creator cannot be changed';
  end if;
  return new;
end;
$facehub$;

revoke all on function public.facehub_prevent_page_creator_change() from public, anon, authenticated;
drop trigger if exists facehub_pages_creator_immutable on public.pages;
create trigger facehub_pages_creator_immutable
  before update of created_by on public.pages
  for each row execute function public.facehub_prevent_page_creator_change();

-- Page admins may edit post content but cannot move a post or spoof its author.
create or replace function public.facehub_guard_page_post_identity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $facehub$
begin
  if new.page_id is distinct from old.page_id
     or new.author_id is distinct from old.author_id then
    raise insufficient_privilege
      using message = 'Page post Page and author identity cannot be changed';
  end if;
  return new;
end;
$facehub$;

revoke all on function public.facehub_guard_page_post_identity() from public, anon, authenticated;
drop trigger if exists page_posts_identity_immutable on public.page_posts;
create trigger page_posts_identity_immutable
  before update of page_id, author_id on public.page_posts
  for each row execute function public.facehub_guard_page_post_identity();

-- Preserve the Channel creator's owner membership against accidental deletion
-- or demotion. This trigger uses a private SECURITY DEFINER helper.
create or replace function private.facehub_protect_channel_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $facehub$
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
$facehub$;

revoke all on function private.facehub_protect_channel_owner_membership() from public, anon, authenticated;
drop trigger if exists facehub_protect_channel_owner_membership on public.channel_members;
create trigger facehub_protect_channel_owner_membership
  before update or delete on public.channel_members
  for each row execute function private.facehub_protect_channel_owner_membership();

-- Keep Messenger push notifications useful for media-only messages.
create or replace function private.notify_message_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $facehub$
begin
  insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
  select cm.user_id,
         new.sender_id,
         'message',
         'conversation',
         new.conversation_id,
         case
           when nullif(btrim(coalesce(new.body, '')), '') is not null
             then left(btrim(new.body), 200)
           when new.media_type = 'video' then 'Sent a video'
           when new.media_type is not null then 'Sent a photo'
           else 'Sent you a message'
         end
  from public.conversation_members cm
  where cm.conversation_id = new.conversation_id
    and cm.user_id <> new.sender_id;

  return new;
end;
$facehub$;

commit;
