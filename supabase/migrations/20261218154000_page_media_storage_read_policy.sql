-- Allow authenticated users to load media attached to readable FaceHUB Pages.
-- Page rows are readable to authenticated users, so their attached media must
-- follow the same visibility boundary instead of being limited to the uploader.
begin;

drop policy if exists facehub_media_read_page_assets on storage.objects;
create policy facehub_media_read_page_assets on storage.objects
  for select to authenticated
  using (
    bucket_id = 'facehub-media'
    and (
      exists (
        select 1 from public.page_posts pp
        where pp.media_path = storage.objects.name
      )
      or exists (
        select 1 from public.pages p
        where p.avatar_path = storage.objects.name
           or p.cover_path = storage.objects.name
      )
    )
  );

commit;
