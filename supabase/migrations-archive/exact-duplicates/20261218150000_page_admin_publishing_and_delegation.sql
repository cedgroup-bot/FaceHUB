-- Page publishing and admin delegation.
-- SECURITY DEFINER helper prevents recursive page_members RLS evaluation.
create or replace function public.facehub_is_page_admin(p_page_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $facehub$
  select exists (
    select 1 from public.page_members pm
    where pm.page_id = p_page_id
      and pm.user_id = auth.uid()
      and pm.role in ('owner','admin')
  );
$facehub$;

revoke all on function public.facehub_is_page_admin(uuid) from public;
grant execute on function public.facehub_is_page_admin(uuid) to authenticated;

-- Only Page owners/admins may publish as the Page. Editors and ordinary users cannot.
drop policy if exists page_posts_insert_editor on public.page_posts;
drop policy if exists page_posts_update_editor on public.page_posts;
drop policy if exists page_posts_delete_editor on public.page_posts;

create policy page_posts_insert_admin on public.page_posts
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and exists (
      select 1 from public.page_members pm
      where pm.page_id = page_posts.page_id
        and pm.user_id = (select auth.uid())
        and pm.role in ('owner','admin')
    )
  );

create policy page_posts_update_admin on public.page_posts
  for update to authenticated
  using (
    exists (
      select 1 from public.page_members pm
      where pm.page_id = page_posts.page_id
        and pm.user_id = (select auth.uid())
        and pm.role in ('owner','admin')
    )
  )
  with check (
    exists (
      select 1 from public.page_members pm
      where pm.page_id = page_posts.page_id
        and pm.user_id = (select auth.uid())
        and pm.role in ('owner','admin')
    )
  );

create policy page_posts_delete_admin on public.page_posts
  for delete to authenticated
  using (
    exists (
      select 1 from public.page_members pm
      where pm.page_id = page_posts.page_id
        and pm.user_id = (select auth.uid())
        and pm.role in ('owner','admin')
    )
  );

-- Owners can add Page admins. Existing admins can invite another admin (or
-- assign a lower operational role), but cannot grant ownership or self-promote.
drop policy if exists page_members_insert_creator on public.page_members;
create policy page_members_insert_owner_or_admin on public.page_members
  for insert to authenticated
  with check (
    (
      role = 'owner'
      and exists (
        select 1 from public.pages p
        where p.id = page_members.page_id
          and p.created_by = (select auth.uid())
          and page_members.user_id = (select auth.uid())
      )
    )
    or
    (
      user_id <> (select auth.uid())
      and role in ('admin','editor','moderator')
      and public.facehub_is_page_admin(page_members.page_id)
    )
  );
