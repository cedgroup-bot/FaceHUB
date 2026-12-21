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
insert into public.conversation_members (conversation_id, user_id, role, last_read_at)
values (
  'd6700000-0000-4000-8000-000000000067',
  'b6700000-0000-4000-8000-000000000067',
  'member',
  now() - interval '1 minute'
);

insert into public.messages (conversation_id, sender_id, body, media_path, media_type)
values ('d6700000-0000-4000-8000-000000000067', 'a6700000-0000-4000-8000-000000000067', 'Messenger RLS regression test', 'test/video.mp4', 'video');

-- A sender who is still a member can edit their own message.
update public.messages
set body = 'Messenger RLS regression test (edited by sender)'
where conversation_id = 'd6700000-0000-4000-8000-000000000067'
  and sender_id = 'a6700000-0000-4000-8000-000000000067';
do $test$
begin
  if not exists (
    select 1 from public.messages
    where conversation_id = 'd6700000-0000-4000-8000-000000000067'
      and sender_id = 'a6700000-0000-4000-8000-000000000067'
      and body = 'Messenger RLS regression test (edited by sender)'
  ) then
    raise exception 'A current member could not edit their own message';
  end if;
end;
$test$;

insert into public.messages (conversation_id, sender_id, body)
values ('d6700000-0000-4000-8000-000000000067', 'a6700000-0000-4000-8000-000000000067', 'Sender-delete positive control');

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
-- Inbox summaries and read cursors are scoped to the authenticated member.
do $test$
declare summary_count integer; unread bigint;
begin
  select count(*), coalesce(max(s.unread_count), 0)
  into summary_count, unread
  from public.get_messenger_inbox_summary() s
  where s.conversation_id = 'd6700000-0000-4000-8000-000000000067';
  if summary_count <> 1 or unread <> 2 then
    raise exception 'Member inbox summary did not return its conversation and unread message count (rows %, unread %)', summary_count, unread;
  end if;

  perform public.mark_messenger_conversation_read('d6700000-0000-4000-8000-000000000067');

  select coalesce(max(s.unread_count), 0)
  into unread
  from public.get_messenger_inbox_summary() s
  where s.conversation_id = 'd6700000-0000-4000-8000-000000000067';
  if unread <> 0 then
    raise exception 'Marking a conversation read did not clear this member unread count';
  end if;
end;
$test$;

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

  update public.messages
  set body = 'unauthorized member edit'
  where conversation_id = 'd6700000-0000-4000-8000-000000000067'
    and sender_id = 'a6700000-0000-4000-8000-000000000067';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'A member edited a message sent by another account';
  end if;

  delete from public.messages
  where conversation_id = 'd6700000-0000-4000-8000-000000000067'
    and sender_id = 'a6700000-0000-4000-8000-000000000067';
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
-- An unrelated account receives no inbox summary and cannot advance another member's read cursor.
do $test$
declare summary_count integer; denied boolean := false;
begin
  select count(*) into summary_count
  from public.get_messenger_inbox_summary()
  where conversation_id = 'd6700000-0000-4000-8000-000000000067';
  if summary_count <> 0 then
    raise exception 'Unrelated account received another member inbox summary';
  end if;

  begin
    perform public.mark_messenger_conversation_read('d6700000-0000-4000-8000-000000000067');
  exception when others then
    denied := true;
  end;
  if not denied then
    raise exception 'Unrelated account advanced another member read receipt';
  end if;
end;
$test$;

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

  update public.messages
  set body = 'unauthorized outsider edit'
  where conversation_id = 'd6700000-0000-4000-8000-000000000067';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'An unrelated account edited another conversation message';
  end if;

  delete from public.messages
  where conversation_id = 'd6700000-0000-4000-8000-000000000067';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'An unrelated account deleted another conversation message';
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

-- Direct messages may be started with any registered account that has not blocked the sender.
do $test$
declare new_conversation_id uuid; member_count integer;
begin
  new_conversation_id := public.create_messenger_conversation(
    array['c6700000-0000-4000-8000-000000000067'::uuid],
    'Non-friend direct Messenger test'
  );

  select count(*) into member_count
  from public.conversation_members
  where conversation_id = new_conversation_id;

  if member_count <> 2 then
    raise exception 'Direct messaging a non-friend did not create both memberships';
  end if;

  if not exists (
    select 1 from public.conversations
    where id = new_conversation_id
      and created_by = 'a6700000-0000-4000-8000-000000000067'
  ) then
    raise exception 'Non-friend direct conversation was not created by the authenticated sender';
  end if;

  -- The recipient can read the new thread and its messages under their own JWT.
  perform set_config('request.jwt.claim.sub', 'c6700000-0000-4000-8000-000000000067', true);
  if not exists (
    select 1 from public.conversations where id = new_conversation_id
  ) then
    raise exception 'Non-friend recipient cannot read the direct conversation';
  end if;
  insert into public.messages (conversation_id, sender_id, body)
  values (new_conversation_id, 'c6700000-0000-4000-8000-000000000067', 'Reply from non-friend recipient');
  perform set_config('request.jwt.claim.sub', 'a6700000-0000-4000-8000-000000000067', true);
  if not exists (
    select 1 from public.messages
    where conversation_id = new_conversation_id
      and sender_id = 'c6700000-0000-4000-8000-000000000067'
  ) then
    raise exception 'Original sender cannot receive the non-friend recipient reply';
  end if;

  -- A third account that is not a conversation member must not see this thread.
  perform set_config('request.jwt.claim.sub', 'b6700000-0000-4000-8000-000000000067', true);
  if exists (
    select 1 from public.conversations where id = new_conversation_id
  ) then
    raise exception 'Unrelated third account can read the non-friend direct conversation';
  end if;
  if exists (
    select 1 from public.messages where conversation_id = new_conversation_id
  ) then
    raise exception 'Unrelated third account can read messages in the non-friend direct conversation';
  end if;
  perform set_config('request.jwt.claim.sub', 'a6700000-0000-4000-8000-000000000067', true);
end;
$test$;

-- Group conversations retain the accepted-friend requirement.
do $test$
declare denied boolean := false;
begin
  begin
    perform public.create_messenger_conversation(
      array[
        'b6700000-0000-4000-8000-000000000067'::uuid,
        'c6700000-0000-4000-8000-000000000067'::uuid
      ],
      'Group with non-friend test'
    );
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    raise exception 'Group conversation allowed a non-friend participant';
  end if;
end;
$test$;

-- A blocked account must still be denied, even for a direct conversation.
insert into public.blocked_users (blocker_id, blocked_id)
values ('a6700000-0000-4000-8000-000000000067', 'c6700000-0000-4000-8000-000000000067')
on conflict do nothing;

do $test$
declare denied boolean := false;
begin
  begin
    perform public.create_messenger_conversation(
      array['c6700000-0000-4000-8000-000000000067'::uuid],
      'Blocked Messenger test'
    );
  exception when insufficient_privilege then
    denied := true;
  end;
  if not denied then
    raise exception 'Conversation RPC allowed messaging a blocked account';
  end if;
end;
$test$;

-- The original sender retains delete permission for their own message while still a member.
select set_config('request.jwt.claim.sub', 'a6700000-0000-4000-8000-000000000067', true);
do $test$
declare affected integer;
begin
  delete from public.messages
  where conversation_id = 'd6700000-0000-4000-8000-000000000067'
    and body = 'Sender-delete positive control';
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'A current member could not delete their own message';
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
