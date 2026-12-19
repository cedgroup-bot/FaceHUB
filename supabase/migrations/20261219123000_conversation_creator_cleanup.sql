-- Allow a conversation creator to remove a conversation they just created
-- when adding its initial membership fails. This is narrowly scoped to the
-- authenticated creator and does not grant access to other users' conversations.
drop policy if exists conversations_delete_creator on public.conversations;
create policy conversations_delete_creator
  on public.conversations
  for delete
  to authenticated
  using (created_by = (select auth.uid()));
