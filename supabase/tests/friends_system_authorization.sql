-- Two-account Friends authorization and lifecycle regression tests.
begin;

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a1100000-0000-4000-8000-000000000101','authenticated','authenticated','friends-a@example.invalid','',now(),now(),now()),
 ('b2200000-0000-4000-8000-000000000202','authenticated','authenticated','friends-b@example.invalid','',now(),now(),now()),
 ('c3300000-0000-4000-8000-000000000303','authenticated','authenticated','friends-outsider@example.invalid','',now(),now(),now()),
 ('d4400000-0000-4000-8000-000000000404','authenticated','authenticated','friends-mutual@example.invalid','',now(),now(),now())
on conflict (id) do nothing;

set local role authenticated;
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000101',true);
insert into public.friend_requests(requester_id,recipient_id)
values ('a1100000-0000-4000-8000-000000000101','b2200000-0000-4000-8000-000000000202');

-- The sender cannot accept their own request or change its participants.
do $test$
declare blocked boolean := false;
begin
  begin
    update public.friend_requests set status='accepted'
    where requester_id='a1100000-0000-4000-8000-000000000101'
      and recipient_id='b2200000-0000-4000-8000-000000000202';
  exception when raise_exception or insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Requester unexpectedly accepted their own request'; end if;
end;
$test$;
do $test$
begin
  if (select status from public.friend_requests
      where requester_id='a1100000-0000-4000-8000-000000000101'
        and recipient_id='b2200000-0000-4000-8000-000000000202') <> 'pending' then
    raise exception 'Requester unexpectedly accepted their own request';
  end if;
end;
$test$;

-- A reverse request cannot create a second active edge for the same pair.
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000202',true);
do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.friend_requests(requester_id,recipient_id)
    values ('b2200000-0000-4000-8000-000000000202','a1100000-0000-4000-8000-000000000101');
  exception when unique_violation then blocked := true;
  end;
  if not blocked then raise exception 'Duplicate reverse friend request was accepted'; end if;
end;
$test$;

-- Recipient can accept, and both participants see the same accepted friendship.
update public.friend_requests set status='accepted'
where requester_id='a1100000-0000-4000-8000-000000000101'
  and recipient_id='b2200000-0000-4000-8000-000000000202';
do $test$
begin
  if (select count(*) from public.friend_requests where status='accepted'
      and ((requester_id='a1100000-0000-4000-8000-000000000101' and recipient_id='b2200000-0000-4000-8000-000000000202')
        or (requester_id='b2200000-0000-4000-8000-000000000202' and recipient_id='a1100000-0000-4000-8000-000000000101'))) <> 1 then
    raise exception 'Accepted friendship was not stored exactly once';
  end if;
end;
$test$;

-- Seed one shared friend and verify that the aggregate RPC returns counts only.
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000101',true);
insert into public.friend_requests(requester_id,recipient_id)
values ('a1100000-0000-4000-8000-000000000101','d4400000-0000-4000-8000-000000000404');
select set_config('request.jwt.claim.sub','d4400000-0000-4000-8000-000000000404',true);
update public.friend_requests set status='accepted'
where requester_id='a1100000-0000-4000-8000-000000000101'
  and recipient_id='d4400000-0000-4000-8000-000000000404';
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000202',true);
insert into public.friend_requests(requester_id,recipient_id)
values ('b2200000-0000-4000-8000-000000000202','d4400000-0000-4000-8000-000000000404');
select set_config('request.jwt.claim.sub','d4400000-0000-4000-8000-000000000404',true);
update public.friend_requests set status='accepted'
where requester_id='b2200000-0000-4000-8000-000000000202'
  and recipient_id='d4400000-0000-4000-8000-000000000404';
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000101',true);
do $test$
begin
  if (select mutual_count from public.get_friend_mutual_counts(
      array['b2200000-0000-4000-8000-000000000202'::uuid])) <> 1 then
    raise exception 'Mutual-friend aggregate did not return the expected count';
  end if;
  if (select mutual_count from public.get_friend_mutual_counts(
      array['c3300000-0000-4000-8000-000000000303'::uuid])) <> 0 then
    raise exception 'Mutual-friend aggregate returned a nonzero count for an unrelated profile';
  end if;
end;
$test$;

-- A recipient can undo an acceptance only during the short undo window.
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000202',true);
update public.friend_requests set status='pending'
where requester_id='a1100000-0000-4000-8000-000000000101'
  and recipient_id='b2200000-0000-4000-8000-000000000202'
  and status='accepted';
