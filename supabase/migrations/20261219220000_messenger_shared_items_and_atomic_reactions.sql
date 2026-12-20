-- Atomic Feed reaction changes and structured Messenger share previews.
begin;

-- Upsert can replace an existing reaction without a delete/insert gap.
drop policy if exists reactions_update_self on public.post_reactions;
create policy reactions_update_self on public.post_reactions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Shared post/note previews live with the message, so they are delivered and
-- retained under the same conversation-membership RLS as ordinary messages.
alter table public.messages
  add column if not exists shared_item jsonb;

alter table public.messages
  drop constraint if exists messages_shared_item_shape_check;

alter table public.messages
  add constraint messages_shared_item_shape_check
  check (
    shared_item is null
    or (
      jsonb_typeof(shared_item) = 'object'
      and coalesce(shared_item->>'type', '') in ('post', 'note')
      and coalesce(shared_item->>'id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and char_length(coalesce(shared_item->>'author', '')) between 1 and 120
      and char_length(coalesce(shared_item->>'text', '')) between 1 and 3000
    )
  );

commit;
