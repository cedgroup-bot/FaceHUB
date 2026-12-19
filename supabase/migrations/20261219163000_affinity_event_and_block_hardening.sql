-- Tighten event provenance and prevent Affinity requests across blocked accounts.
create or replace function public.add_affinity_points(
  p_friend_id uuid, p_event_type text, p_source_id uuid
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid := auth.uid();
  v_points integer;
  v_total integer;
  v_valid boolean := false;
begin
  if v_owner is null or p_friend_id is null or p_friend_id = v_owner or p_source_id is null then
    raise exception 'A signed-in user and valid friend are required';
  end if;
  if p_event_type is null or p_event_type not in ('message','reaction','comment','repost') then
    raise exception 'Unsupported or unverifiable Affinity event';
  end if;
  if exists (
    select 1 from public.blocked_users b
    where (b.blocker_id = v_owner and b.blocked_id = p_friend_id)
       or (b.blocker_id = p_friend_id and b.blocked_id = v_owner)
  ) then
    raise exception 'Affinity is unavailable while either account has blocked the other';
  end if;
  if not exists (
    select 1 from public.friend_requests fr
    where fr.status = 'accepted'
      and ((fr.requester_id = v_owner and fr.recipient_id = p_friend_id)
        or (fr.requester_id = p_friend_id and fr.recipient_id = v_owner))
  ) then
    raise exception 'Affinity is available only between friends';
  end if;

  if p_event_type = 'message' then
    select exists (
      select 1
      from public.messages m
      join public.conversation_members mine
        on mine.conversation_id = m.conversation_id and mine.user_id = v_owner
      join public.conversation_members theirs
        on theirs.conversation_id = m.conversation_id and theirs.user_id = p_friend_id
      where m.id = p_source_id and m.sender_id = v_owner
        and (select count(*) from public.conversation_members cm
             where cm.conversation_id = m.conversation_id) = 2
    ) into v_valid;
    v_points := 2;
  elsif p_event_type = 'reaction' then
    select exists (
      select 1 from public.post_reactions r
      join public.posts p on p.id = r.post_id
      where r.post_id = p_source_id and r.user_id = v_owner
        and p.author_id = p_friend_id
    ) into v_valid;
    v_points := 3;
  elsif p_event_type = 'comment' then
    select exists (
      select 1 from public.comments c
      join public.posts p on p.id = c.post_id
      where c.id = p_source_id and c.author_id = v_owner
        and p.author_id = p_friend_id
    ) into v_valid;
    v_points := 3;
  elsif p_event_type = 'repost' then
    select exists (
      select 1 from public.page_post_reposts r
      join public.page_posts pp on pp.id = r.source_post_id
      where r.id = p_source_id and r.user_id = v_owner
        and pp.author_id = p_friend_id
    ) into v_valid;
    v_points := 5;
  end if;

  if not v_valid then
    raise exception 'Affinity event does not exist or does not involve this friend';
  end if;

  insert into public.affinity_events(owner_id, friend_id, event_type, source_id, points)
  values (v_owner, p_friend_id, p_event_type, p_source_id, v_points)
  on conflict (owner_id, event_type, source_id) do nothing;

  if not found then
    select points into v_total from public.affinity_familiarity
    where owner_id = v_owner and friend_id = p_friend_id;
    return coalesce(v_total, 0);
  end if;

  insert into public.affinity_familiarity(owner_id, friend_id, points)
  values (v_owner, p_friend_id, v_points)
  on conflict (owner_id, friend_id) do update
    set points = public.affinity_familiarity.points + excluded.points,
        updated_at = now()
  returning points into v_total;
  return v_total;
end;
$$;

create or replace function public.send_affinity_request(p_recipient_id uuid, p_role text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sender uuid := auth.uid();
  v_id uuid;
begin
  if v_sender is null or p_recipient_id is null or p_recipient_id = v_sender then
    raise exception 'Choose another signed-in friend';
  end if;
  if p_role is null or p_role not in ('partner','bro','bestie','confidant') then
    raise exception 'Invalid Affinity role';
  end if;
  if exists (
    select 1 from public.blocked_users b
    where (b.blocker_id = v_sender and b.blocked_id = p_recipient_id)
       or (b.blocker_id = p_recipient_id and b.blocked_id = v_sender)
  ) then
    raise exception 'Affinity is unavailable while either account has blocked the other';
  end if;
  if not exists (
    select 1 from public.friend_requests fr
    where fr.status = 'accepted'
      and ((fr.requester_id = v_sender and fr.recipient_id = p_recipient_id)
        or (fr.requester_id = p_recipient_id and fr.recipient_id = v_sender))
  ) then
    raise exception 'You can send Affinity requests only to friends';
  end if;
  if coalesce((select points from public.affinity_familiarity
      where owner_id = v_sender and friend_id = p_recipient_id), 0) < 150 then
    raise exception 'Reach 150 familiarity points before sending a request';
  end if;
  insert into public.affinity_requests(sender_id, recipient_id, role)
  values (v_sender, p_recipient_id, p_role)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.add_affinity_points(uuid,text,uuid) from public, anon;
revoke all on function public.send_affinity_request(uuid,text) from public, anon;
grant execute on function public.add_affinity_points(uuid,text,uuid) to authenticated;
grant execute on function public.send_affinity_request(uuid,text) to authenticated;
