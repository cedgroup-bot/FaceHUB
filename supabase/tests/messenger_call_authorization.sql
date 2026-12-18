-- Two-account authorization regression tests for Messenger voice/video call signaling.
begin;
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a1100000-0000-4000-8000-000000000011','authenticated','authenticated','call-a@example.invalid','',now(),now(),now()),
 ('b2200000-0000-4000-8000-000000000022','authenticated','authenticated','call-b@example.invalid','',now(),now(),now()),
 ('c3300000-0000-4000-8000-000000000033','authenticated','authenticated','call-outsider@example.invalid','',now(),now(),now())
on conflict (id) do nothing;
insert into public.conversations(id,kind,created_by)
values ('d4400000-0000-4000-8000-000000000044','direct','a1100000-0000-4000-8000-000000000011');
insert into public.conversation_members(conversation_id,user_id,role)
values
 ('d4400000-0000-4000-8000-000000000044','a1100000-0000-4000-8000-000000000011','owner'),
 ('d4400000-0000-4000-8000-000000000044','b2200000-0000-4000-8000-000000000022','member');
set local role authenticated;
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000011',true);
insert into public.call_sessions(id,conversation_id,caller_id,callee_id,call_type)
values ('e5500000-0000-4000-8000-000000000055','d4400000-0000-4000-8000-000000000044',
 'a1100000-0000-4000-8000-000000000011','b2200000-0000-4000-8000-000000000022','video');
insert into public.call_signals(call_id,sender_id,signal_type,payload)
values ('e5500000-0000-4000-8000-000000000055','a1100000-0000-4000-8000-000000000011','offer','{"type":"offer","sdp":"test"}');

-- A caller cannot bypass the lifecycle by inserting a pre-accepted or terminal call.
do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.call_sessions(id,conversation_id,caller_id,callee_id,call_type,status)
    values ('e5500000-0000-4000-8000-000000000056','d4400000-0000-4000-8000-000000000044',
      'a1100000-0000-4000-8000-000000000011','b2200000-0000-4000-8000-000000000022','audio','accepted');
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Caller inserted a call that started accepted'; end if;

  blocked := false;
  begin
    insert into public.call_sessions(id,conversation_id,caller_id,callee_id,call_type,status,ended_at)
    values ('e5500000-0000-4000-8000-000000000057','d4400000-0000-4000-8000-000000000044',
      'a1100000-0000-4000-8000-000000000011','b2200000-0000-4000-8000-000000000022','audio','ended',now());
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Caller inserted a call that started ended'; end if;

  blocked := false;
  begin
    insert into public.call_sessions(id,conversation_id,caller_id,callee_id,call_type,answered_at)
    values ('e5500000-0000-4000-8000-000000000058','d4400000-0000-4000-8000-000000000044',
      'a1100000-0000-4000-8000-000000000011','b2200000-0000-4000-8000-000000000022','audio',now());
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Caller inserted a ringing call with a forged answered_at'; end if;
end;
$test$;

do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.call_signals(call_id,sender_id,signal_type,payload)
    values ('e5500000-0000-4000-8000-000000000055','a1100000-0000-4000-8000-000000000011','answer','{}');
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Caller was able to forge a callee answer'; end if;
end;
$test$;
do $test$
begin
 if (select count(*) from public.call_sessions) <> 1 then raise exception 'Caller cannot read own call'; end if;
 if (select count(*) from public.call_signals) <> 1 then raise exception 'Caller cannot read own call signals'; end if;
end;
$test$;
do $test$
declare blocked boolean := false;
begin
  begin
    update public.call_sessions set status='accepted', answered_at=now()
    where id='e5500000-0000-4000-8000-000000000055';
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Caller was able to accept own call'; end if;
end;
$test$;
do $test$
declare blocked boolean := false;
begin
  begin
    update public.call_sessions set callee_id='c3300000-0000-4000-8000-000000000033'
    where id='e5500000-0000-4000-8000-000000000055';
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Caller was able to mutate call identity'; end if;
end;
$test$;
do $test$
declare blocked boolean := false;
begin
  begin
    update public.call_sessions set answered_at=now()
    where id='e5500000-0000-4000-8000-000000000055';
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Caller was able to forge call acceptance timestamp'; end if;
end;
$test$;
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000022',true);
do $test$
begin
 if (select count(*) from public.call_sessions where id='e5500000-0000-4000-8000-000000000055') <> 1 then raise exception 'Callee cannot read incoming call'; end if;
 if (select count(*) from public.call_signals where call_id='e5500000-0000-4000-8000-000000000055') <> 1 then raise exception 'Callee cannot read offer'; end if;
end;
$test$;
do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.call_signals(call_id,sender_id,signal_type,payload)
    values ('e5500000-0000-4000-8000-000000000055','b2200000-0000-4000-8000-000000000022','offer','{}');
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Callee was able to forge a caller offer'; end if;
end;
$test$;
do $test$
declare blocked boolean := false;
begin
  begin
    update public.call_sessions set status='accepted'
    where id='e5500000-0000-4000-8000-000000000055';
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Callee accepted a call without answered_at'; end if;
  blocked := false;
  begin
    update public.call_sessions set status='missed'
    where id='e5500000-0000-4000-8000-000000000055';
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Callee ended a ringing call without ended_at'; end if;
end;
$test$;
update public.call_sessions set status='accepted', answered_at=now()
where id='e5500000-0000-4000-8000-000000000055' and callee_id='b2200000-0000-4000-8000-000000000022';
insert into public.call_signals(call_id,sender_id,signal_type,payload)
values ('e5500000-0000-4000-8000-000000000055','b2200000-0000-4000-8000-000000000022','answer','{"type":"answer","sdp":"test"}');
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000011',true);
do $test$
declare blocked boolean := false;
begin
  begin
    update public.call_sessions set status='ended'
    where id='e5500000-0000-4000-8000-000000000055';
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Participant ended an accepted call without ended_at'; end if;
end;
$test$;
update public.call_sessions set status='ended', ended_at=now()
where id='e5500000-0000-4000-8000-000000000055';

select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000033',true);
do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.call_sessions(id,conversation_id,caller_id,callee_id,call_type)
    values ('f6600000-0000-4000-8000-000000000066','d4400000-0000-4000-8000-000000000044',
      'c3300000-0000-4000-8000-000000000033','a1100000-0000-4000-8000-000000000011','audio');
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Outsider was able to create a call in a conversation they do not belong to'; end if;
end;
$test$;
do $test$
declare blocked boolean := false;
begin
 if exists (select 1 from public.call_sessions where id='e5500000-0000-4000-8000-000000000055') then raise exception 'Outsider can read a call'; end if;
 if exists (select 1 from public.call_signals where call_id='e5500000-0000-4000-8000-000000000055') then raise exception 'Outsider can read call signaling'; end if;
 begin
   insert into public.call_signals(call_id,sender_id,signal_type,payload)
   values ('e5500000-0000-4000-8000-000000000055','c3300000-0000-4000-8000-000000000033','answer','{}');
 exception when insufficient_privilege then blocked := true;
 end;
 if not blocked then raise exception 'Outsider was able to inject call signaling'; end if;
end;
$test$;
rollback;
