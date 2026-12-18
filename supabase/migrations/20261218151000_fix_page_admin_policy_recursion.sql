-- Avoid recursive page_members RLS while checking admin delegation.
create or replace function public.facehub_is_page_admin(p_page_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $facehub$$
  select exists (
    select 1
    from public.page_members pm
    where pm.page_id = p_page_id
      and pm.user_id = auth.uid()
      and pm.role in ('owner','admin')
  );
$$facehub$;

revoke all on function public.facehub_is_page_admin(uuid) from public;
grant execute on function public.facehub_is_page_admin(uuid) to authenticated;

drop policy if exists page_members_insert_owner_or_admin on public.page_members;
create policy page_members_insert_owner_or_admin on public.page_members
  for insert to authenticated
  with check (
    (
      role = 'owner'
      and exists (
        select 1 from public.pages p
        where p.id = page_members.page_id
          and p.created_by = auth.uid()
          and page_members.user_id = auth.uid()
      )
    )
    or
    (
      user_id <> auth.uid()
      and role in ('admin','editor','moderator')
      and public.facehub_is_page_admin(page_members.page_id)
    )
  );
