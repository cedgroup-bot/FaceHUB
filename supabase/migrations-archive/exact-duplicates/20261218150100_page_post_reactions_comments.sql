-- Page post engagement: isolated from personal-feed comments/reactions.
-- Apply only through the feature branch's reviewed migration workflow.
begin;

create table if not exists public.page_post_reactions (
  post_id uuid not null references public.page_posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  reaction text not null default 'like'
    check (reaction in ('like','love','care','haha','wow','sad','angry')),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create index if not exists page_post_reactions_post_idx
  on public.page_post_reactions(post_id, created_at desc);

create table if not exists public.page_post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.page_posts(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 3000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists page_post_comments_post_idx
  on public.page_post_comments(post_id, created_at asc);
create index if not exists page_post_comments_author_idx
  on public.page_post_comments(author_id, created_at desc);

alter table public.page_post_reactions enable row level security;
alter table public.page_post_comments enable row level security;

drop policy if exists page_post_reactions_read_authenticated on public.page_post_reactions;
create policy page_post_reactions_read_authenticated
  on public.page_post_reactions for select to authenticated using (
    exists (select 1 from public.page_posts pp where pp.id = page_post_reactions.post_id)
  );

drop policy if exists page_post_reactions_insert_self on public.page_post_reactions;
create policy page_post_reactions_insert_self
  on public.page_post_reactions for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.page_posts pp where pp.id = page_post_reactions.post_id)
  );

drop policy if exists page_post_reactions_update_self on public.page_post_reactions;
create policy page_post_reactions_update_self
  on public.page_post_reactions for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists page_post_reactions_delete_self on public.page_post_reactions;
create policy page_post_reactions_delete_self
  on public.page_post_reactions for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists page_post_comments_read_authenticated on public.page_post_comments;
create policy page_post_comments_read_authenticated
  on public.page_post_comments for select to authenticated using (
    exists (select 1 from public.page_posts pp where pp.id = page_post_comments.post_id)
  );

drop policy if exists page_post_comments_insert_self on public.page_post_comments;
create policy page_post_comments_insert_self
  on public.page_post_comments for insert to authenticated with check (
    author_id = (select auth.uid())
    and char_length(btrim(body)) between 1 and 3000
    and exists (select 1 from public.page_posts pp where pp.id = page_post_comments.post_id)
  );

drop policy if exists page_post_comments_update_self on public.page_post_comments;
create policy page_post_comments_update_self
  on public.page_post_comments for update to authenticated
  using (author_id = (select auth.uid()))
  with check (author_id = (select auth.uid()));

drop policy if exists page_post_comments_delete_author_or_page_manager on public.page_post_comments;
create policy page_post_comments_delete_author_or_page_manager
  on public.page_post_comments for delete to authenticated using (
    author_id = (select auth.uid())
    or exists (
      select 1
      from public.page_posts pp
      join public.page_members pm on pm.page_id = pp.page_id
      where pp.id = page_post_comments.post_id
        and pm.user_id = (select auth.uid())
        and pm.role in ('owner','admin','editor')
    )
  );

grant select, insert, update, delete
  on public.page_post_reactions, public.page_post_comments to authenticated;

-- RPCs use SECURITY INVOKER so table grants and RLS remain authoritative.
create or replace function public.set_page_post_reaction(
  p_post_id uuid,
  p_reaction text default 'like'
) returns boolean
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid := auth.uid();
  v_existing text;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_reaction is null or p_reaction not in ('like','love','care','haha','wow','sad','angry') then
    raise exception 'Unsupported reaction' using errcode = '22023';
  end if;

  select reaction into v_existing
    from public.page_post_reactions
    where post_id = p_post_id and user_id = v_user_id;

  if v_existing = p_reaction then
    delete from public.page_post_reactions
      where post_id = p_post_id and user_id = v_user_id;
    return false;
  end if;

  insert into public.page_post_reactions(post_id, user_id, reaction)
    values (p_post_id, v_user_id, p_reaction)
    on conflict (post_id, user_id)
    do update set reaction = excluded.reaction, created_at = now();
  return true;
end;
$$;

create or replace function public.add_page_post_comment(
  p_post_id uuid,
  p_body text
) returns public.page_post_comments
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid := auth.uid();
  v_comment public.page_post_comments;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if char_length(btrim(coalesce(p_body,''))) not between 1 and 3000 then
    raise exception 'Comment must be 1–3000 characters' using errcode = '22023';
  end if;

  insert into public.page_post_comments(post_id, author_id, body)
    values (p_post_id, v_user_id, btrim(p_body))
    returning * into v_comment;
  return v_comment;
end;
$$;

revoke all on function public.set_page_post_reaction(uuid,text) from public, anon;
revoke all on function public.add_page_post_comment(uuid,text) from public, anon;
grant execute on function public.set_page_post_reaction(uuid,text) to authenticated;
grant execute on function public.add_page_post_comment(uuid,text) to authenticated;


-- A user's reaction belongs to one post and cannot be transferred by direct table updates.
create or replace function public.prevent_page_post_reaction_identity_change()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $fn$
begin
  if new.post_id is distinct from old.post_id
     or new.user_id is distinct from old.user_id then
    raise exception 'Reaction post and owner cannot be changed'
      using errcode = '22023';
  end if;
  return new;
end;
$fn$;

drop trigger if exists page_post_reactions_identity_immutable on public.page_post_reactions;
create trigger page_post_reactions_identity_immutable
before update on public.page_post_reactions
for each row execute function public.prevent_page_post_reaction_identity_change();

-- Keep comment edit timestamps accurate and calculate dashboard engagement in SQL.
create or replace function public.set_page_post_comment_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $fn$
begin
  if new.post_id is distinct from old.post_id
     or new.author_id is distinct from old.author_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Comment identity and creation time cannot be changed'
      using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$fn$;

drop trigger if exists page_post_comments_set_updated_at on public.page_post_comments;
create trigger page_post_comments_set_updated_at
before update on public.page_post_comments
for each row execute function public.set_page_post_comment_updated_at();

create or replace function public.get_page_post_engagement_summary(p_post_ids uuid[])
returns table (
  post_id uuid,
  reaction_count bigint,
  comment_count bigint,
  my_reaction text
)
language plpgsql
security invoker
set search_path = pg_catalog, public
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  return query
  select
    p.id,
    (select count(*) from public.page_post_reactions r where r.post_id = p.id),
    (select count(*) from public.page_post_comments c where c.post_id = p.id),
    (select r.reaction from public.page_post_reactions r
      where r.post_id = p.id and r.user_id = auth.uid())
  from unnest(coalesce(p_post_ids, '{}'::uuid[])) requested(post_id)
  join public.page_posts p on p.id = requested.post_id;
end;
$fn$;

revoke all on function public.get_page_post_engagement_summary(uuid[]) from public, anon;
grant execute on function public.get_page_post_engagement_summary(uuid[]) to authenticated;

commit;
