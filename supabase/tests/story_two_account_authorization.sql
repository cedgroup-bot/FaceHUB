-- Two-account Story RLS and lifecycle authorization regression tests.
begin;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) values
('a1110000-0000-4000-8000-000000000001','authenticated','authenticated','story-owner@example.invalid','',now(),now(),now()),
('b2220000-0000-4000-8000-000000000002','authenticated','authenticated','story-friend@example.invalid','',now(),now(),now()),
('c3330000-0000-4000-8000-000000000003','authenticated','authenticated','story-outsider@example.invalid','',now(),now(),now())
on conflict(id) do nothing;
insert into public.follows(follower_id,following_id) values
('a1110000-0000-4000-8000-000000000001','b2220000-0000-4000-8000-000000000002'),
('b2220000-0000-4000-8000-000000000002','a1110000-0000-4000-8000-000000000001') on conflict do nothing;
insert into public.stories(id,user_id,media_path,expires_at,visibility) values
('d4440000-0000-4000-8000-000000000004','a1110000-0000-4000-8000-000000000001',null,now()+interval '1 hour','public'),
('e5550000-0000-4000-8000-000000000005','a1110000-0000-4000-8000-000000000001',null,now()+interval '1 hour','friends'),
('f6660000-0000-4000-8000-000000000006','a1110000-0000-4000-8000-000000000001',null,now()+interval '1 hour','custom'),
('77770000-0000-4000-8000-000000000007','a1110000-0000-4000-8000-000000000001',null,now()+interval '1 hour','public'),
('88880000-0000-4000-8000-000000000008','a1110000-0000-4000-8000-000000000001',null,now()-interval '1 minute','public');
insert into public.stories(id,user_id,media_path,media_type,text_content,background,visibility,expires_at) values
('99990000-0000-4000-8000-000000000009','a1110000-0000-4000-8000-000000000001',null,'text','Cloud text story','linear-gradient(135deg,#1877f2,#6d28d9)','friends',now()+interval '1 hour');
insert into public.stories(id,user_id,media_path,media_type,text_content,background,visibility,expires_at) values
('ffff0000-0000-4000-8000-00000000000f','a1110000-0000-4000-8000-000000000001',null,'text','Gold gradient Story','linear-gradient(135deg,#f59e0b,#ea580c)','friends',now()+interval '1 hour');
update public.stories set archived_at=now() where id='77770000-0000-4000-8000-000000000007';
insert into public.story_custom_audience(story_id,user_id) values
('f6660000-0000-4000-8000-000000000006','b2220000-0000-4000-8000-000000000002');
insert into public.story_reactions(story_id,user_id,emoji) values
('e5550000-0000-4000-8000-000000000005','b2220000-0000-4000-8000-000000000002','❤️');
insert into public.story_replies(story_id,user_id,body) values
('e5550000-0000-4000-8000-000000000005','b2220000-0000-4000-8000-000000000002','Hello');
insert into public.story_views(story_id,viewer_id) values
('e5550000-0000-4000-8000-000000000005','b2220000-0000-4000-8000-000000000002');

do $test$ declare denied boolean:=false; begin
 begin
   insert into public.stories(user_id,media_path,media_type,text_content,background,visibility)
   values('a1110000-0000-4000-8000-000000000001',null,'text','   ','linear-gradient(135deg,#1877f2,#6d28d9)','friends');
 exception when check_violation then denied:=true; end;
 if not denied then raise exception 'Blank text Story was accepted'; end if;
 denied:=false;
 begin
   insert into public.stories(user_id,media_path,media_type,text_content,background,visibility)
   values('a1110000-0000-4000-8000-000000000001',null,'text',repeat('x',241),'linear-gradient(135deg,#1877f2,#6d28d9)','friends');
 exception when check_violation then denied:=true; end;
 if not denied then raise exception 'Text Story longer than 240 characters was accepted'; end if;
 denied:=false;
 begin
   insert into public.stories(user_id,media_path,media_type,text_content,background,visibility)
   values('a1110000-0000-4000-8000-000000000001',null,'text',null,'linear-gradient(135deg,#1877f2,#6d28d9)','friends');
 exception when check_violation or not_null_violation then denied:=true; end;
 if not denied then raise exception 'Text Story with NULL content was accepted'; end if;
 denied:=false;
 begin
   insert into public.stories(user_id,media_path,media_type,text_content,background,visibility)
   values('a1110000-0000-4000-8000-000000000001','owner/story.jpg','text','Invalid media path','linear-gradient(135deg,#1877f2,#6d28d9)','friends');
 exception when check_violation then denied:=true; end;
 if not denied then raise exception 'Text Story accepted a media path'; end if;
end $test$;


