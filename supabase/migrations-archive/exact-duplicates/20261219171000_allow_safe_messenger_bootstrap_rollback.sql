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

-- Defense in depth: enforce the rollback-only rule independently of RLS policy
-- evaluation. This trigger runs with the function owner's privileges and checks
-- the underlying rows, so an accidentally broad DELETE policy cannot erase an
-- initialized conversation or another user's conversation.
create or replace function private.guard_conversation_bootstrap_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
begin
  if old.created_by is distinct from (select auth.uid()) then
    raise exception 'Only the conversation creator may roll back bootstrap'
      using errcode = '42501';
  end if;

  if exists (
    select 1 from public.conversation_members cm
    where cm.conversation_id = old.id
  ) or exists (
    select 1 from public.messages m
    where m.conversation_id = old.id
  ) then
    raise exception 'An initialized conversation cannot be deleted by bootstrap rollback'
      using errcode = '42501';
  end if;

  return old;
end;
$function$;

revoke all on function private.guard_conversation_bootstrap_delete() from public;
drop trigger if exists guard_conversation_bootstrap_delete on public.conversations;
create trigger guard_conversation_bootstrap_delete
before delete on public.conversations
for each row execute function private.guard_conversation_bootstrap_delete();
