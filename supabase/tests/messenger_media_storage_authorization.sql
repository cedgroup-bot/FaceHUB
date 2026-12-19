-- Verify Messenger media storage isolation for sender, recipient, and outsider.
begin;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('a6800000-0000-4000-8000-000000000068', 'authenticated', 'authenticated', 'messenger-media-sender@example.invalid', '', now(), now(), now()),
  ('b6800000-0000-4000-8000-000000000068', 'authenticated', 'authenticated', 'messenger-media-recipient@example.invalid', '', now(), now(), now()),
  ('c6800000-0000-4000-8000-000000000068', 'authenticated', 'authenticated', 'messenger-media-outsider@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.conversations (id, kind, created_by)
values ('d6800000-0000-4000-8000-000000000068', 'direct', 'a6800000-0000-4000-8000-000000000068');

insert into public.conversation_members (conversation_id, user_id, role)
values
  ('d6800000-0000-4000-8000-000000000068', 'a6800000-0000-4000-8000-000000000068', 'owner'),
  ('d6800000-0000-4000-8000-000000000068', 'b6800000-0000-4000-8000-000000000068', 'member');

insert into public.messages (id, conversation_id, sender_id, body, media_path, media_type)
values (
  'e6800000-0000-4000-8000-000000000068',
  'd6800000-0000-4000-8000-000000000068',
  'a6800000-0000-4000-8000-000000000068',
  '',
  'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg',
  'image'
);

insert into storage.objects (bucket_id, name)
values
  ('facehub-media', 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg'),
  ('facehub-media', 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/orphan.jpg');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a6800000-0000-4000-8000-000000000068', true);

do $test$
begin
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'facehub-media'
      and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg'
  ) then
    raise exception 'Sender cannot read their uploaded Messenger attachment';
  end if;
end;
$test$;

-- Sender can upload only beneath their own UID folder.
insert into storage.objects (bucket_id, name)
values ('facehub-media', 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/sender-upload.jpg');

select set_config('request.jwt.claim.sub', 'b6800000-0000-4000-8000-000000000068', true);
do $test$
begin
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'facehub-media'
      and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg'
  ) then
    raise exception 'Conversation recipient cannot read attached Messenger media';
  end if;
  if exists (
    select 1 from storage.objects
    where bucket_id = 'facehub-media'
      and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/orphan.jpg'
  ) then
    raise exception 'Conversation recipient can read an unattached sender-owned media object';
  end if;

  -- Conversation membership grants read access, not permission to delete the sender's object.
  delete from storage.objects
  where bucket_id = 'facehub-media'
    and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg';
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'facehub-media'
      and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg'
  ) then
    raise exception 'Conversation recipient unexpectedly deleted sender-owned media';
  end if;

  begin
    insert into storage.objects (bucket_id, name)
    values ('facehub-media', 'a6800000-0000-4000-8000-000000000068/messages/forged-recipient-upload.jpg');
    raise exception 'Recipient unexpectedly uploaded into sender UID folder';
  exception when insufficient_privilege then
    null;
  end;
end;
$test$;

select set_config('request.jwt.claim.sub', 'c6800000-0000-4000-8000-000000000068', true);
do $test$
begin
  if exists (
    select 1 from storage.objects
    where bucket_id = 'facehub-media'
      and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg'
  ) then
    raise exception 'Unrelated account can read another conversation attachment';
  end if;
  if exists (
    select 1 from storage.objects
    where bucket_id = 'facehub-media'
      and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/orphan.jpg'
  ) then
    raise exception 'Unrelated account can read another user-owned media object';
  end if;

  delete from storage.objects
  where bucket_id = 'facehub-media'
    and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg';
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'facehub-media'
      and name = 'a6800000-0000-4000-8000-000000000068/messages/d6800000-0000-4000-8000-000000000068/photo.jpg'
  ) then
    raise exception 'Unrelated account unexpectedly deleted another user media';
  end if;

  begin
    insert into storage.objects (bucket_id, name)
    values ('facehub-media', 'a6800000-0000-4000-8000-000000000068/messages/forged-outsider-upload.jpg');
    raise exception 'Unrelated account unexpectedly uploaded into sender UID folder';
  exception when insufficient_privilege then
    null;
  end;
end;
$test$;

reset role;
rollback;
