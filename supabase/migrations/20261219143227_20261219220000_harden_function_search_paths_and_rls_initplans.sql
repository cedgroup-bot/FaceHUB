begin;

-- Evaluate auth.uid() once per statement instead of once per candidate row.
alter policy affinity_familiarity_read_own
  on public.affinity_familiarity
  using (owner_id = (select auth.uid()));

alter policy affinity_slots_read_own
  on public.affinity_slots
  using (owner_id = (select auth.uid()));

alter policy affinity_requests_read_participant
  on public.affinity_requests
  using (sender_id = (select auth.uid()) or recipient_id = (select auth.uid()));

-- Keep SECURITY DEFINER routines on a controlled, deterministic search path.
-- pg_catalog is explicitly first; pg_temp is explicitly last.
alter function public.add_affinity_points(uuid, text, uuid)
  set search_path = pg_catalog, public, pg_temp;
alter function public.respond_affinity_request(uuid, boolean)
  set search_path = pg_catalog, public, pg_temp;
alter function public.send_affinity_request(uuid, text)
  set search_path = pg_catalog, public, pg_temp;
alter function public.remove_affinity_slot(uuid)
  set search_path = pg_catalog, public, pg_temp;
alter function public.facehub_is_page_admin(uuid)
  set search_path = pg_catalog, public, pg_temp;
alter function public.facehub_manage_page_admin(uuid, uuid, text)
  set search_path = pg_catalog, public, pg_temp;

commit;