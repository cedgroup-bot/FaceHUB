-- Serialize Affinity slot acceptance per owner and role.
-- This prevents concurrent requests from passing the same capacity check.
create or replace function public.respond_affinity_request(p_request_id uuid, p_accept boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_req public.affinity_requests%rowtype;
  v_count integer;
  v_cap integer;
begin
  select * into v_req
    from public.affinity_requests
    where id = p_request_id
      and recipient_id = auth.uid()
      and status = 'pending'
    for update;

  if not found then
    raise exception 'Affinity request is no longer pending';
  end if;

  if p_accept then
    v_cap := case v_req.role
      when 'partner' then 1
      when 'bro' then 4
      when 'bestie' then 4
      when 'confidant' then 5
    end;

    -- Lock this user's role bucket before checking capacity.
    perform pg_advisory_xact_lock(
      hashtextextended(auth.uid()::text || ':' || v_req.role, 0)
    );

    if exists (
      select 1 from public.affinity_slots
      where owner_id = auth.uid() and friend_id = v_req.sender_id
    ) then
      raise exception 'This friend already has an Affinity slot';
    end if;

    select count(*) into v_count
      from public.affinity_slots
      where owner_id = auth.uid() and role = v_req.role;

    if v_count >= v_cap then
      raise exception 'No open slot for this Affinity role';
    end if;

    insert into public.affinity_slots(owner_id, role, friend_id)
      values (auth.uid(), v_req.role, v_req.sender_id);

    update public.affinity_requests
      set status = 'accepted', responded_at = now()
      where id = p_request_id;
  else
    update public.affinity_requests
      set status = 'declined', responded_at = now()
      where id = p_request_id;
  end if;
end;
$$;
