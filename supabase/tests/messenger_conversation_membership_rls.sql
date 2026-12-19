-- Regression coverage for Messenger bootstrap, membership, messaging, and account isolation.
begin;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('a6700000-0000-4000-8000-000000000067', 'authenticated', 'authenticated', 'messenger-owner-67@example.invalid', '', now(), now(), now()),
  ('b6700000-0000-4000-8000-000000000067', 'authenticated', 'authenticated', 'messenger-member-67@example.invalid', '', now(), now(), now()),
  ('c6700000-0000-4000-8000-000000000067', 'authenticated', 'authenticated', 'messenger-outsider-67@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

-- Seed one accepted friendship for the atomic conversation RPC test.
insert into public.friend_requests (requester_id, recipient_id, status)
values
  ('a6700000-0000-4000-8000-000000000067', 'b6700000-0000-4000-8000-000000000067', 'accepted')
on conflict do nothing;

do $test$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    raise exception 'public.messages must be enabled for Supabase Realtime';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'conversation_members'
  ) then
    raise exception 'public.conversation_members must be enabled for live Messenger inbox delivery';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'messages' and column_name = 'media_type'
  ) then
    raise exception 'Messenger messages must persist media_type';
  end if;
  if has_function_privilege('anon', 'private.is_conversation_creator(uuid)', 'EXECUTE') then
    raise exception 'anon must not execute private.is_conversation_creator';
  end if;
  if not has_function_privilege('authenticated', 'private.is_conversation_creator(uuid)', 'EXECUTE') then
    raise exception 'authenticated must execute private.is_conversation_creator';
  end if;
  if has_function_privilege('anon', 'public.create_messenger_conversation(uuid[],text)', 'EXECUTE') then
    raise exception 'anon must not create Messenger conversations';
  end if;
  if not has_function_privilege('authenticated', 'public.create_messenger_conversation(uuid[],text)', 'EXECUTE') then
    raise exception 'authenticated must create Messenger conversations';
  end if;
end;
$test$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a6700000-0000-4000-8000-000000000067', true);

-- The creator must be able to add their first membership even though
-- conversation SELECT is intentionally restricted to existing members.
insert into public.conversations (id, kind, created_by)
values ('d6700000-0000-4000-8000-000000000067', 'direct', 'a6700000-0000-4000-8000-000000000067');

insert into public.conversation_members (conversation_id, user_id, role)
values ('d6700000-0000-4000-8000-000000000067', 'a6700000-0000-4000-8000-000000000067', 'owner');

-- Only the creator can invite another member.
insert into public.conversation_members (conversation_id, user_id, role)
values ('d6700000-0000-4000-8000-000000000067', 'b6700000-0000-4000-8000-000000000067', 'member');

insert into public.messages (conversation_id, sender_id, body, media_path, media_type)
values ('d6700000-0000-4000-8000-000000000067', 'a6700000-0000-4000-8000-000000000067', 'Messenger RLS regression test', 'test/video.mp4', 'video');

do $test$
begin
  if not exists (
    select 1 from public.messages
    where conversation_id = 'd6700000-0000-4000-8000-000000000067' and media_type = 'video'
  ) then
    raise exception 'Messenger did not persist the video attachment type';
  end if;
end;
$test$;

-- A non-creator member cannot invite a third account or delete the conversation.
select set_config('request.jwt.claim.sub', 'b6700000-0000-4000-8000-000000000067', true);
do $test$
declare denied boolean := false; affected integer;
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

  delete from public.messages
  where conversation_id = 'd6700000-0000-4000-8000-000000000067';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'A member deleted a message sent by another account';
  end if;

  -- Client sessions intentionally have no DELETE table privilege. Assert the
  -- privilege boundary directly instead of issuing a statement that PostgreSQL
  -- rejects before conversation RLS policies are evaluated.
  if has_table_privilege(current_user, 'public.conversations', 'DELETE') then
    raise exception 'Authenticated clients must not have conversation DELETE privilege';
  end if;
end;
$test$;

-- An unrelated account must not read, message, or delete another account's conversation.
select set_config('request.jwt.claim.sub', 'c6700000-0000-4000-8000-000000000067', true);
do $test$
declare denied boolean := false; affected integer;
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

  begin
    insert into public.messages (conversation_id, sender_id, body)
    values ('d6700000-0000-4000-8000-000000000067', 'c6700000-0000-4000-8000-000000000067', 'unauthorized');
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    raise exception 'An unrelated account was allowed to send a message';
  end if;

  if has_table_privilege(current_user, 'public.conversations', 'DELETE') then
    raise exception 'An unrelated authenticated account has conversation DELETE privilege';
  end if;
end;
$test$;

-- The owner cannot use the rollback-only policy to delete an active conversation.
select set_config('request.jwt.claim.sub', 'a6700000-0000-4000-8000-000000000067', true);
do $test$
declare denied boolean := false; affected integer;
begin
  begin
    delete from public.conversations where id = 'd6700000-0000-4000-8000-000000000067';
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    get diagnostics affected = row_count;
    if affected <> 0 then
      raise exception 'Creator deleted a conversation that already has messages';
    end if;
  end if;
end;
$test$;

-- The RPC must reject an unrelated account, even if its UUID exists.
do $test$
declare denied boolean := false;
begin
  begin
    perform public.create_messenger_conversation(
      array['c6700000-0000-4000-8000-000000000067'::uuid],
      'Must be denied'
    );
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    raise exception 'Conversation RPC allowed messaging a non-friend';
  end if;
end;
$test$;

-- Atomic RPC creates the conversation and all memberships in one transaction.
do $test$
declare new_conversation_id uuid; member_count integer;
begin
  new_conversation_id := public.create_messenger_conversation(
    array['b6700000-0000-4000-8000-000000000067'::uuid],
    'Atomic Messenger test'
  );

  select count(*) into member_count
  from public.conversation_members
  where conversation_id = new_conversation_id;

  if member_count <> 2 then
    raise exception 'Atomic conversation creation did not create both memberships';
  end if;

  if not exists (
    select 1 from public.conversations
    where id = new_conversation_id
      and created_by = 'a6700000-0000-4000-8000-000000000067'
  ) then
    raise exception 'Atomic conversation creation did not persist the creator-owned conversation';
  end if;
end;
$test$;

rollback;
