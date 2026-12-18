-- Channel authorization regression tests. Run after all migrations on a disposable DB.
begin;

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a1100000-0000-4000-8000-000000000001','authenticated','authenticated','channel-owner@example.invalid','',now(),now(),now()),
 ('b2200000-0000-4000-8000-000000000002','authenticated','authenticated','channel-admin@example.invalid','',now(),now(),now()),
 ('c3300000-0000-4000-8000-000000000003','authenticated','authenticated','channel-subscriber@example.invalid','',now(),now(),now()),
 ('d4400000-0000-4000-8000-000000000004','authenticated','authenticated','channel-outsider@example.invalid','',now(),now(),now())
on conflict (id) do nothing;

insert into public.channels(id,created_by,name,is_public)
values
 ('e5500000-0000-4000-8000-000000000005','a1100000-0000-4000-8000-000000000001','Public test channel',true),
 ('f6600000-0000-4000-8000-000000000006','a1100000-0000-4000-8000-000000000001','Private test channel',false);

-- The signing preference is persisted and only channel administrators may change it.
do $test$
begin
  if (select sign_messages from public.channels where id='e5500000-0000-4000-8000-000000000005') is distinct from true then
    raise exception 'New channels must default to signed broadcasts';
  end if;
end;
$test$;

insert into public.channel_members(channel_id,user_id,role)
values
 ('e5500000-0000-4000-8000-000000000005','a1100000-0000-4000-8000-000000000001','owner'),
 ('f6600000-0000-4000-8000-000000000006','a1100000-0000-4000-8000-000000000001','owner'),
 ('e5500000-0000-4000-8000-000000000005','b2200000-0000-4000-8000-000000000002','admin');

set local role authenticated;
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000002',true);
update public.channels set sign_messages=false where id='e5500000-0000-4000-8000-000000000005';
do $test$
begin
  if (select sign_messages from public.channels where id='e5500000-0000-4000-8000-000000000005') is distinct from false then
    raise exception 'Channel admin could not update the signing preference';
  end if;
end;
$test$;
update public.channels set sign_messages=true where id='e5500000-0000-4000-8000-000000000005';

select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000003',true);
-- Subscribers must not be able to change Channel signing settings.
update public.channels set sign_messages=false where id='e5500000-0000-4000-8000-000000000005';
do $test$
begin
  if (select sign_messages from public.channels where id='e5500000-0000-4000-8000-000000000005') is distinct from true then
    raise exception 'Subscriber unexpectedly changed Channel signing settings';
  end if;
end;
$test$;

-- A subscriber can join a public channel as themselves.
insert into public.channel_members(channel_id,user_id,role)
values ('e5500000-0000-4000-8000-000000000005','c3300000-0000-4000-8000-000000000003','subscriber');

-- A subscriber cannot add another identity or join a private channel.
do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.channel_members(channel_id,user_id,role)
    values ('e5500000-0000-4000-8000-000000000005','d4400000-0000-4000-8000-000000000004','admin');
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Subscriber unexpectedly added another channel member'; end if;

  blocked := false;
  begin
    insert into public.channel_members(channel_id,user_id,role)
    values ('f6600000-0000-4000-8000-000000000006','c3300000-0000-4000-8000-000000000003','subscriber');
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'User unexpectedly joined a private channel'; end if;
end;
$test$;

-- Seed broadcasts as the channel owner, then test visibility as the subscriber.
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000001',true);
insert into public.channel_messages(id,channel_id,author_id,body)
values ('a7700000-0000-4000-8000-000000000007','e5500000-0000-4000-8000-000000000005','a1100000-0000-4000-8000-000000000001','Public broadcast');
insert into public.channel_messages(id,channel_id,author_id,body)
values ('b8800000-0000-4000-8000-000000000008','f6600000-0000-4000-8000-000000000006','a1100000-0000-4000-8000-000000000001','Private broadcast');

select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000003',true);
do $test$
begin
  if not exists (select 1 from public.channels where id='e5500000-0000-4000-8000-000000000005') then
    raise exception 'Public channel was not visible to subscriber';
  end if;
  if exists (select 1 from public.channels where id='f6600000-0000-4000-8000-000000000006') then
    raise exception 'Private channel was visible to an unrelated subscriber';
  end if;
  if not exists (select 1 from public.channel_messages where id='a7700000-0000-4000-8000-000000000007') then
    raise exception 'Public broadcast was not visible to subscriber';
  end if;
  if exists (select 1 from public.channel_messages where id='b8800000-0000-4000-8000-000000000008') then
    raise exception 'Private broadcast was visible to an unrelated subscriber';
  end if;
end;
$test$;

-- Subscribers cannot publish to, edit, or delete broadcasts.
do $test$
declare blocked boolean := false;
begin
  begin
    insert into public.channel_messages(channel_id,author_id,body)
    values ('e5500000-0000-4000-8000-000000000005','c3300000-0000-4000-8000-000000000003','Unauthorized subscriber post');
  exception when insufficient_privilege then blocked := true;
  end;
  if not blocked then raise exception 'Subscriber unexpectedly published a broadcast'; end if;

  update public.channel_messages set body='Unauthorized edit'
  where id='a7700000-0000-4000-8000-000000000007';
  if (select body from public.channel_messages where id='a7700000-0000-4000-8000-000000000007') <> 'Public broadcast' then
    raise exception 'Subscriber unexpectedly edited a broadcast';
  end if;

  delete from public.channel_messages where id='a7700000-0000-4000-8000-000000000007';
  if not exists (select 1 from public.channel_messages where id='a7700000-0000-4000-8000-000000000007') then
    raise exception 'Subscriber unexpectedly deleted a broadcast';
  end if;
end;
$test$;

-- The owner cannot delete or demote the membership that anchors channel ownership.
select set_config('request.jwt.claim.sub','a1100000-0000-4000-8000-000000000001',true);
do $test$
declare blocked boolean := false;
begin
  begin
    delete from public.channel_members
    where channel_id='e5500000-0000-4000-8000-000000000005'
      and user_id='a1100000-0000-4000-8000-000000000001';
  exception when sqlstate 'P0001' then blocked := true;
  end;
  if not blocked then raise exception 'Channel owner unexpectedly deleted owner membership'; end if;
  if not exists (
    select 1 from public.channel_members
    where channel_id='e5500000-0000-4000-8000-000000000005'
      and user_id='a1100000-0000-4000-8000-000000000001' and role='owner'
  ) then raise exception 'Channel owner membership was not preserved'; end if;

  -- RLS may reject the UPDATE by affecting zero rows rather than raising.
  -- Assert the security invariant, not a particular rejection mechanism.
  update public.channel_members set role='subscriber'
  where channel_id='e5500000-0000-4000-8000-000000000005'
    and user_id='a1100000-0000-4000-8000-000000000001';

  if not exists (
    select 1 from public.channel_members
    where channel_id='e5500000-0000-4000-8000-000000000005'
      and user_id='a1100000-0000-4000-8000-000000000001' and role='owner'
  ) then raise exception 'Channel owner membership was demoted'; end if;
end;
$test$;

rollback;
