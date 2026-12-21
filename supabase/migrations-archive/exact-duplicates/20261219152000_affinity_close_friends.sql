-- MLBB-style Affinity: server-authoritative, account-scoped relationship data.
create table if not exists public.affinity_familiarity (
  owner_id uuid not null references auth.users(id) on delete cascade,
  friend_id uuid not null references auth.users(id) on delete cascade,
  points integer not null default 0 check (points >= 0),
  updated_at timestamptz not null default now(),
  primary key (owner_id, friend_id),
  check (owner_id <> friend_id)
);

create table if not exists public.affinity_slots (
  owner_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('partner','bro','bestie','confidant')),
  friend_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (owner_id, role, friend_id),
  unique (owner_id, friend_id),
  check (owner_id <> friend_id)
);

create table if not exists public.affinity_requests (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('partner','bro','bestie','confidant')),
  status text not null default 'pending' check (status in ('pending','accepted','declined','cancelled')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (sender_id <> recipient_id)
);
create unique index if not exists affinity_one_pending_pair
  on public.affinity_requests (least(sender_id, recipient_id), greatest(sender_id, recipient_id))
  where status = 'pending';
create index if not exists affinity_requests_recipient_status
  on public.affinity_requests (recipient_id, status, created_at desc);

create table if not exists public.affinity_events (
  owner_id uuid not null references auth.users(id) on delete cascade,
  friend_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null check (event_type in ('message','reaction','comment','repost','gift')),
  source_id uuid not null,
  points integer not null check (points in (2,3,5,10)),
  created_at timestamptz not null default now(),
  primary key (owner_id, event_type, source_id),
  check (owner_id <> friend_id)
);

alter table public.affinity_familiarity enable row level security;
alter table public.affinity_slots enable row level security;
alter table public.affinity_requests enable row level security;
alter table public.affinity_events enable row level security;

drop policy if exists affinity_familiarity_read_own on public.affinity_familiarity;
create policy affinity_familiarity_read_own on public.affinity_familiarity
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists affinity_slots_read_own on public.affinity_slots;
create policy affinity_slots_read_own on public.affinity_slots
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists affinity_requests_read_participant on public.affinity_requests;
create policy affinity_requests_read_participant on public.affinity_requests
  for select to authenticated using (sender_id = auth.uid() or recipient_id = auth.uid());

create or replace function public.add_affinity_points(
  p_friend_id uuid, p_event_type text, p_source_id uuid
) returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_owner uuid := auth.uid(); v_points integer; v_total integer;
begin
  if v_owner is null or p_friend_id is null or p_friend_id = v_owner or p_source_id is null then
    raise exception 'A signed-in user and valid friend are required';
  end if;
  if p_event_type not in ('message','reaction','comment','repost','gift') then
    raise exception 'Unsupported affinity event';
  end if;
  if not exists (
    select 1 from public.friend_requests fr
    where fr.status = 'accepted'
      and ((fr.requester_id = v_owner and fr.recipient_id = p_friend_id)
        or (fr.requester_id = p_friend_id and fr.recipient_id = v_owner))
  ) then raise exception 'Affinity is available only between friends'; end if;
  v_points := case p_event_type when 'message' then 2 when 'reaction' then 3
    when 'comment' then 3 when 'repost' then 5 when 'gift' then 10 end;
  insert into public.affinity_events(owner_id, friend_id, event_type, source_id, points)
  values (v_owner, p_friend_id, p_event_type, p_source_id, v_points)
  on conflict do nothing;
  if not found then
    select points into v_total from public.affinity_familiarity
    where owner_id = v_owner and friend_id = p_friend_id;
    return coalesce(v_total, 0);
  end if;
  insert into public.affinity_familiarity(owner_id, friend_id, points)
  values (v_owner, p_friend_id, v_points)
  on conflict (owner_id, friend_id) do update
    set points = public.affinity_familiarity.points + excluded.points, updated_at = now()
  returning points into v_total;
  return v_total;
end;
$$;

create or replace function public.send_affinity_request(p_recipient_id uuid, p_role text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_sender uuid := auth.uid(); v_id uuid;
begin
  if v_sender is null or p_recipient_id is null or p_recipient_id = v_sender then
    raise exception 'Choose another signed-in friend';
  end if;
  if p_role not in ('partner','bro','bestie','confidant') then raise exception 'Invalid Affinity role'; end if;
  if not exists (select 1 from public.friend_requests fr where fr.status='accepted'
    and ((fr.requester_id=v_sender and fr.recipient_id=p_recipient_id)
      or (fr.requester_id=p_recipient_id and fr.recipient_id=v_sender))) then
    raise exception 'You can send Affinity requests only to friends';
  end if;
  if coalesce((select points from public.affinity_familiarity
      where owner_id=v_sender and friend_id=p_recipient_id),0) < 150 then
    raise exception 'Reach 150 familiarity points before sending a request';
  end if;
  insert into public.affinity_requests(sender_id,recipient_id,role)
    values(v_sender,p_recipient_id,p_role) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.respond_affinity_request(p_request_id uuid, p_accept boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_req public.affinity_requests%rowtype; v_count integer; v_cap integer;
begin
  select * into v_req from public.affinity_requests
    where id=p_request_id and recipient_id=auth.uid() and status='pending' for update;
  if not found then raise exception 'Affinity request is no longer pending'; end if;
  if p_accept then
    v_cap := case v_req.role when 'partner' then 1 when 'bro' then 4
      when 'bestie' then 4 when 'confidant' then 5 end;
    select count(*) into v_count from public.affinity_slots
      where owner_id=auth.uid() and role=v_req.role;
    if v_count >= v_cap then raise exception 'No open slot for this Affinity role'; end if;
    insert into public.affinity_slots(owner_id,role,friend_id)
      values(auth.uid(),v_req.role,v_req.sender_id)
      on conflict (owner_id,friend_id) do nothing;
    update public.affinity_requests set status='accepted',responded_at=now() where id=p_request_id;
  else
    update public.affinity_requests set status='declined',responded_at=now() where id=p_request_id;
  end if;
end;
$$;

create or replace function public.remove_affinity_slot(p_friend_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  delete from public.affinity_slots where owner_id=auth.uid() and friend_id=p_friend_id;
  if not found then raise exception 'Affinity slot not found'; end if;
end;
$$;

revoke all on function public.add_affinity_points(uuid,text,uuid) from public;
revoke all on function public.send_affinity_request(uuid,text) from public;
revoke all on function public.respond_affinity_request(uuid,boolean) from public;
revoke all on function public.remove_affinity_slot(uuid) from public;
grant execute on function public.add_affinity_points(uuid,text,uuid) to authenticated;
grant execute on function public.send_affinity_request(uuid,text) to authenticated;
grant execute on function public.respond_affinity_request(uuid,boolean) to authenticated;
grant execute on function public.remove_affinity_slot(uuid) to authenticated;
