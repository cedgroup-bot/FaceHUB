-- Cloud-synced FaceHUB Stories: audience controls, text stories, reactions, replies, views and archive.
alter table public.stories
  alter column media_path drop not null,
  add column if not exists media_type text not null default 'image'
    check (media_type in ('image','video','text')),
  add column if not exists text_content text not null default '' check (char_length(text_content) <= 240),
  add column if not exists background text not null default '',
  add column if not exists visibility text not null default 'friends'
    check (visibility in ('public','friends','custom')),
  add column if not exists archived_at timestamptz;

create table if not exists public.story_custom_audience (
  story_id uuid not null references public.stories(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (story_id,user_id)
);
create table if not exists public.story_reactions (
  story_id uuid not null references public.stories(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  emoji text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (story_id,user_id)
);
create table if not exists public.story_replies (
  id uuid primary key default gen_random_uuid(),
  story_id uuid not null references public.stories(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists story_replies_story_idx on public.story_replies(story_id,created_at);
create table if not exists public.story_views (
  story_id uuid not null references public.stories(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (story_id,viewer_id)
);

alter table public.story_custom_audience enable row level security;
alter table public.story_reactions enable row level security;
alter table public.story_replies enable row level security;
alter table public.story_views enable row level security;

drop policy if exists stories_read_followed on public.stories;
create policy stories_read_visible on public.stories for select to authenticated using (
  ((user_id = (select auth.uid()) and archived_at is not null) or (archived_at is null and expires_at > now() and (
    user_id = (select auth.uid())
    or visibility = 'public'
    or (visibility = 'friends'
      and exists (select 1 from public.follows f1 where f1.follower_id = (select auth.uid()) and f1.following_id = stories.user_id)
      and exists (select 1 from public.follows f2 where f2.follower_id = stories.user_id and f2.following_id = (select auth.uid())))
    or (visibility = 'custom' and exists (
      select 1 from public.story_custom_audience a where a.story_id = stories.id and a.user_id = (select auth.uid())
    ))
  )
));
drop policy if exists stories_insert_self on public.stories;
create policy stories_insert_self on public.stories for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists stories_update_self on public.stories;
create policy stories_update_self on public.stories for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy stories_delete_self on public.stories for delete to authenticated
  using (user_id = (select auth.uid()));

create policy story_audience_read_related on public.story_custom_audience for select to authenticated using (
  user_id = (select auth.uid()) or exists (select 1 from public.stories s where s.id = story_id and s.user_id = (select auth.uid()))
);
create policy story_audience_insert_owner on public.story_custom_audience for insert to authenticated with check (
  exists (select 1 from public.stories s where s.id = story_id and s.user_id = (select auth.uid()) and s.visibility = 'custom')
);
create policy story_audience_delete_owner on public.story_custom_audience for delete to authenticated using (
  exists (select 1 from public.stories s where s.id = story_id and s.user_id = (select auth.uid()))
);

create policy story_reactions_read_visible on public.story_reactions for select to authenticated using (
  exists (select 1 from public.stories s where s.id = story_id and (
    s.user_id = (select auth.uid()) or s.visibility = 'public'
    or (s.visibility = 'friends' and exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = s.user_id)
      and exists (select 1 from public.follows f where f.follower_id = s.user_id and f.following_id = (select auth.uid())))
    or (s.visibility = 'custom' and exists (select 1 from public.story_custom_audience a where a.story_id = s.id and a.user_id = (select auth.uid())))
  ))
);
create policy story_reactions_insert_self on public.story_reactions for insert to authenticated with check (
  user_id = (select auth.uid()) and exists (select 1 from public.stories s where s.id = story_id and s.user_id <> (select auth.uid())
    and s.archived_at is null and s.expires_at > now()
    and (s.visibility = 'public'
      or (s.visibility = 'friends' and exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = s.user_id)
        and exists (select 1 from public.follows f where f.follower_id = s.user_id and f.following_id = (select auth.uid())))
      or (s.visibility = 'custom' and exists (select 1 from public.story_custom_audience a where a.story_id = s.id and a.user_id = (select auth.uid()))))
);
create policy story_reactions_update_self on public.story_reactions for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy story_reactions_delete_self on public.story_reactions for delete to authenticated using (user_id = (select auth.uid()));

create policy story_replies_read_owner_or_sender on public.story_replies for select to authenticated using (
  user_id = (select auth.uid()) or exists (select 1 from public.stories s where s.id = story_id and s.user_id = (select auth.uid()))
);
create policy story_replies_insert_visible on public.story_replies for insert to authenticated with check (
  user_id = (select auth.uid()) and exists (select 1 from public.stories s where s.id = story_id and s.user_id <> (select auth.uid()) and s.expires_at > now()
    and (s.visibility = 'public'
      or (s.visibility = 'friends' and exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = s.user_id)
        and exists (select 1 from public.follows f where f.follower_id = s.user_id and f.following_id = (select auth.uid())))
      or (s.visibility = 'custom' and exists (select 1 from public.story_custom_audience a where a.story_id = s.id and a.user_id = (select auth.uid()))))
);
create policy story_replies_delete_self on public.story_replies for delete to authenticated using (user_id = (select auth.uid()));

create policy story_views_read_owner_or_self on public.story_views for select to authenticated using (
  viewer_id = (select auth.uid()) or exists (select 1 from public.stories s where s.id = story_id and s.user_id = (select auth.uid()))
);
create policy story_views_insert_self on public.story_views for insert to authenticated with check (
  viewer_id = (select auth.uid()) and exists (select 1 from public.stories s where s.id = story_id and s.archived_at is null and s.expires_at > now()
    and (s.user_id = (select auth.uid()) or s.visibility = 'public'
      or (s.visibility = 'friends' and exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = s.user_id)
        and exists (select 1 from public.follows f where f.follower_id = s.user_id and f.following_id = (select auth.uid())))
      or (s.visibility = 'custom' and exists (select 1 from public.story_custom_audience a where a.story_id = s.id and a.user_id = (select auth.uid()))))
);
create policy story_views_update_self on public.story_views for update to authenticated using (viewer_id = (select auth.uid())) with check (viewer_id = (select auth.uid()));

-- Storage media reads mirror story visibility; own uploads remain scoped to the caller's folder.
drop policy if exists facehub_media_read_authorized on storage.objects;
create policy facehub_media_read_authorized on storage.objects for select to authenticated using (
  bucket_id = 'facehub-media' and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or exists (select 1 from public.post_media pm join public.posts p on p.id = pm.post_id where pm.storage_path = name)
    or exists (select 1 from public.stories s where s.media_path = name and s.archived_at is null and s.expires_at > now() and (
      s.user_id = (select auth.uid()) or s.visibility = 'public'
      or (s.visibility = 'friends' and exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = s.user_id)
        and exists (select 1 from public.follows f where f.follower_id = s.user_id and f.following_id = (select auth.uid())))
      or (s.visibility = 'custom' and exists (select 1 from public.story_custom_audience a where a.story_id = s.id and a.user_id = (select auth.uid())))
    ))
  )
);

grant select, insert, update, delete on public.story_custom_audience, public.story_reactions, public.story_replies, public.story_views to authenticated;
grant update on public.stories to authenticated;
