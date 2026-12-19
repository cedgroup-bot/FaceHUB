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

  -- Storage's protect_delete trigger prevents direct SQL DELETE. Verify the
  -- facehub-media delete policy is explicitly restricted to the object's owner
  -- UID folder, rather than incorrectly rejecting every authenticated delete
  -- policy (including the valid owner-only policy).
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'facehub_media_delete_own'
      and cmd = 'DELETE'
      and roles @> array['authenticated']::name[]
      and qual ilike '%facehub-media%'
      and qual ilike '%foldername%'
      and qual ilike '%auth.uid%'
  ) then
    raise exception 'Messenger media delete policy is missing or is not owner-folder scoped';
  end if;
  if exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and cmd in ('DELETE', 'ALL')
      and (roles @> array['authenticated']::name[] or roles @> array['public']::name[])
      and qual ilike '%facehub-media%'
      and policyname <> 'facehub_media_delete_own'
  ) then
    raise exception 'An additional authenticated/public DELETE policy may bypass Messenger media owner-folder restrictions';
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

  -- The same owner-folder policy applies to unrelated accounts; direct SQL
  -- cannot exercise Storage's API-level DELETE authorization trigger.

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
