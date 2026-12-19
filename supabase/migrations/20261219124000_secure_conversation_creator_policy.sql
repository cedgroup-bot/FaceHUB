-- Break the RLS cycle during initial membership creation.
-- conversation_members INSERT/DELETE policies previously queried conversations
-- directly, whose SELECT policy itself requires existing membership.
create or replace function private.is_conversation_creator(target_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.conversations c
    where c.id = target_conversation_id
      and c.created_by = (select auth.uid())
  );
$$;

revoke all on function private.is_conversation_creator(uuid) from public;
grant execute on function private.is_conversation_creator(uuid) to authenticated;

drop policy if exists conversation_members_insert_creator on public.conversation_members;
create policy conversation_members_insert_creator
on public.conversation_members
for insert
to authenticated
with check ((select private.is_conversation_creator(conversation_id)));

drop policy if exists conversation_members_delete_self_or_creator on public.conversation_members;
create policy conversation_members_delete_self_or_creator
on public.conversation_members
for delete
to authenticated
using (
  user_id = (select auth.uid())
  or (select private.is_conversation_creator(conversation_id))
);
