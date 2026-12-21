-- Do not accept stale Affinity requests after the underlying friendship ends.
create or replace function public.respond_affinity_request(p_request_id uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid := auth.uid();
  v_req public.affinity_requests%rowtype;
  v_count integer;
  v_cap integer;
begin
  if v_owner is null then
    raise exception 'Sign in to respond to Affinity requests';
  end if;

  select * into v_req
  from public.affinity_requests
  where id = p_request_id
    and recipient_id = v_owner
    and status = 'pending'
  for update;

  if not found then
    raise exception 'Affinity request is no longer pending';
  end if;

  if p_accept then
    if not exists (
      select 1 from public.friend_requests fr
      where fr.status = 'accepted'
        and ((fr.requester_id = v_owner and fr.recipient_id = v_req.sender_id)
          or (fr.requester_id = v_req.sender_id and fr.recipient_id = v_owner))
    ) then
      raise exception 'You must still be friends to accept this Affinity request';
    end if;

    if exists (
      select 1 from public.blocked_users b
      where (b.blocker_id = v_owner and b.blocked_id = v_req.sender_id)
         or (b.blocker_id = v_req.sender_id and b.blocked_id = v_owner)
    ) then
      raise exception 'Affinity is unavailable while either account has blocked the other';
    end if;

    perform pg_advisory_xact_lock(
      hashtextextended(v_owner::text || ':' || v_req.role, 0)
    );

    if exists (
      select 1 from public.affinity_slots
      where owner_id = v_owner and friend_id = v_req.sender_id
    ) then
      raise exception 'This friend already has an Affinity slot';
    end if;

    v_cap := case v_req.role
      when 'partner' then 1
      when 'bro' then 4
      when 'bestie' then 4
      when 'confidant' then 5
      else null
    end;
    if v_cap is null then raise exception 'Invalid Affinity role'; end if;

    select count(*) into v_count
    from public.affinity_slots
    where owner_id = v_owner and role = v_req.role;

    if v_count >= v_cap then
      raise exception 'No open slot for this Affinity role';
    end if;

    insert into public.affinity_slots(owner_id, role, friend_id)
    values (v_owner, v_req.role, v_req.sender_id);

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

revoke all on function public.respond_affinity_request(uuid,boolean) from public, anon;
grant execute on function public.respond_affinity_request(uuid,boolean) to authenticated;
