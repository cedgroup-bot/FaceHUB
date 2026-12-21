-- Extend the existing FaceHUB Pages and Channels tables for online publishing.
alter table public.pages
  add column if not exists theme_color text not null default '#1877F2',
  add column if not exists follower_count integer not null default 0;

alter table public.page_posts
  add column if not exists media_path text,
  add column if not exists media_type text,
  add column if not exists pinned boolean not null default false;

alter table public.channels
  add column if not exists handle text,
  add column if not exists subscriber_count integer not null default 0;

create unique index if not exists channels_handle_unique
  on public.channels(handle) where handle is not null;

alter table public.channel_messages
  add column if not exists media_type text,
  add column if not exists message_type text not null default 'post'
    check (message_type in ('post','poll')),
  add column if not exists poll_options jsonb not null default '[]'::jsonb,
  add column if not exists pinned boolean not null default false,
  add column if not exists silent boolean not null default false,
  add column if not exists signed_author boolean not null default true;

create table if not exists public.page_followers (
  page_id uuid not null references public.pages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (page_id, user_id)
);
alter table public.page_followers enable row level security;
create policy page_followers_read_self on public.page_followers
  for select to authenticated using (user_id = (select auth.uid()));
create policy page_followers_insert_self on public.page_followers
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy page_followers_delete_self on public.page_followers
  for delete to authenticated using (user_id = (select auth.uid()));

create table if not exists public.channel_poll_votes (
  message_id uuid not null references public.channel_messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  option_index integer not null check (option_index >= 0),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
alter table public.channel_poll_votes enable row level security;
create policy channel_poll_votes_read_self on public.channel_poll_votes
  for select to authenticated using (user_id = (select auth.uid()));
create policy channel_poll_votes_insert_member on public.channel_poll_votes
  for insert to authenticated with check (
    user_id = (select auth.uid()) and exists (
      select 1 from public.channel_messages cm
      join public.channel_members m on m.channel_id = cm.channel_id
      where cm.id = channel_poll_votes.message_id
        and cm.message_type = 'poll'
        and channel_poll_votes.option_index < jsonb_array_length(cm.poll_options)
        and m.user_id = (select auth.uid())
    )
  );
create policy channel_poll_votes_delete_self on public.channel_poll_votes
  for delete to authenticated using (user_id = (select auth.uid()));

-- Public channels can be joined by the signed-in user. Private channels remain owner-managed.
drop policy if exists channel_members_join_public on public.channel_members;
create policy channel_members_join_public on public.channel_members
  for insert to authenticated with check (
    user_id = (select auth.uid()) and exists (
      select 1 from public.channels c
      where c.id = channel_members.channel_id and c.is_public
    )
  );

-- Keep aggregate counts on parent rows without exposing other members' identities.
create or replace function private.facehub_sync_page_follower_count()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    update public.pages set follower_count = follower_count + 1 where id = new.page_id;
    return new;
  end if;
  update public.pages set follower_count = greatest(follower_count - 1, 0) where id = old.page_id;
  return old;
end;
$$;
revoke all on function private.facehub_sync_page_follower_count() from public, anon, authenticated;
drop trigger if exists facehub_page_follower_count on public.page_followers;
create trigger facehub_page_follower_count
after insert or delete on public.page_followers
for each row execute function private.facehub_sync_page_follower_count();

create or replace function private.facehub_sync_channel_subscriber_count()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    if new.role = 'subscriber' then
      update public.channels set subscriber_count = subscriber_count + 1 where id = new.channel_id;
    end if;
    return new;
  end if;
  if old.role = 'subscriber' then
    update public.channels set subscriber_count = greatest(subscriber_count - 1, 0) where id = old.channel_id;
  end if;
  return old;
end;
$$;
revoke all on function private.facehub_sync_channel_subscriber_count() from public, anon, authenticated;
drop trigger if exists facehub_channel_subscriber_count on public.channel_members;
create trigger facehub_channel_subscriber_count
after insert or delete on public.channel_members
for each row execute function private.facehub_sync_channel_subscriber_count();

-- Poll results are aggregated on the message, while individual votes remain private.
create or replace function private.facehub_sync_channel_poll_counts()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  target_message uuid;
  target_index integer;
  delta integer;
  current_count integer;
begin
  if tg_op = 'INSERT' then
    target_message := new.message_id;
    target_index := new.option_index;
    delta := 1;
  else
    target_message := old.message_id;
    target_index := old.option_index;
    delta := -1;
  end if;

  select coalesce((poll_options -> target_index ->> 'votes')::integer, 0)
    into current_count
    from public.channel_messages where id = target_message;

  update public.channel_messages
  set poll_options = jsonb_set(
    poll_options,
    array[target_index::text, 'votes'],
    to_jsonb(greatest(coalesce(current_count, 0) + delta, 0)),
    false
  )
  where id = target_message and message_type = 'poll'
    and target_index < jsonb_array_length(poll_options);

  if tg_op = 'INSERT' then return new; end if;
  return old;
end;
$$;
revoke all on function private.facehub_sync_channel_poll_counts() from public, anon, authenticated;
drop trigger if exists facehub_channel_poll_counts on public.channel_poll_votes;
create trigger facehub_channel_poll_counts
after insert or delete on public.channel_poll_votes
for each row execute function private.facehub_sync_channel_poll_counts();

create policy channel_messages_update_admin on public.channel_messages
for update to authenticated
using (exists (
  select 1 from public.channel_members m
  where m.channel_id = channel_messages.channel_id
    and m.user_id = (select auth.uid()) and m.role in ('owner','admin')
))
with check (exists (
  select 1 from public.channel_members m
  where m.channel_id = channel_messages.channel_id
    and m.user_id = (select auth.uid()) and m.role in ('owner','admin')
));

-- Allow authenticated users to read media attached to public pages and public channels.
create policy facehub_media_read_page_posts on storage.objects
for select to authenticated using (
  bucket_id = 'facehub-media' and exists (
    select 1 from public.page_posts pp where pp.media_path = storage.objects.name
  )
);
create policy facehub_media_read_channel_messages on storage.objects
for select to authenticated using (
  bucket_id = 'facehub-media' and exists (
    select 1 from public.channel_messages cm
    join public.channels c on c.id = cm.channel_id
    where cm.media_path = storage.objects.name
      and (c.is_public or exists (
        select 1 from public.channel_members m
        where m.channel_id = c.id and m.user_id = (select auth.uid())
      ))
  )
);

grant select, insert, delete on public.page_followers, public.channel_poll_votes to authenticated;
grant update on public.pages, public.page_posts, public.channels, public.channel_messages to authenticated;
