-- Harden public SECURITY DEFINER RPCs against object-shadowing via public/temporary schemas.
-- Every relation referenced by these functions is schema-qualified, so an empty
-- search_path is safe and removes the advisor's mutable-schema warning.
alter function public.add_affinity_points(uuid, text, uuid) set search_path = '';
alter function public.facehub_enqueue_page_media_cleanup(uuid, text) set search_path = '';
alter function public.facehub_is_page_admin(uuid) set search_path = '';
alter function public.facehub_manage_page_admin(uuid, uuid, text) set search_path = '';
alter function public.remove_affinity_slot(uuid) set search_path = '';
alter function public.respond_affinity_request(uuid, boolean) set search_path = '';
alter function public.send_affinity_request(uuid, text) set search_path = '';

-- Make the intended authenticated-only RPC boundary explicit. Local Supabase
-- defaults can grant EXECUTE to anon/PUBLIC unless each function is revoked.
revoke all on function public.add_affinity_points(uuid, text, uuid) from public, anon;
revoke all on function public.facehub_enqueue_page_media_cleanup(uuid, text) from public, anon;
revoke all on function public.facehub_is_page_admin(uuid) from public, anon;
revoke all on function public.facehub_manage_page_admin(uuid, uuid, text) from public, anon;
revoke all on function public.remove_affinity_slot(uuid) from public, anon;
revoke all on function public.respond_affinity_request(uuid, boolean) from public, anon;
revoke all on function public.send_affinity_request(uuid, text) from public, anon;

grant execute on function public.add_affinity_points(uuid, text, uuid) to authenticated;
grant execute on function public.facehub_enqueue_page_media_cleanup(uuid, text) to authenticated;
grant execute on function public.facehub_is_page_admin(uuid) to authenticated;
grant execute on function public.facehub_manage_page_admin(uuid, uuid, text) to authenticated;
grant execute on function public.remove_affinity_slot(uuid) to authenticated;
grant execute on function public.respond_affinity_request(uuid, boolean) to authenticated;
grant execute on function public.send_affinity_request(uuid, text) to authenticated;
