-- Allow delegated Page admins to manage Page settings and branding metadata.
-- Keep the original creator immutable so delegated admins cannot transfer ownership.

create policy pages_update_owner_or_admin
  on public.pages
  for update to authenticated
  using (public.facehub_is_page_admin(id))
  with check (public.facehub_is_page_admin(id));

create or replace function public.facehub_prevent_page_creator_change()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $facehub$
begin
  if new.created_by is distinct from old.created_by then
    raise exception 'Page creator cannot be changed';
  end if;
  return new;
end;
$facehub$;

revoke all on function public.facehub_prevent_page_creator_change() from public, anon, authenticated;

drop trigger if exists facehub_pages_creator_immutable on public.pages;
create trigger facehub_pages_creator_immutable
  before update of created_by on public.pages
  for each row execute function public.facehub_prevent_page_creator_change();
