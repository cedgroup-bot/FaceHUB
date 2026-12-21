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
