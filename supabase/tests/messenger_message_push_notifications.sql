begin;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a1000000-0000-4000-8000-000000000081', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'push-message-a@example.invalid', '', now(), now(), now()),
  ('b2000000-0000-4000-8000-000000000082', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'push-message-b@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.conversations (id, kind, created_by, created_at)
values ('c3000000-0000-4000-8000-000000000083', 'direct', 'a1000000-0000-4000-8000-000000000081', now())
on conflict (id) do nothing;

insert into public.conversation_members (conversation_id, user_id)
values
  ('c3000000-0000-4000-8000-000000000083', 'a1000000-0000-4000-8000-000000000081'),
  ('c3000000-0000-4000-8000-000000000083', 'b2000000-0000-4000-8000-000000000082')
on conflict do nothing;

insert into public.messages (conversation_id, sender_id, body)
values ('c3000000-0000-4000-8000-000000000083',
        'a1000000-0000-4000-8000-000000000081',
        'Push notification regression test');

-- Media-only messages must produce a useful recipient notification as well.
insert into public.messages (conversation_id, sender_id, body, media_type)
values ('c3000000-0000-4000-8000-000000000083',
        'a1000000-0000-4000-8000-000000000081',
        '',
        'video');

do $$
declare
  v_count integer;
begin
  select count(*) into v_count
  from public.notifications
  where recipient_id = 'b2000000-0000-4000-8000-000000000082'
    and actor_id = 'a1000000-0000-4000-8000-000000000081'
    and kind = 'message'
    and entity_type = 'conversation'
    and entity_id = 'c3000000-0000-4000-8000-000000000083'
    and body = 'Push notification regression test';
  if v_count <> 1 then
    raise exception 'Expected exactly one recipient Messenger notification, got %', v_count;
  end if;

  select count(*) into v_count
  from public.notifications
  where recipient_id = 'a1000000-0000-4000-8000-000000000081'
    and actor_id = 'a1000000-0000-4000-8000-000000000081'
    and kind = 'message';
  if v_count <> 0 then
    raise exception 'Sender unexpectedly received their own message notification';
  end if;
end;
$$;

do $$
declare
  v_count integer;
begin
  select count(*) into v_count
  from public.notifications
  where recipient_id = 'b2000000-0000-4000-8000-000000000082'
    and actor_id = 'a1000000-0000-4000-8000-000000000081'
    and kind = 'message'
    and entity_type = 'conversation'
    and entity_id = 'c3000000-0000-4000-8000-000000000083'
    and body = 'Sent a video';
  if v_count <> 1 then
    raise exception 'Expected one media-aware video notification, got %', v_count;
  end if;
end;
$$;

rollback;
