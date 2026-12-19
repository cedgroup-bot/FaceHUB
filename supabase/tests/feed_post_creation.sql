-- Exercise the exact Feed post INSERT ... SELECT contract used by the Android/web composer.
begin;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a9000000-0000-4000-8000-000000000091', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'feed-publisher@example.invalid', '', now(), now(), now()),
  ('b9000000-0000-4000-8000-000000000092', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'feed-outsider@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a9000000-0000-4000-8000-000000000091', true);

-- createPost() inserts the row and immediately requests it back with .select().single().
do $test$
declare created_id uuid;
begin
  insert into public.posts (author_id, body, visibility)
  values (auth.uid(), 'Feed composer RLS regression test', 'public')
  returning id into created_id;

  if created_id is null then
    raise exception 'Authenticated Feed post insert did not return an id';
  end if;

  if not exists (
    select 1 from public.posts
    where id = created_id
      and author_id = auth.uid()
      and body = 'Feed composer RLS regression test'
  ) then
    raise exception 'Newly created Feed post is not readable by its author';
  end if;
end;
$test$;

-- A client cannot create a post under another account's identity.
do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.posts (author_id, body, visibility)
    values ('b9000000-0000-4000-8000-000000000092', 'Spoof attempt', 'public');
  exception when insufficient_privilege then
    blocked := true;
  end;

  if not blocked then
    raise exception 'Feed post author spoofing was not blocked by RLS';
  end if;
end;
$test$;

-- A public post is visible to another signed-in account, but only its author can delete it.
insert into public.posts (id, author_id, body, visibility)
values ('c9000000-0000-4000-8000-000000000093',
        'a9000000-0000-4000-8000-000000000091',
        'Owner-only delete regression test', 'public');

select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000092', true);
do $test$
begin
  delete from public.posts where id = 'c9000000-0000-4000-8000-000000000093';
  if not exists (
    select 1 from public.posts where id = 'c9000000-0000-4000-8000-000000000093'
      and author_id = 'a9000000-0000-4000-8000-000000000091'
  ) then
    raise exception 'A different account deleted another user\'s Feed post';
  end if;
end;
$test$;

select set_config('request.jwt.claim.sub', 'a9000000-0000-4000-8000-000000000091', true);
delete from public.posts where id = 'c9000000-0000-4000-8000-000000000093';
do $test$
begin
  if exists (select 1 from public.posts where id = 'c9000000-0000-4000-8000-000000000093') then
    raise exception 'The author could not delete their own Feed post';
  end if;
end;
$test$;

-- The same authenticated owner can add metadata for their own post.
do $test$
declare v_post_id uuid;
begin
  insert into public.posts (author_id, body, visibility)
  values (auth.uid(), 'Feed media metadata test', 'public')
  returning id into v_post_id;

  insert into public.post_media (post_id, owner_id, storage_path, media_type, mime_type, byte_size)
  values (v_post_id, auth.uid(),
          auth.uid()::text || '/posts/' || v_post_id::text || '/test.jpg',
          'image', 'image/jpeg', 128);

  if not exists (
    select 1 from public.post_media
    where post_media.post_id = v_post_id and post_media.owner_id = auth.uid()
  ) then
    raise exception 'Feed media metadata insert failed';
  end if;
end;
$test$;

reset role;
rollback;
