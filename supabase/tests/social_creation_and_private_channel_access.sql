-- Regression coverage for cross-session social-name uniqueness and private Channel access.
begin;

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('a9100000-0000-4000-8000-000000000091','authenticated','authenticated','social-owner@example.invalid','',now(),now(),now()),
 ('b9200000-0000-4000-8000-000000000092','authenticated','authenticated','social-member@example.invalid','',now(),now(),now()),
 ('c9300000-0000-4000-8000-000000000093','authenticated','authenticated','social-outsider@example.invalid','',now(),now(),now())
on conflict (id) do nothing;

insert into public.pages(id,created_by,name)
values ('d9400000-0000-4000-8000-000000000094','a9100000-0000-4000-8000-000000000091','Unique Page');

insert into public.channels(id,created_by,name,is_public)
values ('e9500000-0000-4000-8000-000000000095','a9100000-0000-4000-8000-000000000091','Unique Channel',false);

insert into public.channel_members(channel_id,user_id,role)
values
 ('e9500000-0000-4000-8000-000000000095','a9100000-0000-4000-8000-000000000091','owner'),
 ('e9500000-0000-4000-8000-000000000095','b9200000-0000-4000-8000-000000000092','subscriber');

set local role authenticated;
select set_config('request.jwt.claim.sub','a9100000-0000-4000-8000-000000000091',true);

do $test$
declare blocked boolean;
begin
  blocked := false;
  begin
    insert into public.pages(created_by,name)
    values ('a9100000-0000-4000-8000-000000000091','  unique   page  ');
  exception when unique_violation then blocked := true;
  end;
  if not blocked then raise exception 'Same-owner duplicate Page name was accepted'; end if;

  blocked := false;
  begin
    insert into public.channels(created_by,name,is_public)
    values ('a9100000-0000-4000-8000-000000000091','unique   channel',false);
  exception when unique_violation then blocked := true;
  end;
  if not blocked then raise exception 'Same-owner duplicate Channel name was accepted'; end if;

  -- Same-owner duplicate attempts are rejected despite case, edge whitespace, and repeated internal whitespace.
end;
$test$;

select set_config('request.jwt.claim.sub','b9200000-0000-4000-8000-000000000092',true);
insert into public.pages(created_by,name)
values ('b9200000-0000-4000-8000-000000000092','Unique Page');
do $test$
begin
  if not exists (select 1 from public.channels where id='e9500000-0000-4000-8000-000000000095') then
    raise exception 'Invited member could not read their private Channel';
  end if;
  if not exists (
    select 1 from public.channel_members
    where channel_id='e9500000-0000-4000-8000-000000000095'
      and user_id='b9200000-0000-4000-8000-000000000092'
  ) then raise exception 'Private Channel membership fixture missing'; end if;
end;
$test$;

select set_config('request.jwt.claim.sub','c9300000-0000-4000-8000-000000000093',true);
do $test$
begin
  if exists (select 1 from public.channels where id='e9500000-0000-4000-8000-000000000095') then
    raise exception 'Uninvited user could read a private Channel';
  end if;
end;
$test$;

rollback;
