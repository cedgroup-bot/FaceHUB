-- Related Feed metadata must obey the parent post's visibility RLS.
begin;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
 ('a8100000-0000-4000-8000-000000000081','00000000-0000-0000-0000-000000000000','authenticated','authenticated','visibility-owner@example.invalid','',now(),now(),now()),
 ('b8200000-0000-4000-8000-000000000082','00000000-0000-0000-0000-000000000000','authenticated','authenticated','visibility-follower@example.invalid','',now(),now(),now()),
 ('c8300000-0000-4000-8000-000000000083','00000000-0000-0000-0000-000000000000','authenticated','authenticated','visibility-outsider@example.invalid','',now(),now(),now())
on conflict (id) do nothing;

insert into public.follows(follower_id,following_id)
values ('b8200000-0000-4000-8000-000000000082','a8100000-0000-4000-8000-000000000081')
on conflict do nothing;

insert into public.posts(id,author_id,body,visibility)
values
 ('d8100000-0000-4000-8000-000000000081','a8100000-0000-4000-8000-000000000081','Public visibility test','public'),
 ('d8200000-0000-4000-8000-000000000082','a8100000-0000-4000-8000-000000000081','Follower visibility test','followers'),
 ('d8300000-0000-4000-8000-000000000083','a8100000-0000-4000-8000-000000000081','Private visibility test','private');

insert into public.comments(id,post_id,author_id,body)
values
 ('e8100000-0000-4000-8000-000000000081','d8100000-0000-4000-8000-000000000081','a8100000-0000-4000-8000-000000000081','public comment'),
 ('e8200000-0000-4000-8000-000000000082','d8200000-0000-4000-8000-000000000082','a8100000-0000-4000-8000-000000000081','follower comment'),
 ('e8300000-0000-4000-8000-000000000083','d8300000-0000-4000-8000-000000000083','a8100000-0000-4000-8000-000000000081','private comment');

insert into public.post_reactions(post_id,user_id,reaction)
values
 ('d8100000-0000-4000-8000-000000000081','a8100000-0000-4000-8000-000000000081','like'),
 ('d8200000-0000-4000-8000-000000000082','a8100000-0000-4000-8000-000000000081','love'),
 ('d8300000-0000-4000-8000-000000000083','a8100000-0000-4000-8000-000000000081','care');

insert into public.post_reposts(user_id,source_post_id,caption)
values
 ('a8100000-0000-4000-8000-000000000081','d8100000-0000-4000-8000-000000000081','public repost'),
 ('a8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','follower repost'),
 ('a8100000-0000-4000-8000-000000000081','d8300000-0000-4000-8000-000000000083','private repost');

insert into public.post_media(id,post_id,owner_id,storage_path,media_type)
values
 ('f8100000-0000-4000-8000-000000000081','d8100000-0000-4000-8000-000000000081','a8100000-0000-4000-8000-000000000081','a8100000-0000-4000-8000-000000000081/posts/public.jpg','image'),
 ('f8200000-0000-4000-8000-000000000082','d8200000-0000-4000-8000-000000000082','a8100000-0000-4000-8000-000000000081','a8100000-0000-4000-8000-000000000081/posts/followers.jpg','image'),
 ('f8300000-0000-4000-8000-000000000083','d8300000-0000-4000-8000-000000000083','a8100000-0000-4000-8000-000000000081','a8100000-0000-4000-8000-000000000081/posts/private.jpg','image');

set local role authenticated;
select set_config('request.jwt.claim.sub','b8200000-0000-4000-8000-000000000082',true);
do $test$
declare n integer;
begin
  select count(*) into n from public.comments where post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 2 then raise exception 'Follower sees % comments; expected public + followed, not private',n; end if;
  select count(*) into n from public.post_reactions where post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 2 then raise exception 'Follower sees % reactions; expected public + followed, not private',n; end if;
  select count(*) into n from public.post_reposts where source_post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 2 then raise exception 'Follower sees % reposts; expected public + followed, not private',n; end if;
  select count(*) into n from public.post_media where post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 2 then raise exception 'Follower sees % media metadata rows; expected public + followed, not private',n; end if;
end;
$test$;

select set_config('request.jwt.claim.sub','c8300000-0000-4000-8000-000000000083',true);
do $test$
declare n integer;
begin
  select count(*) into n from public.comments where post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 1 then raise exception 'Outsider sees % comments; expected public only',n; end if;
  select count(*) into n from public.post_reactions where post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 1 then raise exception 'Outsider sees % reactions; expected public only',n; end if;
  select count(*) into n from public.post_reposts where source_post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 1 then raise exception 'Outsider sees % reposts; expected public only',n; end if;
  select count(*) into n from public.post_media where post_id in ('d8100000-0000-4000-8000-000000000081','d8200000-0000-4000-8000-000000000082','d8300000-0000-4000-8000-000000000083');
  if n <> 1 then raise exception 'Outsider sees % media metadata rows; expected public only',n; end if;
end;
$test$;

rollback;
