-- Make private Feed media authorization explicit at the Storage boundary.
-- Keep the independent Page-media and conversation-media policies intact.
begin;
drop policy if exists facehub_media_read_authorized on storage.objects;
create policy facehub_media_read_authorized
on storage.objects for select to authenticated
using (
  bucket_id = 'facehub-media'
  and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or exists (
      select 1 from public.post_media pm
      join public.posts p on p.id = pm.post_id
      where pm.storage_path = storage.objects.name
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
      where s.media_path = storage.objects.name
        and s.expires_at > now()
        and (
          s.user_id = (select auth.uid())
          or exists (
            select 1 from public.follows f
            where f.follower_id = (select auth.uid())
              and f.following_id = s.user_id
          )
        )
    )
  )
);
commit;
