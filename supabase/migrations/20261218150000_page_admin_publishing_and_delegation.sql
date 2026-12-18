-- Page publishing and admin delegation.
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
      and exists (
        select 1 from public.page_members actor
        where actor.page_id = page_members.page_id
          and actor.user_id = (select auth.uid())
          and actor.role in ('owner','admin')
      )
    )
  );