-- Story Archive keyset pagination regression:
-- eligibility (archived OR expired at a frozen cutoff) must remain ANDed
-- with the keyset cursor. This mirrors the single nested PostgREST .or()
-- expression used by loadStoryArchive; separate .or() calls can overwrite
-- the eligibility predicate in the Supabase JS query builder.
do $pagination_test$
declare
  archive_cutoff timestamptz := now();
  page_cursor timestamptz := now() - interval '10 days';
  cursor_id uuid := 'cccc0000-0000-4000-8000-00000000000c';
  found_ids uuid[];
begin
  insert into public.stories(id,user_id,media_path,media_type,visibility,text_content,background,created_at,expires_at,archived_at) values
    ('bbbb0000-0000-4000-8000-00000000000b','a1110000-0000-4000-8000-000000000001',null,'text','public','Pagination fixture','linear-gradient(135deg,#1877f2,#6d28d9)',page_cursor - interval '1 day',archive_cutoff + interval '1 day',now()),
    ('aaaa0000-0000-4000-8000-00000000000a','a1110000-0000-4000-8000-000000000001',null,'text','public','Pagination fixture','linear-gradient(135deg,#1877f2,#6d28d9)',page_cursor - interval '2 days',archive_cutoff - interval '1 second',null),
    ('dddd0000-0000-4000-8000-00000000000d','a1110000-0000-4000-8000-000000000001',null,'text','public','Pagination fixture','linear-gradient(135deg,#1877f2,#6d28d9)',page_cursor - interval '3 days',archive_cutoff + interval '1 day',null),
    ('eeee0000-0000-4000-8000-00000000000e','a1110000-0000-4000-8000-000000000001',null,'text','public','Pagination fixture','linear-gradient(135deg,#1877f2,#6d28d9)',page_cursor - interval '4 days',archive_cutoff + interval '1 day',now());
  select array_agg(id order by created_at desc,id desc) into found_ids
  from public.stories
  where user_id='a1110000-0000-4000-8000-000000000001'
    and (archived_at is not null or expires_at <= archive_cutoff)
    and (created_at < page_cursor or (created_at = page_cursor and id < cursor_id))
    and id in (
      'bbbb0000-0000-4000-8000-00000000000b',
      'aaaa0000-0000-4000-8000-00000000000a',
      'dddd0000-0000-4000-8000-00000000000d',
      'eeee0000-0000-4000-8000-00000000000e'
    );
  if found_ids is distinct from array[
    'bbbb0000-0000-4000-8000-00000000000b'::uuid,
    'aaaa0000-0000-4000-8000-00000000000a'::uuid,
    'eeee0000-0000-4000-8000-00000000000e'::uuid
  ] then
    raise exception 'Story Archive pagination lost or leaked rows: %', found_ids;
  end if;
end
$pagination_test$;

set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000002',true);
do $test$ begin
 if not exists(select 1 from public.stories where id='e5550000-0000-4000-8000-000000000005') then raise exception 'Mutual friend cannot view Friends Story'; end if;
 if not exists(select 1 from public.stories where id='99990000-0000-4000-8000-000000000009' and media_type='text' and text_content='Cloud text story') then raise exception 'Mutual friend cannot read the owner''s cloud text Story'; end if;
 if not exists(select 1 from public.stories where id='ffff0000-0000-4000-8000-00000000000f' and background='linear-gradient(135deg,#f59e0b,#ea580c)') then raise exception 'Mutual friend cannot read a text Story using the Gold gradient'; end if;
 if not exists(select 1 from public.stories where id='f6660000-0000-4000-8000-000000000006') then raise exception 'Custom audience member cannot view custom Story'; end if;
 if exists(select 1 from public.story_custom_audience where story_id='f6660000-0000-4000-8000-000000000006') then raise exception 'Custom audience leaked to non-owner'; end if;
 if exists(select 1 from public.stories where id='77770000-0000-4000-8000-000000000007') then raise exception 'Mutual friend can view archived Story'; end if;
 if exists(select 1 from public.stories where id='88880000-0000-4000-8000-000000000008') then raise exception 'Mutual friend can view expired Story'; end if;
 if not exists(select 1 from public.story_reactions where story_id='e5550000-0000-4000-8000-000000000005' and user_id='b2220000-0000-4000-8000-000000000002' and emoji='❤️') then raise exception 'Story reactor cannot read own persisted reaction'; end if;
 if not exists(select 1 from public.story_replies where story_id='e5550000-0000-4000-8000-000000000005' and user_id='b2220000-0000-4000-8000-000000000002' and body='Hello') then raise exception 'Story replier cannot read own persisted reply'; end if;
end $test$;
update public.stories set archived_at=now() where id='e5550000-0000-4000-8000-000000000005';
do $test$ begin
 if (select archived_at from public.stories where id='e5550000-0000-4000-8000-000000000005') is not null then raise exception 'Non-owner archived Story'; end if;
