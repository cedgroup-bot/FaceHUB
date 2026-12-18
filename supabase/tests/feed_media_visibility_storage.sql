-- Verify Feed and Story Storage visibility across three accounts.
begin;
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a1000000-0000-4000-8000-000000000001','authenticated','authenticated','media-owner@example.invalid','',now(),now(),now()),
 ('b2000000-0000-4000-8000-000000000002','authenticated','authenticated','media-follower@example.invalid','',now(),now(),now()),
 ('c3000000-0000-4000-8000-000000000003','authenticated','authenticated','media-stranger@example.invalid','',now(),now(),now())
on conflict (id) do nothing;
insert into public.follows(follower_id,following_id)
values ('b2000000-0000-4000-8000-000000000002','a1000000-0000-4000-8000-000000000001')
on conflict do nothing;
-- Story visibility 'friends' requires a mutual follow; preserve the one-way follow test for feed posts.
insert into public.follows(follower_id,following_id)
values ('a1000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000002')
on conflict do nothing;
insert into public.posts(id,author_id,body,visibility)
values
 ('d4000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000001','Public media','public'),
 ('d5000000-0000-4000-8000-000000000005','a1000000-0000-4000-8000-000000000001','Follower media','followers'),
 ('d6000000-0000-4000-8000-000000000006','a1000000-0000-4000-8000-000000000001','Private media','private');
insert into public.post_media(id,post_id,owner_id,storage_path,media_type)
values
 ('e4000000-0000-4000-8000-000000000004','d4000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001/posts/public.jpg','image'),
 ('e5000000-0000-4000-8000-000000000005','d5000000-0000-4000-8000-000000000005','a1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001/posts/followers.jpg','image'),
 ('e6000000-0000-4000-8000-000000000006','d6000000-0000-4000-8000-000000000006','a1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001/posts/private.jpg','image');
insert into public.stories(id,user_id,media_path,expires_at)
values
 ('f4000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001/stories/current.jpg',now()+interval '1 hour'),
 ('f5000000-0000-4000-8000-000000000005','a1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001/stories/expired.jpg',now()-interval '1 hour');
insert into storage.objects(bucket_id,name) values
 ('facehub-media','a1000000-0000-4000-8000-000000000001/posts/public.jpg'),
 ('facehub-media','a1000000-0000-4000-8000-000000000001/posts/followers.jpg'),
 ('facehub-media','a1000000-0000-4000-8000-000000000001/posts/private.jpg'),
 ('facehub-media','a1000000-0000-4000-8000-000000000001/stories/current.jpg'),
 ('facehub-media','a1000000-0000-4000-8000-000000000001/stories/expired.jpg');
set local role authenticated;
select set_config('request.jwt.claim.sub','b2000000-0000-4000-8000-000000000002',true);
do $test$
declare n integer;
begin
 select count(*) into n from storage.objects where bucket_id='facehub-media'
 and name in (
 'a1000000-0000-4000-8000-000000000001/posts/public.jpg',
 'a1000000-0000-4000-8000-000000000001/posts/followers.jpg',
 'a1000000-0000-4000-8000-000000000001/posts/private.jpg',
 'a1000000-0000-4000-8000-000000000001/stories/current.jpg',
 'a1000000-0000-4000-8000-000000000001/stories/expired.jpg');
 if n <> 3 then raise exception 'Follower expected 3 visible objects, got %', n; end if;
end;
$test$;
select set_config('request.jwt.claim.sub','c3000000-0000-4000-8000-000000000003',true);
do $test$
declare n integer;
begin
 select count(*) into n from storage.objects where bucket_id='facehub-media'
 and name in (
 'a1000000-0000-4000-8000-000000000001/posts/public.jpg',
 'a1000000-0000-4000-8000-000000000001/posts/followers.jpg',
 'a1000000-0000-4000-8000-000000000001/posts/private.jpg',
 'a1000000-0000-4000-8000-000000000001/stories/current.jpg',
 'a1000000-0000-4000-8000-000000000001/stories/expired.jpg');
 if n <> 1 then raise exception 'Unrelated user expected 1 visible object, got %', n; end if;
end;
$test$;
reset role;
rollback;
