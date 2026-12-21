-- FaceHUB social foundation. Adds new social tables without replacing existing project tables.
alter table public.profiles
  add column if not exists avatar_url text,
  add column if not exists cover_url text,
  add column if not exists location text,
  add column if not exists website text;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_read_authenticated on public.profiles
  for select to authenticated using (true);

create table if not exists public.follows (
  follower_id uuid not null references auth.users(id) on delete cascade,
  following_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id),
  constraint follows_no_self check (follower_id <> following_id)
);
create index if not exists follows_following_idx on public.follows(following_id, created_at desc);

create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 10000),
  visibility text not null default 'public' check (visibility in ('public','followers','private')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists posts_feed_idx on public.posts(created_at desc);
create index if not exists posts_author_idx on public.posts(author_id, created_at desc);

create table if not exists public.post_media (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  storage_path text not null unique,
  media_type text not null check (media_type in ('image','video')),
  mime_type text,
  byte_size bigint check (byte_size is null or byte_size >= 0),
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists post_media_post_idx on public.post_media(post_id, position);

create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 3000),
  created_at timestamptz not null default now()
);
create index if not exists comments_post_idx on public.comments(post_id, created_at);

create table if not exists public.post_reactions (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  reaction text not null default 'like' check (reaction in ('like','love','care','haha','wow','sad','angry')),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.bookmarks (
  user_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid not null references public.posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create table if not exists public.stories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  media_path text not null,
  caption text not null default '' check (char_length(caption) <= 500),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);
create index if not exists stories_expiry_idx on public.stories(expires_at desc);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'direct' check (kind in ('direct','group')),
  title text,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','member')),
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
create index if not exists conversation_members_user_idx on public.conversation_members(user_id, joined_at desc);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 10000),
  media_path text,
  created_at timestamptz not null default now(),
  edited_at timestamptz
);
create index if not exists messages_conversation_idx on public.messages(conversation_id, created_at desc);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('follow','reaction','comment','message','mention','system')),
  entity_type text,
  entity_id uuid,
  body text not null default '' check (char_length(body) <= 500),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_recipient_idx on public.notifications(recipient_id, created_at desc);

create table if not exists public.pages (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '' check (char_length(description) <= 2000),
  avatar_url text,
  cover_url text,
  created_at timestamptz not null default now()
);
create table if not exists public.page_members (
  page_id uuid not null references public.pages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner','admin','editor','moderator')),
  joined_at timestamptz not null default now(),
  primary key (page_id, user_id)
);
create table if not exists public.page_posts (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.pages(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 10000),
  created_at timestamptz not null default now()
);
create index if not exists page_posts_page_idx on public.page_posts(page_id, created_at desc);

create table if not exists public.channels (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '' check (char_length(description) <= 2000),
  is_public boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.channel_members (
  channel_id uuid not null references public.channels(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'subscriber' check (role in ('owner','admin','subscriber')),
  joined_at timestamptz not null default now(),
  primary key (channel_id, user_id)
);
create table if not exists public.channel_messages (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 10000),
  media_path text,
  created_at timestamptz not null default now()
);
create index if not exists channel_messages_channel_idx on public.channel_messages(channel_id, created_at desc);

-- Every exposed social table is protected by RLS.
do $$
declare t text;
begin
  foreach t in array array['follows','posts','post_media','comments','post_reactions','bookmarks','stories','conversations','conversation_members','messages','notifications','pages','page_members','page_posts','channels','channel_members','channel_messages']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

create policy follows_read_authenticated on public.follows for select to authenticated using (true);
create policy follows_insert_self on public.follows for insert to authenticated with check (follower_id = (select auth.uid()));
create policy follows_delete_self on public.follows for delete to authenticated using (follower_id = (select auth.uid()));

create policy posts_read_visible on public.posts for select to authenticated using (
  visibility = 'public' or author_id = (select auth.uid()) or
  (visibility = 'followers' and exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = posts.author_id))
);
create policy posts_insert_self on public.posts for insert to authenticated with check (author_id = (select auth.uid()));
create policy posts_update_self on public.posts for update to authenticated using (author_id = (select auth.uid())) with check (author_id = (select auth.uid()));
create policy posts_delete_self on public.posts for delete to authenticated using (author_id = (select auth.uid()));

create policy post_media_read_visible on public.post_media for select to authenticated using (
  exists (select 1 from public.posts p where p.id = post_media.post_id)
);
create policy post_media_insert_self on public.post_media for insert to authenticated with check (owner_id = (select auth.uid()));
create policy post_media_delete_self on public.post_media for delete to authenticated using (owner_id = (select auth.uid()));

