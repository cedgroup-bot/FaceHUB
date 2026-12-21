-- Require current conversation membership for message edits and deletes.
-- Replacing the original permissive policies is essential: RLS policies are
-- permissive by default, so adding a stricter policy alone would not tighten access.

drop policy if exists messages_update_sender on public.messages;
create policy messages_update_sender on public.messages
for update to authenticated
using (
  sender_id = (select auth.uid())
  and (select private.is_conversation_member(conversation_id))
)
with check (
  sender_id = (select auth.uid())
  and (select private.is_conversation_member(conversation_id))
);

drop policy if exists messages_delete_sender on public.messages;
create policy messages_delete_sender on public.messages
for delete to authenticated
using (
  sender_id = (select auth.uid())
  and (select private.is_conversation_member(conversation_id))
);
