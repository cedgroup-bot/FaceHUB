-- Persist Page-post reposts without copying or losing the original Page attribution.
begin;

create table if not exists public.page_post_reposts (
  id uuid primary key default gen_random_uuid(),
  source_post_id uuid not null references public.page_posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  target_page_id uuid references public.pages(id) on delete cascade,
  caption text not null default '' check (char_length(caption) <= 3000),
  created_at timestamptz not null default now()
);

create index if not exists page_post_reposts_user_feed_idx
  on public.page_post_reposts(user_id, created_at desc)
  where target_page_id is null;
create index if not exists page_post_reposts_target_page_idx
  on public.page_post_reposts(target_page_id, created_at desc)
  where target_page_id is not null;
create index if not exists page_post_reposts_source_idx
  on public.page_post_reposts(source_post_id, created_at desc);

-- NULL target means repost to the user's personal Feed. Partial unique indexes
-- avoid PostgreSQL's NULL-distinct behavior allowing duplicate personal reposts.
create unique index if not exists page_post_reposts_personal_unique
  on public.page_post_reposts(source_post_id, user_id)
  where target_page_id is null;
create unique index if not exists page_post_reposts_page_unique
  on public.page_post_reposts(source_post_id, user_id, target_page_id)
  where target_page_id is not null;

alter table public.page_post_reposts enable row level security;

create policy page_post_reposts_read_authenticated
  on public.page_post_reposts for select to authenticated
  using (exists (
    select 1 from public.page_posts pp where pp.id = page_post_reposts.source_post_id
  ));

create policy page_post_reposts_insert_self
  on public.page_post_reposts for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and char_length(caption) <= 3000
    and exists (
      select 1 from public.page_posts pp where pp.id = page_post_reposts.source_post_id
    )
    and (
      target_page_id is null
      or exists (
        select 1 from public.page_members pm
        where pm.page_id = page_post_reposts.target_page_id
          and pm.user_id = (select auth.uid())
          and pm.role in ('owner','admin')
      )
    )
  );

create policy page_post_reposts_delete_owner_or_page_admin
  on public.page_post_reposts for delete to authenticated
  using (
    user_id = (select auth.uid())
    or (
      target_page_id is not null
      and exists (
        select 1 from public.page_members pm
        where pm.page_id = page_post_reposts.target_page_id
          and pm.user_id = (select auth.uid())
          and pm.role in ('owner','admin')
      )
    )
  );

grant select, insert, delete on public.page_post_reposts to authenticated;

commit;
