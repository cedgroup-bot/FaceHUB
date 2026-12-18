-- Run against a disposable Supabase test database after all migrations.
-- The transaction is rolled back; no persistent identities or Pages are created.
begin;
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a1000000-0000-4000-8000-000000000001','authenticated','authenticated','page-admin-owner@example.invalid','',now(),now(),now()),
 ('b2000000-0000-4000-8000-000000000002','authenticated','authenticated','page-admin-one@example.invalid','',now(),now(),now()),
 ('c3000000-0000-4000-8000-000000000003','authenticated','authenticated','page-admin-two@example.invalid','',now(),now(),now()),
 ('e5000000-0000-4000-8000-000000000005','authenticated','authenticated','page-ordinary-user@example.invalid','',now(),now(),now())
on conflict (id) do nothing;
insert into public.pages(id,created_by,name)
values ('d4000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000001','Admin delegation test'),
       ('d7000000-0000-4000-8000-000000000007','a1000000-0000-4000-8000-000000000001','Second Page identity test');
insert into public.page_members(page_id,user_id,role)
values ('d4000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000001','owner'),
       ('d4000000-0000-4000-8000-000000000004','b2000000-0000-4000-8000-000000000002','admin'),
       ('d7000000-0000-4000-8000-000000000007','a1000000-0000-4000-8000-000000000001','owner'),
       ('d7000000-0000-4000-8000-000000000007','b2000000-0000-4000-8000-000000000002','admin');

set local role authenticated;
select set_config('request.jwt.claim.sub','b2000000-0000-4000-8000-000000000002',true);
select public.facehub_manage_page_admin(
 'd4000000-0000-4000-8000-000000000004',
 'c3000000-0000-4000-8000-000000000003','add');

do $test$
begin
 if not exists (
  select 1 from public.page_members
  where page_id='d4000000-0000-4000-8000-000000000004'
    and user_id='c3000000-0000-4000-8000-000000000003' and role='admin'
 ) then raise exception 'Admin could not add another administrator'; end if;
 begin
  perform public.facehub_manage_page_admin(
   'd4000000-0000-4000-8000-000000000004',
   'c3000000-0000-4000-8000-000000000003','remove');
  raise exception 'Non-owner admin unexpectedly revoked an administrator';
 exception when insufficient_privilege then null;
 end;
 begin
  perform public.facehub_manage_page_admin(
   'd4000000-0000-4000-8000-000000000004',
   'a1000000-0000-4000-8000-000000000001','remove');
  raise exception 'Administrator unexpectedly removed the owner';
 exception when insufficient_privilege then null;
 end;
end;
$test$;

select set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000001',true);
select public.facehub_manage_page_admin(
 'd4000000-0000-4000-8000-000000000004',
 'c3000000-0000-4000-8000-000000000003','remove');
do $test$
begin
 if exists (
  select 1 from public.page_members
  where page_id='d4000000-0000-4000-8000-000000000004'
    and user_id='c3000000-0000-4000-8000-000000000003'
 ) then raise exception 'Owner could not revoke delegated admin'; end if;
end;
$test$;


-- Admins can publish as the Page for free; ordinary users cannot.
select set_config('request.jwt.claim.sub','b2000000-0000-4000-8000-000000000002',true);
insert into public.page_posts(id,page_id,author_id,body)
values (
 'f6000000-0000-4000-8000-000000000006',
 'd4000000-0000-4000-8000-000000000004',
 'b2000000-0000-4000-8000-000000000002',
 'Published by delegated Page admin'
);

select set_config('request.jwt.claim.sub','e5000000-0000-4000-8000-000000000005',true);
do $test$
begin
 begin
  insert into public.page_posts(page_id,author_id,body)
  values (
   'd4000000-0000-4000-8000-000000000004',
   'e5000000-0000-4000-8000-000000000005',
   'Unauthorized ordinary-user Page post'
  );
  raise exception 'Ordinary user unexpectedly published as the Page';
 exception when insufficient_privilege then null;
 end;
end;
$test$;

-- The owner cannot accidentally remove the only owner membership directly.
select set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000001',true);
do $test$
declare
 affected integer;
begin
 delete from public.page_members
 where page_id='d4000000-0000-4000-8000-000000000004'
   and user_id='a1000000-0000-4000-8000-000000000001';
 get diagnostics affected = row_count;
 if affected <> 0 then
  raise exception 'Page owner must not be able to remove their own owner membership';
 end if;
end;
$test$;



-- Page owners and delegated admins may edit Page posts; ordinary users cannot.
select set_config('request.jwt.claim.sub','b2000000-0000-4000-8000-000000000002',true);
do $test$
declare
 affected integer;
begin
 update public.page_posts
 set body='Edited by delegated Page admin'
 where id='f6000000-0000-4000-8000-000000000006';
 get diagnostics affected = row_count;
 if affected <> 1 then
  raise exception 'Delegated Page admin could not edit Page post (rows: %)', affected;
 end if;
end;
$test$;

-- Even an admin of both Pages cannot move a published post to another Page.
do $test$
declare
 actual_page_id uuid;