create policy comments_read_visible on public.comments for select to authenticated using (
  exists (select 1 from public.posts p where p.id = comments.post_id)
);
create policy comments_insert_self on public.comments for insert to authenticated with check (
  author_id = (select auth.uid()) and exists (select 1 from public.posts p where p.id = comments.post_id)
);
create policy comments_update_self on public.comments for update to authenticated using (author_id = (select auth.uid())) with check (author_id = (select auth.uid()));
create policy comments_delete_self on public.comments for delete to authenticated using (author_id = (select auth.uid()));

create policy reactions_read_visible on public.post_reactions for select to authenticated using (
  exists (select 1 from public.posts p where p.id = post_reactions.post_id)
);
create policy reactions_insert_self on public.post_reactions for insert to authenticated with check (
  user_id = (select auth.uid()) and exists (select 1 from public.posts p where p.id = post_reactions.post_id)
);
create policy reactions_delete_self on public.post_reactions for delete to authenticated using (user_id = (select auth.uid()));

create policy bookmarks_read_self on public.bookmarks for select to authenticated using (user_id = (select auth.uid()));
create policy bookmarks_insert_self on public.bookmarks for insert to authenticated with check (user_id = (select auth.uid()));
create policy bookmarks_delete_self on public.bookmarks for delete to authenticated using (user_id = (select auth.uid()));

create policy stories_read_followed on public.stories for select to authenticated using (
  expires_at > now() and (user_id = (select auth.uid()) or exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = stories.user_id))
);
create policy stories_insert_self on public.stories for insert to authenticated with check (user_id = (select auth.uid()));
create policy stories_delete_self on public.stories for delete to authenticated using (user_id = (select auth.uid()));

create policy conversations_read_member on public.conversations for select to authenticated using (
  exists (select 1 from public.conversation_members cm where cm.conversation_id = conversations.id and cm.user_id = (select auth.uid()))
);
create policy conversations_create_self on public.conversations for insert to authenticated with check (created_by = (select auth.uid()));
create policy conversations_update_creator on public.conversations for update to authenticated using (created_by = (select auth.uid())) with check (created_by = (select auth.uid()));

create policy conversation_members_read_self on public.conversation_members for select to authenticated using (user_id = (select auth.uid()));
create policy conversation_members_insert_creator on public.conversation_members for insert to authenticated with check (
  exists (select 1 from public.conversations c where c.id = conversation_members.conversation_id and c.created_by = (select auth.uid()))
);
create policy conversation_members_delete_self_or_creator on public.conversation_members for delete to authenticated using (
  user_id = (select auth.uid()) or exists (select 1 from public.conversations c where c.id = conversation_members.conversation_id and c.created_by = (select auth.uid()))
);

create policy messages_read_member on public.messages for select to authenticated using (
  exists (select 1 from public.conversation_members cm where cm.conversation_id = messages.conversation_id and cm.user_id = (select auth.uid()))
);
create policy messages_insert_member on public.messages for insert to authenticated with check (
  sender_id = (select auth.uid()) and exists (select 1 from public.conversation_members cm where cm.conversation_id = messages.conversation_id and cm.user_id = (select auth.uid()))
);
create policy messages_update_sender on public.messages for update to authenticated using (sender_id = (select auth.uid())) with check (sender_id = (select auth.uid()));
create policy messages_delete_sender on public.messages for delete to authenticated using (sender_id = (select auth.uid()));

create policy notifications_read_self on public.notifications for select to authenticated using (recipient_id = (select auth.uid()));
create policy notifications_update_self on public.notifications for update to authenticated using (recipient_id = (select auth.uid())) with check (recipient_id = (select auth.uid()));

create policy pages_read_authenticated on public.pages for select to authenticated using (true);
create policy pages_insert_self on public.pages for insert to authenticated with check (created_by = (select auth.uid()));
create policy pages_update_creator on public.pages for update to authenticated using (created_by = (select auth.uid())) with check (created_by = (select auth.uid()));
create policy pages_delete_creator on public.pages for delete to authenticated using (created_by = (select auth.uid()));
create policy page_members_read_authenticated on public.page_members for select to authenticated using (true);
create policy page_members_insert_creator on public.page_members for insert to authenticated with check (
  exists (select 1 from public.pages p where p.id = page_members.page_id and p.created_by = (select auth.uid()))
);
create policy page_members_delete_creator_or_self on public.page_members for delete to authenticated using (
  user_id = (select auth.uid()) or exists (select 1 from public.pages p where p.id = page_members.page_id and p.created_by = (select auth.uid()))
);
create policy page_posts_read_authenticated on public.page_posts for select to authenticated using (true);
create policy page_posts_insert_editor on public.page_posts for insert to authenticated with check (
  author_id = (select auth.uid()) and exists (select 1 from public.page_members pm where pm.page_id = page_posts.page_id and pm.user_id = (select auth.uid()) and pm.role in ('owner','admin','editor'))
);
create policy page_posts_update_editor on public.page_posts for update to authenticated using (
  exists (select 1 from public.page_members pm where pm.page_id = page_posts.page_id and pm.user_id = (select auth.uid()) and pm.role in ('owner','admin','editor'))
) with check (
  exists (select 1 from public.page_members pm where pm.page_id = page_posts.page_id and pm.user_id = (select auth.uid()) and pm.role in ('owner','admin','editor'))
);
create policy page_posts_delete_editor on public.page_posts for delete to authenticated using (
  exists (select 1 from public.page_members pm where pm.page_id = page_posts.page_id and pm.user_id = (select auth.uid()) and pm.role in ('owner','admin','editor'))
);

