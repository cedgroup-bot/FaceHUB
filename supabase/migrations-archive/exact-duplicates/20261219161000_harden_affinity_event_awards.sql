-- Validate every Affinity award against the actual social record.
-- The client cannot mint points by supplying an arbitrary UUID.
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
  if not exists (
    select 1 from public.friend_requests fr
    where fr.status = 'accepted'
      and ((fr.requester_id = v_owner and fr.recipient_id = p_friend_id)
        or (fr.requester_id = p_friend_id and fr.recipient_id = v_owner))
  ) then
    raise exception 'Affinity is available only between friends';
  end if;

  -- Each event must be performed by the authenticated owner and involve the
  -- selected friend. Page reposts count only when the friend authored the source.
  if p_event_type = 'message' then
    select exists (
      select 1
      from public.messages m
      join public.conversation_members mine
        on mine.conversation_id = m.conversation_id and mine.user_id = v_owner
      join public.conversation_members theirs
        on theirs.conversation_id = m.conversation_id and theirs.user_id = p_friend_id
      where m.id = p_source_id and m.sender_id = v_owner
    ) into v_valid;
    v_points := 2;
  elsif p_event_type = 'reaction' then
    select exists (
      select 1
      from public.post_reactions r
      join public.posts p on p.id = r.post_id
      where r.post_id = p_source_id and r.user_id = v_owner
        and p.author_id = p_friend_id
    ) into v_valid;
    v_points := 3;
  elsif p_event_type = 'comment' then
    select exists (
      select 1
      from public.comments c
      join public.posts p on p.id = c.post_id
      where c.id = p_source_id and c.author_id = v_owner
        and p.author_id = p_friend_id
    ) into v_valid;
    v_points := 3;
  elsif p_event_type = 'repost' then
    select exists (
      select 1
      from public.page_post_reposts r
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

revoke all on function public.add_affinity_points(uuid,text,uuid) from public, anon;
grant execute on function public.add_affinity_points(uuid,text,uuid) to authenticated;
