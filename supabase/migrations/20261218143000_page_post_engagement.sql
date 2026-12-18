-- Page post engagement is separate from personal post engagement.
create table if not exists public.page_post_reactions (
  page_post_id uuid not null references public.page_posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  reaction text not null default 'like' check (reaction in ('like','love','care','haha','wow','sad','angry')),
  created_at timestamptz not null default now(),
  primary key (page_post_id, user_id)
);
create index if not exists page_post_reactions_post_idx on public.page_post_reactions(page_post_id);

create table if not exists public.page_post_comments (
  id uuid primary key default gen_random_uuid(),
  page_post_id uuid not null references public.page_posts(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(trim(body)) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index if not exists page_post_comments_post_created_idx
  on public.page_post_comments(page_post_id, created_at);

alter table public.page_post_reactions enable row level security;
alter table public.page_post_comments enable row level security;

drop policy if exists page_post_reactions_read_authenticated on public.page_post_reactions;
create policy page_post_reactions_read_authenticated on public.page_post_reactions
  for select to authenticated using (true);
drop policy if exists page_post_reactions_insert_self on public.page_post_reactions;
create policy page_post_reactions_insert_self on public.page_post_reactions
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists page_post_reactions_update_self on public.page_post_reactions;
create policy page_post_reactions_update_self on public.page_post_reactions
  for update to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists page_post_reactions_delete_self on public.page_post_reactions;
create policy page_post_reactions_delete_self on public.page_post_reactions
  for delete to authenticated using (user_id = (select auth.uid()));

drop policy if exists page_post_comments_read_authenticated on public.page_post_comments;
create policy page_post_comments_read_authenticated on public.page_post_comments
  for select to authenticated using (true);
drop policy if exists page_post_comments_insert_self on public.page_post_comments;
create policy page_post_comments_insert_self on public.page_post_comments
  for insert to authenticated with check (
    author_id = (select auth.uid()) and char_length(trim(body)) between 1 and 5000
  );
drop policy if exists page_post_comments_delete_self on public.page_post_comments;
create policy page_post_comments_delete_self on public.page_post_comments
  for delete to authenticated using (author_id = (select auth.uid()));

grant select, insert, update, delete on public.page_post_reactions to authenticated;
grant select, insert, delete on public.page_post_comments to authenticated;
