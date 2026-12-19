-- Device tokens and database-driven push dispatch for FaceHUB notifications.
create extension if not exists pg_net;

create table if not exists public.push_devices (
  token text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null check (platform in ('android','ios')),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists push_devices_user_id_idx on public.push_devices(user_id);
alter table public.push_devices enable row level security;
drop policy if exists push_devices_select_own on public.push_devices;
create policy push_devices_select_own on public.push_devices for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists push_devices_insert_own on public.push_devices;
create policy push_devices_insert_own on public.push_devices for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists push_devices_update_own on public.push_devices;
create policy push_devices_update_own on public.push_devices for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists push_devices_delete_own on public.push_devices;
create policy push_devices_delete_own on public.push_devices for delete to authenticated using (user_id = (select auth.uid()));

create schema if not exists private;
create table if not exists private.push_webhook_config (
  singleton boolean primary key default true check (singleton),
  webhook_secret text not null
);
insert into private.push_webhook_config(singleton, webhook_secret)
values (true, encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (singleton) do nothing;
revoke all on private.push_webhook_config from public, anon, authenticated;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
check (kind = any (array[
  'follow','reaction','comment','message','mention','system',
  'friend_request','friend_accepted','call','channel','page_follow','channel_follow'
]::text[]));

create or replace function public.register_push_device(p_token text, p_platform text)
returns void
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_token is null or length(p_token) < 20 or length(p_token) > 4096 then raise exception 'Invalid push token'; end if;
  if p_platform not in ('android','ios') then raise exception 'Unsupported push platform'; end if;
  insert into public.push_devices(token,user_id,platform,last_seen_at)
  values (p_token, auth.uid(), p_platform, pg_catalog.now())
  on conflict (token) do update set
    user_id = excluded.user_id,
    platform = excluded.platform,
    last_seen_at = pg_catalog.now();
end;
$$;

create or replace function public.unregister_push_device(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  delete from public.push_devices where token = p_token and user_id = auth.uid();
end;
$$;
revoke all on function public.register_push_device(text,text) from public, anon;
grant execute on function public.register_push_device(text,text) to authenticated;
revoke all on function public.unregister_push_device(text) from public, anon;
grant execute on function public.unregister_push_device(text) to authenticated;

create or replace function public.verify_push_webhook_secret(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select exists (
    select 1 from private.push_webhook_config c
    where c.singleton and c.webhook_secret = p_secret
  );
$$;
revoke all on function public.verify_push_webhook_secret(text) from public, anon, authenticated;
grant execute on function public.verify_push_webhook_secret(text) to service_role;

create or replace function private.dispatch_push_for_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_secret text;
begin
  select webhook_secret into v_secret from private.push_webhook_config where singleton;
  if v_secret is null then return new; end if;
  perform net.http_post(
    url := 'https://ijhrjrmqmqlwqnwwfoqp.supabase.co/functions/v1/send-push-notification',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_EiSb5gYLscDFGP56eXsN2Q_h5wJDF5h',
      'x-facehub-hook-secret', v_secret
    ),
    body := jsonb_build_object('notification_id', new.id),
    timeout_milliseconds := 5000
  );
  return new;
end;
$$;

drop trigger if exists facehub_dispatch_push_notification on public.notifications;
create trigger facehub_dispatch_push_notification
after insert on public.notifications
for each row execute function private.dispatch_push_for_notification();

create or replace function private.notify_friend_request_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.status = 'pending' then
    insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
    values (new.recipient_id, new.requester_id, 'friend_request', 'friend_request', new.id, 'sent you a friend request');
  elsif tg_op = 'UPDATE' and old.status is distinct from new.status and new.status = 'accepted' then
    insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
    values (new.requester_id, new.recipient_id, 'friend_accepted', 'friend_request', new.id, 'accepted your friend request');
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_notify_friend_request_push on public.friend_requests;
create trigger facehub_notify_friend_request_push
after insert or update of status on public.friend_requests
for each row execute function private.notify_friend_request_push_event();

create or replace function private.notify_user_follow_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.follower_id <> new.following_id then
    insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
    values (new.following_id, new.follower_id, 'follow', 'profile', new.follower_id, 'started following you');
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_notify_user_follow_push on public.follows;
create trigger facehub_notify_user_follow_push
after insert on public.follows
for each row execute function private.notify_user_follow_push_event();

create or replace function private.notify_page_follow_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_owner uuid;
begin
  select p.created_by into v_owner from public.pages p where p.id = new.page_id;
  if v_owner is not null and v_owner <> new.user_id then
    insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
    values (v_owner, new.user_id, 'page_follow', 'page', new.page_id, 'followed your Page');
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_notify_page_follow_push on public.page_followers;
create trigger facehub_notify_page_follow_push
after insert on public.page_followers
for each row execute function private.notify_page_follow_push_event();

create or replace function private.notify_channel_follow_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_owner uuid;
begin
  if new.role <> 'member' then return new; end if;
  select c.created_by into v_owner from public.channels c where c.id = new.channel_id;
  if v_owner is not null and v_owner <> new.user_id then
    insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
    values (v_owner, new.user_id, 'channel_follow', 'channel', new.channel_id, 'subscribed to your Channel');
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_notify_channel_follow_push on public.channel_members;
create trigger facehub_notify_channel_follow_push
after insert on public.channel_members
for each row execute function private.notify_channel_follow_push_event();

create or replace function private.notify_page_post_comment_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_recipient uuid; v_post_id uuid;
begin
  select pp.author_id, pp.id into v_recipient, v_post_id
  from public.page_posts pp where pp.id = new.post_id;
  if v_recipient is not null and v_recipient <> new.author_id then
    insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
    values (v_recipient, new.author_id, 'comment', 'page_post', v_post_id, left(new.body, 200));
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_notify_page_post_comment_push on public.page_post_comments;
create trigger facehub_notify_page_post_comment_push
after insert on public.page_post_comments
for each row execute function private.notify_page_post_comment_push_event();

create or replace function private.notify_page_post_reaction_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_recipient uuid;
begin
  select pp.author_id into v_recipient from public.page_posts pp where pp.id = new.post_id;
  if v_recipient is not null and v_recipient <> new.user_id then
    insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
    values (v_recipient, new.user_id, 'reaction', 'page_post', new.post_id, 'reacted to your Page post');
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_notify_page_post_reaction_push on public.page_post_reactions;
create trigger facehub_notify_page_post_reaction_push
after insert on public.page_post_reactions
for each row execute function private.notify_page_post_reaction_push_event();

create or replace function private.notify_channel_broadcast_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
  select cm.user_id, new.author_id, 'channel', 'channel', new.channel_id, left(coalesce(new.body, 'New Channel update'), 200)
  from public.channel_members cm
  where cm.channel_id = new.channel_id and cm.user_id <> new.author_id;
  return new;
end;
$$;
drop trigger if exists facehub_notify_channel_broadcast_push on public.channel_messages;
create trigger facehub_notify_channel_broadcast_push
after insert on public.channel_messages
for each row execute function private.notify_channel_broadcast_push_event();

create or replace function private.notify_incoming_call_push_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
  values (new.callee_id, new.caller_id, 'call', 'call', new.id,
    case when new.call_type = 'video' then 'is calling you by video' else 'is calling you' end);
  return new;
end;
$$;
drop trigger if exists facehub_notify_incoming_call_push on public.call_sessions;
create trigger facehub_notify_incoming_call_push
after insert on public.call_sessions
for each row execute function private.notify_incoming_call_push_event();
