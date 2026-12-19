-- Persist personal reposts of regular Feed posts. Original posts and media
-- remain the source of truth; reposts never duplicate or re-upload source media.
begin;

create table if not exists public.post_reposts (
  id uuid primary key default gen_random_uuid(),
  source_post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  caption text not null default '' check (char_length(caption) <= 3000),
  created_at timestamptz not null default now()
);

create index if not exists post_reposts_feed_idx
  on public.post_reposts(created_at desc);
create index if not exists post_reposts_source_idx
  on public.post_reposts(source_post_id, created_at desc);
create unique index if not exists post_reposts_personal_unique
  on public.post_reposts(source_post_id, user_id);

alter table public.post_reposts enable row level security;
drop policy if exists post_reposts_read_visible on public.post_reposts;
create policy post_reposts_read_visible on public.post_reposts
  for select to authenticated using (
    exists (select 1 from public.posts p where p.id = post_reposts.source_post_id)
  );
drop policy if exists post_reposts_insert_self on public.post_reposts;
create policy post_reposts_insert_self on public.post_reposts
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and char_length(caption) <= 3000
    and exists (select 1 from public.posts p where p.id = post_reposts.source_post_id)
  );
drop policy if exists post_reposts_delete_self on public.post_reposts;
create policy post_reposts_delete_self on public.post_reposts
  for delete to authenticated using (user_id = (select auth.uid()));

grant select, insert, delete on public.post_reposts to authenticated;

commit;
