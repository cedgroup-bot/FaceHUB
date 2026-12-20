-- Profile-view history must require both parties to opt in and must be purged on opt-out.
begin;

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) values
('a1110000-0000-4000-8000-000000000011','authenticated','authenticated','profile-owner@example.invalid','',now(),now(),now()),
('b2220000-0000-4000-8000-000000000022','authenticated','authenticated','profile-visitor@example.invalid','',now(),now(),now())
on conflict(id) do nothing;

insert into public.profile_view_settings(user_id,history_enabled,share_visits)
values
('a1110000-0000-4000-8000-000000000011',false,false),
('b2220000-0000-4000-8000-000000000022',false,true)
on conflict(user_id) do update set
  history_enabled=excluded.history_enabled,
  share_visits=excluded.share_visits;

set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);

-- Both flags are required: the visitor is opted in, but the owner is not.
select public.record_profile_view('a1110000-0000-4000-8000-000000000011');
reset role;
do $test$ begin
  if exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011'
      and viewer_id='b2220000-0000-4000-8000-000000000022') then
    raise exception 'Profile visit recorded while owner history was disabled';
  end if;
end $test$;

-- Owner opts in; a visit is now recorded.
set local role authenticated;
select set_config('request.jwt.claim.sub','a1110000-0000-4000-8000-000000000011',true);
update public.profile_view_settings set history_enabled=true
where user_id='a1110000-0000-4000-8000-000000000011';
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);
select public.record_profile_view('a1110000-0000-4000-8000-000000000011');
reset role;
do $test$ begin
  if not exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011'
      and viewer_id='b2220000-0000-4000-8000-000000000022'
      and view_count=1) then
    raise exception 'Eligible profile visit was not recorded';
  end if;
end $test$;

-- Repeated eligible visits increment the existing row instead of duplicating it.
set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);
select public.record_profile_view('a1110000-0000-4000-8000-000000000011');
-- Self-visits are ignored by the RPC.
select set_config('request.jwt.claim.sub','a1110000-0000-4000-8000-000000000011',true);
select public.record_profile_view('a1110000-0000-4000-8000-000000000011');
reset role;
do $test$ begin
  if not exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011'
      and viewer_id='b2220000-0000-4000-8000-000000000022'
      and view_count=2) then
    raise exception 'Repeated profile visits did not increment view_count';
  end if;
  if exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011'
      and viewer_id='a1110000-0000-4000-8000-000000000011') then
    raise exception 'Self profile visit was recorded';
  end if;
end $test$;

-- The visitor must not be able to read another profile owner's history.
set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);
do $test$ begin
  if exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011') then
    raise exception 'Visitor could read another account profile-view history';
  end if;
end $test$;
reset role;

-- Blocking either direction prevents profile-view tracking.
set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);
insert into public.blocked_users(blocker_id, blocked_id)
values ('b2220000-0000-4000-8000-000000000022','a1110000-0000-4000-8000-000000000011')
on conflict do nothing;
select public.record_profile_view('a1110000-0000-4000-8000-000000000011');
delete from public.blocked_users
where blocker_id='b2220000-0000-4000-8000-000000000022'
  and blocked_id='a1110000-0000-4000-8000-000000000011';
reset role;
do $test$ begin
  if not exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011'
      and viewer_id='b2220000-0000-4000-8000-000000000022'
      and view_count=2) then
    raise exception 'Blocked profile visit was recorded';
  end if;
end $test$;

-- Visitor opts out; the trigger must erase the identity from prior histories.
set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);
update public.profile_view_settings set share_visits=false
where user_id='b2220000-0000-4000-8000-000000000022';
reset role;
do $test$ begin
  if exists(select 1 from public.profile_views
    where viewer_id='b2220000-0000-4000-8000-000000000022') then
    raise exception 'Visitor opt-out did not clear historical visits';
  end if;
end $test$;

-- With the owner enabled but the visitor opted out, a new visit must not be recorded.
set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);
select public.record_profile_view('a1110000-0000-4000-8000-000000000011');
reset role;
do $test$ begin
  if exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011'
      and viewer_id='b2220000-0000-4000-8000-000000000022') then
    raise exception 'Profile visit recorded while visitor sharing was disabled';
  end if;
end $test$;

-- Re-enable visitor sharing, record again, then owner opt-out must clear their history.
set local role authenticated;
select set_config('request.jwt.claim.sub','b2220000-0000-4000-8000-000000000022',true);
update public.profile_view_settings set share_visits=true
where user_id='b2220000-0000-4000-8000-000000000022';
select public.record_profile_view('a1110000-0000-4000-8000-000000000011');
select set_config('request.jwt.claim.sub','a1110000-0000-4000-8000-000000000011',true);
update public.profile_view_settings set history_enabled=false
where user_id='a1110000-0000-4000-8000-000000000011';
reset role;
do $test$ begin
  if exists(select 1 from public.profile_views
    where profile_owner_id='a1110000-0000-4000-8000-000000000011') then
    raise exception 'Owner opt-out did not clear visitor history';
  end if;
end $test$;

reset role;
rollback;