end $test$;
do $test$ declare denied boolean:=false; begin
 begin insert into public.story_reactions(story_id,user_id,emoji) values('e5550000-0000-4000-8000-000000000005','a1110000-0000-4000-8000-000000000001','🔥'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'User impersonated Story owner in reaction'; end if;
 denied:=false;
 begin insert into public.story_replies(story_id,user_id,body) values('e5550000-0000-4000-8000-000000000005','a1110000-0000-4000-8000-000000000001','fake'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'User impersonated Story owner in reply'; end if;
 denied:=false;
 begin insert into public.story_views(story_id,viewer_id) values('e5550000-0000-4000-8000-000000000005','a1110000-0000-4000-8000-000000000001'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'User impersonated Story owner in view'; end if;
end $test$;

select set_config('request.jwt.claim.sub','c3330000-0000-4000-8000-000000000003',true);
do $test$ declare denied boolean:=false; begin
 if exists(select 1 from public.stories where id='e5550000-0000-4000-8000-000000000005') then raise exception 'Outsider can read Friends Story'; end if;
 if exists(select 1 from public.stories where id='99990000-0000-4000-8000-000000000009') then raise exception 'Outsider can read private cloud text Story'; end if;
 if not exists(select 1 from public.stories where id='d4440000-0000-4000-8000-000000000004') then raise exception 'Public Story hidden from outsider'; end if;
 if exists(select 1 from public.stories where id='77770000-0000-4000-8000-000000000007') then raise exception 'Outsider can view archived public Story'; end if;
 if exists(select 1 from public.stories where id='88880000-0000-4000-8000-000000000008') then raise exception 'Outsider can view expired public Story'; end if;
 if exists(select 1 from public.story_reactions where story_id='e5550000-0000-4000-8000-000000000005') then raise exception 'Outsider can read inaccessible Story reactions'; end if;
 if exists(select 1 from public.story_replies where story_id='e5550000-0000-4000-8000-000000000005') then raise exception 'Outsider can read replies'; end if;
 if exists(select 1 from public.story_views where story_id='e5550000-0000-4000-8000-000000000005') then raise exception 'Outsider can read viewer records'; end if;
 begin insert into public.story_reactions(story_id,user_id,emoji) values('e5550000-0000-4000-8000-000000000005','c3330000-0000-4000-8000-000000000003','😂'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'Outsider reacted to inaccessible Story'; end if;
 denied:=false;
 begin insert into public.story_replies(story_id,user_id,body) values('e5550000-0000-4000-8000-000000000005','c3330000-0000-4000-8000-000000000003','nope'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'Outsider replied to inaccessible Story'; end if;
 denied:=false;
 begin insert into public.story_views(story_id,viewer_id) values('e5550000-0000-4000-8000-000000000005','c3330000-0000-4000-8000-000000000003'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'Outsider recorded view on inaccessible Story'; end if;
 denied:=false;
 begin insert into public.story_custom_audience(story_id,user_id) values('f6660000-0000-4000-8000-000000000006','c3330000-0000-4000-8000-000000000003'); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'Outsider modified another owner custom audience'; end if;
end $test$;

select set_config('request.jwt.claim.sub','a1110000-0000-4000-8000-000000000001',true);
do $test$ begin
 if not exists(select 1 from public.stories where id='77770000-0000-4000-8000-000000000007' and user_id='a1110000-0000-4000-8000-000000000001') then raise exception 'Owner cannot retrieve explicitly archived Story'; end if;
 if not exists(select 1 from public.stories where id='88880000-0000-4000-8000-000000000008' and user_id='a1110000-0000-4000-8000-000000000001') then raise exception 'Owner cannot retrieve expired Story'; end if;
 if not exists(select 1 from public.story_reactions where story_id='e5550000-0000-4000-8000-000000000005' and user_id='b2220000-0000-4000-8000-000000000002') then raise exception 'Story owner cannot inspect reactions'; end if;
 if not exists(select 1 from public.story_replies where story_id='e5550000-0000-4000-8000-000000000005' and user_id='b2220000-0000-4000-8000-000000000002') then raise exception 'Owner cannot inspect replies'; end if;
 if not exists(select 1 from public.story_views where story_id='e5550000-0000-4000-8000-000000000005') then raise exception 'Owner cannot inspect viewers'; end if;
 if not exists(select 1 from public.story_custom_audience where story_id='f6660000-0000-4000-8000-000000000006') then raise exception 'Owner cannot inspect custom audience'; end if;
end $test$;
update public.stories set archived_at=now() where id='e5550000-0000-4000-8000-000000000005';
do $test$ begin
 if (select archived_at from public.stories where id='e5550000-0000-4000-8000-000000000005') is null then raise exception 'Owner cannot archive own Story'; end if;
end $test$;
reset role;
rollback;
