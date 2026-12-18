-- Move Story SECURITY DEFINER helpers out of the exposed public API schema.
-- Replace every dependent policy before dropping the old public RPC functions.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.is_story_owner(target_story_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1 from public.stories s
    where s.id = target_story_id and s.user_id = (select auth.uid())
  );
$$;

create or replace function private.can_view_story(target_story_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, auth, private
as $$
  select exists (
    select 1 from public.stories s
    where s.id = target_story_id and (
      s.user_id = (select auth.uid())
      or (s.archived_at is null and s.expires_at > now() and (
        s.visibility = 'public'
        or (s.visibility = 'friends'
          and exists (select 1 from public.follows f where f.follower_id = (select auth.uid()) and f.following_id = s.user_id)
          and exists (select 1 from public.follows f where f.follower_id = s.user_id and f.following_id = (select auth.uid())))
        or (s.visibility = 'custom' and exists (
          select 1 from public.story_custom_audience a
          where a.story_id = s.id and a.user_id = (select auth.uid())
        ))
      ))
    )
  );
$$;

revoke all on function private.is_story_owner(uuid) from public, anon, authenticated;
revoke all on function private.can_view_story(uuid) from public, anon, authenticated;
grant execute on function private.is_story_owner(uuid) to authenticated;
grant execute on function private.can_view_story(uuid) to authenticated;

drop policy if exists stories_read_visible on public.stories;
create policy stories_read_visible on public.stories for select to authenticated
  using (private.can_view_story(id));

drop policy if exists story_audience_read_owner on public.story_custom_audience;
drop policy if exists story_audience_insert_owner on public.story_custom_audience;
drop policy if exists story_audience_delete_owner on public.story_custom_audience;
create policy story_audience_read_owner on public.story_custom_audience for select to authenticated
  using (private.is_story_owner(story_id));
create policy story_audience_insert_owner on public.story_custom_audience for insert to authenticated
  with check (private.is_story_owner(story_id));
create policy story_audience_delete_owner on public.story_custom_audience for delete to authenticated
  using (private.is_story_owner(story_id));

drop policy if exists story_reactions_read_visible on public.story_reactions;
drop policy if exists story_reactions_insert_self on public.story_reactions;
drop policy if exists story_reactions_update_self on public.story_reactions;
create policy story_reactions_read_visible on public.story_reactions for select to authenticated
  using (private.can_view_story(story_id));
create policy story_reactions_insert_self on public.story_reactions for insert to authenticated
  with check (user_id = (select auth.uid()) and private.can_view_story(story_id) and not private.is_story_owner(story_id));
create policy story_reactions_update_self on public.story_reactions for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and private.can_view_story(story_id));

drop policy if exists story_replies_read_owner_or_sender on public.story_replies;
drop policy if exists story_replies_insert_visible on public.story_replies;
create policy story_replies_read_owner_or_sender on public.story_replies for select to authenticated
  using (user_id = (select auth.uid()) or private.is_story_owner(story_id));
create policy story_replies_insert_visible on public.story_replies for insert to authenticated
  with check (user_id = (select auth.uid()) and private.can_view_story(story_id) and not private.is_story_owner(story_id));

drop policy if exists story_views_read_owner_or_self on public.story_views;
drop policy if exists story_views_insert_self on public.story_views;
drop policy if exists story_views_update_self on public.story_views;
create policy story_views_read_owner_or_self on public.story_views for select to authenticated
  using (viewer_id = (select auth.uid()) or private.is_story_owner(story_id));
create policy story_views_insert_self on public.story_views for insert to authenticated
  with check (viewer_id = (select auth.uid()) and private.can_view_story(story_id));
create policy story_views_update_self on public.story_views for update to authenticated
  using (viewer_id = (select auth.uid()))
  with check (viewer_id = (select auth.uid()) and private.can_view_story(story_id));

-- Preserve existing post-media visibility while redirecting Story checks to private.can_view_story.
drop policy if exists facehub_media_read_authorized on storage.objects;
create policy facehub_media_read_authorized on storage.objects for select to authenticated
using (
  bucket_id = 'facehub-media' and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or exists (
      select 1 from public.post_media pm
      join public.posts p on p.id = pm.post_id
      where pm.storage_path = name and (
        p.author_id = (select auth.uid())
        or p.visibility = 'public'
        or (p.visibility = 'followers' and exists (
          select 1 from public.follows f
          where f.follower_id = (select auth.uid()) and f.following_id = p.author_id
        ))
      )
    )
    or exists (
      select 1 from public.stories s
      where s.media_path = name and private.can_view_story(s.id)
    )
  )
);

drop function if exists public.can_view_story(uuid);
drop function if exists public.is_story_owner(uuid);