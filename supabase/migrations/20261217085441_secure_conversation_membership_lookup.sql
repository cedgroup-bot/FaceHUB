-- Securely expose participant lists only to users who belong to that conversation.
create or replace function private.is_conversation_member(target_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.conversation_members cm
    where cm.conversation_id = target_conversation_id
      and cm.user_id = (select auth.uid())
  );
$$;
revoke all on function private.is_conversation_member(uuid) from public;
grant execute on function private.is_conversation_member(uuid) to authenticated;

drop policy if exists conversation_members_read_self on public.conversation_members;
create policy conversation_members_read_same_conversation on public.conversation_members
for select to authenticated
using ((select private.is_conversation_member(conversation_id)));

drop policy if exists conversations_read_member on public.conversations;
create policy conversations_read_member on public.conversations
for select to authenticated
using ((select private.is_conversation_member(id)));

drop policy if exists messages_read_member on public.messages;
create policy messages_read_member on public.messages
for select to authenticated
using ((select private.is_conversation_member(conversation_id)));
