-- Affinity event provenance, idempotency, threshold and ownership tests.
begin;

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a1100000-0000-4000-8000-000000000111','authenticated','authenticated','affinity-a@example.invalid','',now(),now(),now()),
 ('b2200000-0000-4000-8000-000000000222','authenticated','authenticated','affinity-b@example.invalid','',now(),now(),now()),
 ('c3300000-0000-4000-8000-000000000333','authenticated','authenticated','affinity-c@example.invalid','',now(),now(),now())
on conflict (id) do nothing;

insert into public.friend_requests(requester_id,recipient_id,status)
values ('a1100000-0000-4000-8000-000000000111','b2200000-0000-4000-8000-000000000222','accepted');

insert into public.conversations(id,kind,created_by)
values ('d4400000-0000-4000-8000-000000000444','direct','a1100000-0000-4000-8000-000000000111');
insert into public.conversation_members(conversation_id,user_id)
values
 ('d4400000-0000-4000-8000-000000000444','a1100000-0000-4000-8000-000000000111'),
 ('d4400000-0000-4000-8000-000000000444','b2200000-0000-4000-8000-000000000222');
insert into public.messages(id,conversation_id,sender_id,body)
values ('e5500000-0000-4000-8000-000000000555','d4400000-0000-4000-8000-000000000444','a1100000-0000-4000-8000-000000000111','hello');

insert into public.conversations(id,kind,created_by)
values ('d4400000-0000-4000-8000-000000000445','group','a1100000-0000-4000-8000-000000000111');
insert into public.conversation_members(conversation_id,user_id)
values
 ('d4400000-0000-4000-8000-000000000445','a1100000-0000-4000-8000-000000000111'),
 ('d4400000-0000-4000-8000-000000000445','b2200000-0000-4000-8000-000000000222'),
 ('d4400000-0000-4000-8000-000000000445','c3300000-0000-4000-8000-000000000333');
insert into public.messages(id,conversation_id,sender_id,body)
values ('e5500000-0000-4000-8000-000000000556','d4400000-0000-4000-8000-000000000445','a1100000-0000-4000-8000-000000000111','group hello');

insert into public.posts(id,author_id,body)
values ('f6600000-0000-4000-8000-000000000666','b2200000-0000-4000-8000-000000000222','friend post');
insert into public.post_reactions(post_id,user_id,reaction)
values ('f6600000-0000-4000-8000-000000000666','a1100000-0000-4000-8000-000000000111','love');
insert into public.comments(id,post_id,author_id,body)
values ('a7700000-0000-4000-8000-000000000777','f6600000-0000-4000-8000-000000000666','a1100000-0000-4000-8000-000000000111','nice post');

set local role authenticated;
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000111',true);

do $test$
declare total integer; blocked boolean := false;
begin
  total := public.add_affinity_points(
    'b2200000-0000-4000-8000-000000000222','message',
    'e5500000-0000-4000-8000-000000000555');
  if total <> 2 then raise exception 'Valid message should award 2 points, got %', total; end if;

  -- Replaying the same real event must not award twice.
  total := public.add_affinity_points(
    'b2200000-0000-4000-8000-000000000222','message',
    'e5500000-0000-4000-8000-000000000555');
  if total <> 2 then raise exception 'Duplicate event changed the total'; end if;

  total := public.add_affinity_points(
    'b2200000-0000-4000-8000-000000000222','reaction',
    'f6600000-0000-4000-8000-000000000666');
  if total <> 5 then raise exception 'Valid reaction should award 3 points'; end if;

  total := public.add_affinity_points(
    'b2200000-0000-4000-8000-000000000222','comment',
    'a7700000-0000-4000-8000-000000000777');
  if total <> 8 then raise exception 'Valid comment should award 3 points'; end if;

  begin
    perform public.add_affinity_points(
      'b2200000-0000-4000-8000-000000000222','message',
      'c8800000-0000-4000-8000-000000000888');
  exception when raise_exception then blocked := true;
  end;
  if not blocked then raise exception 'Fabricated message UUID was awarded points'; end if;

  blocked := false;
  begin
    perform public.add_affinity_points(
      'b2200000-0000-4000-8000-000000000222','message',
      'e5500000-0000-4000-8000-000000000556');
  exception when raise_exception then blocked := true;
  end;
  if not blocked then raise exception 'Group message was accepted as a direct-message Affinity event'; end if;

  blocked := false;
  begin
    perform public.add_affinity_points(
      'c3300000-0000-4000-8000-000000000333','message',
      'e5500000-0000-4000-8000-000000000555');
  exception when raise_exception then blocked := true;
  end;
  if not blocked then raise exception 'Event was awarded to a user not involved in it'; end if;

  blocked := false;
  begin
    perform public.add_affinity_points(
      'b2200000-0000-4000-8000-000000000222','gift',
      'c8800000-0000-4000-8000-000000000888');
  exception when raise_exception then blocked := true;
  end;
  if not blocked then raise exception 'Unsupported gift event was accepted'; end if;

  blocked := false;
  begin
    perform public.send_affinity_request(
      'b2200000-0000-4000-8000-000000000222','bestie');
  exception when raise_exception then blocked := true;
  end;
  if not blocked then raise exception 'Request was allowed below 150 points'; end if;
end;
$test$;

rollback;
