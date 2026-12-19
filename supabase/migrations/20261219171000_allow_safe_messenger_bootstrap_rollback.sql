-- Permit the client-side conversation bootstrap to clean up only a conversation
-- that never acquired members or messages after a failed membership insert.
create or replace function private.is_uninitialized_conversation(target_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
set row_security = off
as $function$
  select
    exists (
      select 1
      from public.conversations c
      where c.id = target_conversation_id
    )
    and not exists (
      select 1
      from public.conversation_members cm
      where cm.conversation_id = target_conversation_id
    )
    and not exists (
      select 1
      from public.messages m
      where m.conversation_id = target_conversation_id
    );
$function$;

revoke all on function private.is_uninitialized_conversation(uuid) from public;
grant execute on function private.is_uninitialized_conversation(uuid) to authenticated;

drop policy if exists conversations_delete_creator_uninitialized on public.conversations;
create policy conversations_delete_creator_uninitialized
on public.conversations
for delete
to authenticated
using (
  created_by = (select auth.uid())
  and private.is_uninitialized_conversation(id)
);
