-- Regression test for the Messenger first-member RLS cycle.
-- Verifies creator bootstrap, creator-only invitations, and conversation isolation.
begin;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('a6700000-0000-4000-8000-000000000067', 'authenticated', 'authenticated', 'messenger-owner-67@example.invalid', '', now(), now(), now()),
  ('b6700000-0000-4000-8000-000000000067', 'authenticated', 'authenticated', 'messenger-member-67@example.invalid', '', now(), now(), now()),
  ('c6700000-0000-4000-8000-000000000067', 'authenticated', 'authenticated', 'messenger-outsider-67@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

do $test$
begin
  if has_function_privilege('anon', 'private.is_conversation_creator(uuid)', 'EXECUTE') then
    raise exception 'anon must not execute private.is_conversation_creator';
  end if;
  if not has_function_privilege('authenticated', 'private.is_conversation_creator(uuid)', 'EXECUTE') then
    raise exception 'authenticated must execute private.is_conversation_creator';
  end if;
end;
$test$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a6700000-0000-4000-8000-000000000067', true);

-- The creator must be able to add their own first membership even though
-- conversation SELECT is intentionally restricted to existing members.
insert into public.conversations (id, kind, created_by)
values ('d6700000-0000-4000-8000-000000000067', 'direct', 'a6700000-0000-4000-8000-000000000067');

insert into public.conversation_members (conversation_id, user_id, role)
values ('d6700000-0000-4000-8000-000000000067', 'a6700000-0000-4000-8000-000000000067', 'owner');

-- Only the creator can invite another member.
insert into public.conversation_members (conversation_id, user_id, role)
values ('d6700000-0000-4000-8000-000000000067', 'b6700000-0000-4000-8000-000000000067', 'member');

insert into public.messages (conversation_id, sender_id, body)
values ('d6700000-0000-4000-8000-000000000067', 'a6700000-0000-4000-8000-000000000067', 'Messenger RLS regression test');

-- A non-creator who is already a member must not be able to add a third user.
select set_config('request.jwt.claim.sub', 'b6700000-0000-4000-8000-000000000067', true);
do $test$
declare denied boolean := false;
begin
  begin
    insert into public.conversation_members (conversation_id, user_id, role)
    values ('d6700000-0000-4000-8000-000000000067', 'c6700000-0000-4000-8000-000000000067', 'member');
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    raise exception 'A non-creator member was allowed to invite an outsider';
  end if;

  if not exists (
    select 1 from public.conversations
    where id = 'd6700000-0000-4000-8000-000000000067'
  ) then
    raise exception 'Invited member could not read their conversation';
  end if;
  if not exists (
    select 1 from public.messages
    where conversation_id = 'd6700000-0000-4000-8000-000000000067'
  ) then
    raise exception 'Invited member could not read conversation messages';
  end if;
end;
$test$;

-- An unrelated account must see neither the conversation nor its messages.
select set_config('request.jwt.claim.sub', 'c6700000-0000-4000-8000-000000000067', true);
do $test$
begin
  if exists (
    select 1 from public.conversations
    where id = 'd6700000-0000-4000-8000-000000000067'
  ) then
    raise exception 'An unrelated account can read another conversation';
  end if;
  if exists (
    select 1 from public.messages
    where conversation_id = 'd6700000-0000-4000-8000-000000000067'
  ) then
    raise exception 'An unrelated account can read another conversation messages';
  end if;
end;
$test$;

rollback;