do $test$
begin
  if (select status from public.friend_requests
      where requester_id='a1100000-0000-4000-8000-000000000101'
        and recipient_id='b2200000-0000-4000-8000-000000000202') <> 'pending' then
    raise exception 'Recent acceptance could not be undone';
  end if;
end;
$test$;

-- A recipient may decline and restore a just-declined request.
update public.friend_requests set status='declined'
where requester_id='a1100000-0000-4000-8000-000000000101'
  and recipient_id='b2200000-0000-4000-8000-000000000202';
update public.friend_requests set status='pending'
where requester_id='a1100000-0000-4000-8000-000000000101'
  and recipient_id='b2200000-0000-4000-8000-000000000202'
  and status='declined';

-- Sender may cancel; a new request can then be created.
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000101',true);
update public.friend_requests set status='cancelled'
where requester_id='a1100000-0000-4000-8000-000000000101'
  and recipient_id='b2200000-0000-4000-8000-000000000202'
  and status='pending';
insert into public.friend_requests(requester_id,recipient_id)
values ('a1100000-0000-4000-8000-000000000101','b2200000-0000-4000-8000-000000000202');

-- Blocking removes both follow directions and every existing request atomically.
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000101',true);
insert into public.follows(follower_id,following_id)
values ('a1100000-0000-4000-8000-000000000101','b2200000-0000-4000-8000-000000000202');
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000202',true);
insert into public.follows(follower_id,following_id)
values ('b2200000-0000-4000-8000-000000000202','a1100000-0000-4000-8000-000000000101');
insert into public.blocked_users(blocker_id,blocked_id)
values ('b2200000-0000-4000-8000-000000000202','a1100000-0000-4000-8000-000000000101');

select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000101',true);
do $test$
declare request_blocked boolean := false; follow_blocked boolean := false;
begin
  begin
    insert into public.friend_requests(requester_id,recipient_id)
    values ('a1100000-0000-4000-8000-000000000101','b2200000-0000-4000-8000-000000000202');
  exception when raise_exception then request_blocked := true;
  end;
  begin
    insert into public.follows(follower_id,following_id)
    values ('a1100000-0000-4000-8000-000000000101','b2200000-0000-4000-8000-000000000202');
  exception when raise_exception then follow_blocked := true;
  end;
  if not request_blocked then raise exception 'Blocked user bypassed the friend request guard'; end if;
  if not follow_blocked then raise exception 'Blocked user bypassed the follow guard'; end if;
  if exists (select 1 from public.friend_requests
      where (requester_id='a1100000-0000-4000-8000-000000000101' and recipient_id='b2200000-0000-4000-8000-000000000202')
         or (requester_id='b2200000-0000-4000-8000-000000000202' and recipient_id='a1100000-0000-4000-8000-000000000101')) then
    raise exception 'Blocking did not remove existing friend requests';
  end if;
  if exists (select 1 from public.follows
      where (follower_id='a1100000-0000-4000-8000-000000000101' and following_id='b2200000-0000-4000-8000-000000000202')
         or (follower_id='b2200000-0000-4000-8000-000000000202' and following_id='a1100000-0000-4000-8000-000000000101')) then
    raise exception 'Blocking did not remove follows in both directions';
  end if;
  if exists (select 1 from public.blocked_users where blocker_id='b2200000-0000-4000-8000-000000000202') then
    raise exception 'A blocked user can read another account''s blocked list';
  end if;
end;
$test$;

-- Only the blocker can remove their block.
select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000303',true);
delete from public.blocked_users
where blocker_id='b2200000-0000-4000-8000-000000000202'
  and blocked_id='a1100000-0000-4000-8000-000000000101';
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000202',true);
do $test$
begin
  if not exists (select 1 from public.blocked_users
      where blocker_id='b2200000-0000-4000-8000-000000000202'
        and blocked_id='a1100000-0000-4000-8000-000000000101') then
    raise exception 'An unrelated account removed another user''s block';
  end if;
end;
$test$;
delete from public.blocked_users
where blocker_id='b2200000-0000-4000-8000-000000000202'
  and blocked_id='a1100000-0000-4000-8000-000000000101';
do $test$
begin
  if exists (select 1 from public.blocked_users
      where blocker_id='b2200000-0000-4000-8000-000000000202'
        and blocked_id='a1100000-0000-4000-8000-000000000101') then
    raise exception 'The blocker could not remove their own block';
  end if;
end;
$test$;

rollback;
