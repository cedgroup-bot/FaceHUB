-- Keep the Page-admin predicate callable by authenticated policy evaluation only.
revoke all on function public.facehub_is_page_admin(uuid) from public;
revoke all on function public.facehub_is_page_admin(uuid) from anon;
grant execute on function public.facehub_is_page_admin(uuid) to authenticated;

-- Evaluate auth.uid() once per statement instead of once per candidate row.
drop policy if exists page_members_insert_owner_or_admin on public.page_members;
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
  or (
    user_id <> (select auth.uid())
    and role in ('admin','editor','moderator')
    and public.facehub_is_page_admin(page_members.page_id)
  )
);