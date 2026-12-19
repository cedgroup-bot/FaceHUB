-- Match the profile/search Message actions: allow direct messages to any
-- registered account unless either participant has blocked the other.
-- Group conversations remain limited to accepted friends.
create or replace function public.create_messenger_conversation(
  p_member_ids uuid[],
  p_title text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_conversation_id uuid := gen_random_uuid();
  v_member_ids uuid[];
  v_member_count integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select array_agg(member_id order by member_id)
    into v_member_ids
  from (
    select distinct member_id
    from unnest(coalesce(p_member_ids, array[]::uuid[]) || array[v_user_id]) as member_id
    where member_id is not null
  ) members;

  v_member_count := coalesce(array_length(v_member_ids, 1), 0);
  if v_member_count < 2 then
    raise exception 'Choose at least one other person to message' using errcode = '22023';
  end if;

  if exists (
    select 1
    from unnest(v_member_ids) requested(member_id)
    left join auth.users u on u.id = requested.member_id
    where u.id is null
  ) then
    raise exception 'One or more selected accounts do not exist' using errcode = '22023';
  end if;

  if exists (
    select 1
    from unnest(v_member_ids) requested(member_id)
    where requested.member_id <> v_user_id
      and exists (
        select 1
        from public.blocked_users bu
        where (bu.blocker_id = v_user_id and bu.blocked_id = requested.member_id)
           or (bu.blocker_id = requested.member_id and bu.blocked_id = v_user_id)
      )
  ) then
    raise exception 'You cannot message an account involved in a block relationship'
      using errcode = '42501';
  end if;

  if v_member_count > 2 and exists (
    select 1
    from unnest(v_member_ids) requested(member_id)
    where requested.member_id <> v_user_id
      and not exists (
        select 1
        from public.friend_requests fr
        where fr.status = 'accepted'
          and ((fr.requester_id = v_user_id and fr.recipient_id = requested.member_id)
            or (fr.requester_id = requested.member_id and fr.recipient_id = v_user_id))
      )
  ) then
    raise exception 'Group conversations require accepted friends'
      using errcode = '42501';
  end if;

  insert into public.conversations (id, kind, title, created_by)
  values (
    v_conversation_id,
    case when v_member_count > 2 then 'group' else 'direct' end,
    nullif(trim(p_title), ''),
    v_user_id
  );

  insert into public.conversation_members (conversation_id, user_id, role)
  select v_conversation_id, member_id,
         case when member_id = v_user_id then 'owner' else 'member' end
  from unnest(v_member_ids) member_id;

  return v_conversation_id;
end;
$function$;
