-- Safe Page administrator delegation and revocation.
-- Admins may add other admins; only the owner may revoke an administrator.
create or replace function public.facehub_manage_page_admin(
  p_page_id uuid,
  p_user_id uuid,
  p_action text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $fn$
declare
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_target_role text;
begin
  if v_actor is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_action not in ('add','remove') then
    raise exception 'Action must be add or remove' using errcode = '22023';
  end if;
  if p_user_id is null or p_user_id = v_actor then
    raise exception 'Cannot change your own administrator membership' using errcode = '22023';
  end if;

  select pm.role into v_actor_role
  from public.page_members pm
  where pm.page_id = p_page_id and pm.user_id = v_actor;

  if v_actor_role not in ('owner','admin') or v_actor_role is null then
    raise exception 'Only Page owners and admins can manage administrators'
      using errcode = '42501';
  end if;

  select pm.role into v_target_role
  from public.page_members pm
  where pm.page_id = p_page_id and pm.user_id = p_user_id;

  if p_action = 'add' then
    if v_target_role = 'owner' then
      raise exception 'The Page owner cannot be changed' using errcode = '22023';
    end if;
    insert into public.page_members(page_id,user_id,role)
    values (p_page_id,p_user_id,'admin')
    on conflict (page_id,user_id) do update set role = 'admin'
      where public.page_members.role <> 'owner';
    return true;
  end if;

  if v_actor_role <> 'owner' then
    raise exception 'Only the Page owner can revoke administrator access'
      using errcode = '42501';
  end if;
  if v_target_role = 'owner' then
    raise exception 'The Page owner cannot be removed' using errcode = '22023';
  end if;
  delete from public.page_members
  where page_id = p_page_id and user_id = p_user_id and role = 'admin';
  return found;
end;
$fn$;

revoke all on function public.facehub_manage_page_admin(uuid,uuid,text) from public, anon;
grant execute on function public.facehub_manage_page_admin(uuid,uuid,text) to authenticated;
