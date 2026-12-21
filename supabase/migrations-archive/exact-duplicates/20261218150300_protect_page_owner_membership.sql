-- Prevent a Page owner from deleting their own owner membership.
-- Owners may remove non-owner members; ordinary members may leave voluntarily.
drop policy if exists page_members_delete_creator_or_self on public.page_members;
create policy page_members_delete_self_or_owner on public.page_members
for delete to authenticated
using (
  (user_id = (select auth.uid()) and role <> 'owner')
  or (
    user_id <> (select auth.uid())
    and role <> 'owner'
    and exists (
      select 1 from public.pages p
      where p.id = page_members.page_id
        and p.created_by = (select auth.uid())
    )
  )
);
