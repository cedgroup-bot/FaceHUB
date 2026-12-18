-- Restrict private media reads to the same audience allowed to read the parent post.
drop policy if exists facehub_media_read_authorized on storage.objects;

create policy facehub_media_read_authorized
on storage.objects
for select
to authenticated
using (
  bucket_id = 'facehub-media'
  and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or exists (
      select 1
      from public.post_media pm
      join public.posts p on p.id = pm.post_id
      where pm.storage_path = objects.name
        and (
          p.author_id = (select auth.uid())
          or p.visibility = 'public'
          or (
            p.visibility = 'followers'
            and exists (
              select 1 from public.follows f
              where f.follower_id = (select auth.uid())
                and f.following_id = p.author_id
            )
          )
        )
    )
    or exists (
      select 1 from public.stories s
      where s.media_path = objects.name
        and public.can_view_story(s.id)
    )
  )
);
