begin;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a1000000-0000-4000-8000-000000000091', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'share-a@example.invalid', '', now(), now(), now()),
  ('b2000000-0000-4000-8000-000000000092', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'share-b@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.posts (id, author_id, body, visibility)
values
  ('c3000000-0000-4000-8000-000000000093',
   'a1000000-0000-4000-8000-000000000091',
   'A note to share in Messenger', 'public'),
  ('c3000000-0000-4000-8000-000000000095',
   'a1000000-0000-4000-8000-000000000091',
   'Private text that must never be copied into a shared preview', 'followers')
on conflict (id) do nothing;

insert into public.conversations (id, kind, created_by, created_at)
values ('d4000000-0000-4000-8000-000000000094', 'direct',
        'b2000000-0000-4000-8000-000000000092', now())
on conflict (id) do nothing;

insert into public.conversation_members (conversation_id, user_id)
values
  ('d4000000-0000-4000-8000-000000000094', 'a1000000-0000-4000-8000-000000000091'),
  ('d4000000-0000-4000-8000-000000000094', 'b2000000-0000-4000-8000-000000000092')
on conflict do nothing;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000092', true);

-- First reaction is inserted, then a different reaction updates the same row.
insert into public.post_reactions (post_id, user_id, reaction)
values ('c3000000-0000-4000-8000-000000000093', auth.uid(), 'like');

update public.post_reactions
set reaction = 'love'
where post_id = 'c3000000-0000-4000-8000-000000000093'
  and user_id = auth.uid();

do $$
declare v_reaction text; v_rows integer;
begin
  select reaction into v_reaction from public.post_reactions
  where post_id = 'c3000000-0000-4000-8000-000000000093' and user_id = auth.uid();
  select count(*) into v_rows from public.post_reactions
  where post_id = 'c3000000-0000-4000-8000-000000000093' and user_id = auth.uid();
  if v_reaction <> 'love' or v_rows <> 1 then
    raise exception 'Reaction replacement was not atomic: reaction %, rows %', v_reaction, v_rows;
  end if;

  begin
    update public.post_reactions set user_id = 'a1000000-0000-4000-8000-000000000091'
    where post_id = 'c3000000-0000-4000-8000-000000000093' and user_id = auth.uid();
    raise exception 'Account B changed reaction ownership';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Malformed previews must be rejected instead of passing a nullable CHECK.
do $$
begin
  begin
    insert into public.messages (conversation_id, sender_id, body, shared_item)
    values (
      'd4000000-0000-4000-8000-000000000094',
      auth.uid(),
      'Invalid shared item',
      jsonb_build_object(
        'id', 'c3000000-0000-4000-8000-000000000093',
        'author', 'Account B',
        'text', 'Missing type must fail'
      )
    );
    raise exception 'A shared item without a type was accepted';
  exception when check_violation then null;
  end;
end;
$$;


-- A client must not smuggle followers-only post text into a conversation
-- preview, because conversation membership is broader than post visibility.
do $$
begin
  begin
    insert into public.messages (conversation_id, sender_id, body, shared_item)
    values (
      'd4000000-0000-4000-8000-000000000094',
      auth.uid(),
      'Shared a private post',
      jsonb_build_object(
        'type', 'note',
        'id', 'c3000000-0000-4000-8000-000000000095',
        'author', 'Account A',
        'text', 'Private text that must never be copied into a shared preview'
      )
    );
    raise exception 'A private post body was accepted in a Messenger preview';
  exception when check_violation then null;
  end;
end;
$$;

insert into public.messages (conversation_id, sender_id, body, shared_item)
values (
  'd4000000-0000-4000-8000-000000000094',
  auth.uid(),
  'Shared a private post',
  jsonb_build_object(
    'type', 'note',
    'id', 'c3000000-0000-4000-8000-000000000095',
    'author', 'Account A',
    'text', 'A post was shared with you. Tap to open it in FaceHUB.'
  )
);

-- Shared preview content is stored on the message and is visible only to
-- members of the conversation through the existing messages RLS policies.
insert into public.messages (conversation_id, sender_id, body, shared_item)
values (
  'd4000000-0000-4000-8000-000000000094',
  auth.uid(),
  'Shared a note',
  jsonb_build_object(
    'type', 'note',
    'id', 'c3000000-0000-4000-8000-000000000093',
    'author', 'Account A',
    'text', 'A note to share in Messenger'
  )
);

select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000091', true);
do $$
declare v_count integer; v_text text;
begin
  select count(*), max(shared_item->>'text') into v_count, v_text
  from public.messages
  where conversation_id = 'd4000000-0000-4000-8000-000000000094'
    and sender_id = 'b2000000-0000-4000-8000-000000000092'
    and shared_item->>'type' = 'note'
    and shared_item->>'id' = 'c3000000-0000-4000-8000-000000000093';
  if v_count <> 1 or v_text <> 'A note to share in Messenger' then
    raise exception 'Recipient could not read shared Messenger note preview';
  end if;
end;
$$;

reset role;
rollback;