create policy channels_read_authenticated on public.channels for select to authenticated using (is_public or created_by = (select auth.uid()));
create policy channels_insert_self on public.channels for insert to authenticated with check (created_by = (select auth.uid()));
create policy channels_update_creator on public.channels for update to authenticated using (created_by = (select auth.uid())) with check (created_by = (select auth.uid()));
create policy channel_members_read_self on public.channel_members for select to authenticated using (user_id = (select auth.uid()));
create policy channel_members_insert_creator on public.channel_members for insert to authenticated with check (
  exists (select 1 from public.channels c where c.id = channel_members.channel_id and c.created_by = (select auth.uid()))
);
create policy channel_members_delete_self_or_creator on public.channel_members for delete to authenticated using (
  user_id = (select auth.uid()) or exists (select 1 from public.channels c where c.id = channel_members.channel_id and c.created_by = (select auth.uid()))
);
create policy channel_messages_read_member on public.channel_messages for select to authenticated using (
  exists (select 1 from public.channel_members cm where cm.channel_id = channel_messages.channel_id and cm.user_id = (select auth.uid()))
  or exists (select 1 from public.channels c where c.id = channel_messages.channel_id and c.is_public)
);
create policy channel_messages_insert_admin on public.channel_messages for insert to authenticated with check (
  author_id = (select auth.uid()) and exists (select 1 from public.channel_members cm where cm.channel_id = channel_messages.channel_id and cm.user_id = (select auth.uid()) and cm.role in ('owner','admin'))
);
create policy channel_messages_delete_admin on public.channel_messages for delete to authenticated using (
  exists (select 1 from public.channel_members cm where cm.channel_id = channel_messages.channel_id and cm.user_id = (select auth.uid()) and cm.role in ('owner','admin'))
);

-- Public profile photos; private feed/story media uses authenticated object access and signed URLs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('facehub-avatars','facehub-avatars',true,10485760,array['image/jpeg','image/png','image/webp','image/avif']),
  ('facehub-media','facehub-media',false,104857600,array['image/jpeg','image/png','image/webp','image/avif','video/mp4','video/webm','video/quicktime'])
on conflict (id) do nothing;

create policy facehub_avatars_public_read on storage.objects for select to anon, authenticated using (bucket_id = 'facehub-avatars');
create policy facehub_avatars_insert_own on storage.objects for insert to authenticated with check (
  bucket_id = 'facehub-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
);
create policy facehub_avatars_update_own on storage.objects for update to authenticated using (
  bucket_id = 'facehub-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
) with check (
  bucket_id = 'facehub-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
);
create policy facehub_avatars_delete_own on storage.objects for delete to authenticated using (
  bucket_id = 'facehub-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy facehub_media_insert_own on storage.objects for insert to authenticated with check (
  bucket_id = 'facehub-media' and (storage.foldername(name))[1] = (select auth.uid())::text
);
create policy facehub_media_read_authorized on storage.objects for select to authenticated using (
  bucket_id = 'facehub-media' and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or exists (select 1 from public.post_media pm join public.posts p on p.id = pm.post_id where pm.storage_path = name)
    or exists (select 1 from public.stories s where s.media_path = name and s.expires_at > now() and (
      s.user_id = (select auth.uid()) or exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = s.user_id)
    ))
  )
);
create policy facehub_media_delete_own on storage.objects for delete to authenticated using (
  bucket_id = 'facehub-media' and (storage.foldername(name))[1] = (select auth.uid())::text
);

-- Least-privilege Data API grants. RLS remains the row-level boundary.
grant select on public.profiles, public.follows, public.posts, public.post_media, public.comments, public.post_reactions, public.bookmarks, public.stories, public.conversations, public.conversation_members, public.messages, public.notifications, public.pages, public.page_members, public.page_posts, public.channels, public.channel_members, public.channel_messages to authenticated;
grant insert, update, delete on public.profiles, public.follows, public.posts, public.post_media, public.comments, public.post_reactions, public.bookmarks, public.stories, public.conversations, public.conversation_members, public.messages, public.pages, public.page_members, public.page_posts, public.channels, public.channel_members, public.channel_messages to authenticated;
