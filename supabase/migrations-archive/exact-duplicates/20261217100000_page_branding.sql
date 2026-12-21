alter table public.pages
  add column if not exists avatar_path text,
  add column if not exists cover_path text;

create policy facehub_media_read_page_branding on storage.objects
for select to authenticated using (
  bucket_id = 'facehub-media' and exists (
    select 1 from public.pages p
    where p.avatar_path = storage.objects.name or p.cover_path = storage.objects.name
  )
);
grant update on public.pages to authenticated;
