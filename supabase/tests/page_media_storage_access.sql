-- Verify Page post media and Page branding Storage RLS across two accounts.
-- Run after all migrations on the disposable local Supabase database.
begin;

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a1000000-0000-4000-8000-000000000001','authenticated','authenticated','storage-page-owner@example.invalid','',now(),now(),now()),
 ('e5000000-0000-4000-8000-000000000005','authenticated','authenticated','storage-unrelated-user@example.invalid','',now(),now(),now())
on conflict (id) do nothing;

insert into public.pages(id,created_by,name,avatar_path,cover_path)
values (
 'd4000000-0000-4000-8000-000000000004',
 'a1000000-0000-4000-8000-000000000001',
 'Storage access test',
 'a1000000-0000-4000-8000-000000000001/page-branding/avatar.jpg',
 'a1000000-0000-4000-8000-000000000001/page-branding/cover.jpg'
);

insert into public.page_members(page_id,user_id,role)
values ('d4000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000001','owner');

insert into public.page_posts(id,page_id,author_id,body,media_path,media_type)
values (
 'f6000000-0000-4000-8000-000000000006',
 'd4000000-0000-4000-8000-000000000004',
 'a1000000-0000-4000-8000-000000000001',
 'Public Page media test',
 'a1000000-0000-4000-8000-000000000001/pages/d4000000-0000-4000-8000-000000000004/post.jpg',
 'image'
);

-- Seed object metadata as the database owner; no actual file bytes are uploaded.
insert into storage.objects(bucket_id,name)
values
 ('facehub-media','a1000000-0000-4000-8000-000000000001/page-branding/avatar.jpg'),
 ('facehub-media','a1000000-0000-4000-8000-000000000001/page-branding/cover.jpg'),
 ('facehub-media','a1000000-0000-4000-8000-000000000001/pages/d4000000-0000-4000-8000-000000000004/post.jpg'),
 ('facehub-media','a1000000-0000-4000-8000-000000000001/private/unlinked-private.jpg');

set local role authenticated;
select set_config('request.jwt.claim.sub','e5000000-0000-4000-8000-000000000005',true);

do $test$
declare
  visible_page_objects integer;
  visible_private_objects integer;
begin
  select count(*) into visible_page_objects
  from storage.objects
  where bucket_id='facehub-media'
    and name in (
      'a1000000-0000-4000-8000-000000000001/page-branding/avatar.jpg',
      'a1000000-0000-4000-8000-000000000001/page-branding/cover.jpg',
      'a1000000-0000-4000-8000-000000000001/pages/d4000000-0000-4000-8000-000000000004/post.jpg'
    );

  if visible_page_objects <> 3 then
    raise exception 'Unrelated authenticated user should read Page post media and branding; expected 3, got %', visible_page_objects;
  end if;

  select count(*) into visible_private_objects
  from storage.objects
  where bucket_id='facehub-media'
    and name='a1000000-0000-4000-8000-000000000001/private/unlinked-private.jpg';

  if visible_private_objects <> 0 then
    raise exception 'Unrelated authenticated user can read unlinked private media';
  end if;
end;
$test$;

-- Storage uploads must stay inside the authenticated user's own UID folder.
do $test$
begin
  begin
    insert into storage.objects(bucket_id,name)
    values ('facehub-media','a1000000-0000-4000-8000-000000000001/pages/forged-upload.jpg');
    raise exception 'User unexpectedly uploaded into another account UID folder';
  exception when insufficient_privilege then null;
  end;

  insert into storage.objects(bucket_id,name)
  values ('facehub-media','e5000000-0000-4000-8000-000000000005/pages/own-upload.jpg');
end;
$test$;

reset role;
rollback;