begin
 begin
  update public.page_posts
  set page_id='d7000000-0000-4000-8000-000000000007'
  where id='f6000000-0000-4000-8000-000000000006';
  raise exception 'Page admin unexpectedly moved a post to another Page';
 exception when insufficient_privilege then null;
 end;
 select page_id into actual_page_id from public.page_posts
 where id='f6000000-0000-4000-8000-000000000006';
 if actual_page_id <> 'd4000000-0000-4000-8000-000000000004'::uuid then
  raise exception 'Page post identity changed after attempted move';
 end if;
end;
$test$;

-- Admins may edit content but cannot spoof the author or move a post.
do $test$
begin
 begin
  update public.page_posts
  set author_id='e5000000-0000-4000-8000-000000000005'
  where id='f6000000-0000-4000-8000-000000000006';
  raise exception 'Page admin unexpectedly changed the original post author';
 exception when insufficient_privilege then null;
 end;
end;
$test$;

select set_config('request.jwt.claim.sub','e5000000-0000-4000-8000-000000000005',true);
do $test$
declare
 affected integer;
 actual_body text;
begin
 update public.page_posts
 set body='Unauthorized ordinary-user edit'
 where id='f6000000-0000-4000-8000-000000000006';
 get diagnostics affected = row_count;
 select body into actual_body from public.page_posts
 where id='f6000000-0000-4000-8000-000000000006';
 if affected <> 0 or actual_body <> 'Edited by delegated Page admin' then
  raise exception 'Ordinary user unexpectedly edited Page post (rows: %, body: %)', affected, actual_body;
 end if;
end;
$test$;

select set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000001',true);
do $test$
declare
 affected integer;
begin
 update public.page_posts
 set body='Edited by Page owner'
 where id='f6000000-0000-4000-8000-000000000006';
 get diagnostics affected = row_count;
 if affected <> 1 then
  raise exception 'Page owner could not edit Page post (rows: %)', affected;
 end if;
end;
$test$;


-- Delegated admins can change Page settings, but cannot transfer ownership.
select set_config('request.jwt.claim.sub','b2000000-0000-4000-8000-000000000002',true);
do $test$
declare
 affected integer;
 actual_name text;
begin
 update public.pages
 set name='Updated by delegated admin',
     description='Admin-managed description',
     theme_color='#123456'
 where id='d4000000-0000-4000-8000-000000000004';
 get diagnostics affected = row_count;
 if affected <> 1 then
  raise exception 'Delegated Page admin could not update Page settings (rows: %)', affected;
 end if;
 select name into actual_name from public.pages
 where id='d4000000-0000-4000-8000-000000000004';
 if actual_name <> 'Updated by delegated admin' then
  raise exception 'Page settings did not persist after reload-style read';
 end if;

 begin
  update public.pages
  set created_by='b2000000-0000-4000-8000-000000000002'
  where id='d4000000-0000-4000-8000-000000000004';
  raise exception 'Delegated admin unexpectedly transferred Page ownership';
 exception when raise_exception then
  if (select created_by from public.pages
      where id='d4000000-0000-4000-8000-000000000004')
     <> 'a1000000-0000-4000-8000-000000000001'::uuid then
    raise exception 'Page creator changed despite ownership protection';
  end if;
 end;
end;
$test$;

select set_config('request.jwt.claim.sub','e5000000-0000-4000-8000-000000000005',true);
do $test$
declare
 affected integer;
 actual_name text;
begin
 update public.pages set name='Unauthorized Page rename'
 where id='d4000000-0000-4000-8000-000000000004';
 get diagnostics affected = row_count;
 select name into actual_name from public.pages
 where id='d4000000-0000-4000-8000-000000000004';
 if affected <> 0 or actual_name <> 'Updated by delegated admin' then
  raise exception 'Ordinary user unexpectedly changed Page settings';
 end if;
end;
$test$;


-- Pinning and deleting Page posts are also restricted to Page admins.
select set_config('request.jwt.claim.sub','b2000000-0000-4000-8000-000000000002',true);
do $test$
declare affected integer;
begin
 update public.page_posts set pinned=true
 where id='f6000000-0000-4000-8000-000000000006';
 get diagnostics affected = row_count;
 if affected <> 1 then
  raise exception 'Delegated Page admin could not pin a Page post';
 end if;
end;
$test$;

select set_config('request.jwt.claim.sub','e5000000-0000-4000-8000-000000000005',true);
do $test$
declare affected integer;
actual_pinned boolean;
begin
 update public.page_posts set pinned=false
 where id='f6000000-0000-4000-8000-000000000006';
 get diagnostics affected = row_count;
 select pinned into actual_pinned from public.page_posts
 where id='f6000000-0000-4000-8000-000000000006';
 if affected <> 0 or actual_pinned is distinct from true then
  raise exception 'Ordinary user unexpectedly changed Page post pin state';
 end if;
 delete from public.page_posts
 where id='f6000000-0000-4000-8000-000000000006';
 get diagnostics affected = row_count;
 if affected <> 0 or not exists (
  select 1 from public.page_posts
  where id='f6000000-0000-4000-8000-000000000006'
 ) then
  raise exception 'Ordinary user unexpectedly deleted a Page post';
 end if;
end;
$test$;

select set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000001',true);
do $test$
declare affected integer;
begin
 delete from public.page_posts
 where id='f6000000-0000-4000-8000-000000000006';
 get diagnostics affected = row_count;
 if affected <> 1 then
  raise exception 'Page owner could not delete a Page post';
 end if;
end;
$test$;

reset role;
rollback;
