-- Create conversations and all initial memberships atomically.
-- No client-side DELETE rollback policy is needed or exposed.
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

revoke all on function public.create_messenger_conversation(uuid[], text) from public, anon;
grant execute on function public.create_messenger_conversation(uuid[], text) to authenticated;

-- Remove the temporary rollback-only deletion mechanism. Conversation
-- creation is now transactional inside the RPC.
drop policy if exists conversations_delete_creator_uninitialized on public.conversations;
drop trigger if exists guard_conversation_bootstrap_delete on public.conversations;
drop function if exists private.guard_conversation_bootstrap_delete();
drop function if exists private.is_uninitialized_conversation(uuid);
