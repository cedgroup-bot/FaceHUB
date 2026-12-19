begin;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a1000000-0000-4000-8000-000000000071', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'feed-repost-a@example.invalid', '', now(), now(), now()),
  ('b2000000-0000-4000-8000-000000000072', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'feed-repost-b@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.posts (id, author_id, body, visibility)
values
  ('c3000000-0000-4000-8000-000000000073',
   'a1000000-0000-4000-8000-000000000071',
   'Public source post for durable repost test', 'public'),
  ('d4000000-0000-4000-8000-000000000074',
   'a1000000-0000-4000-8000-000000000071',
   'Private source post must not be repostable by another account', 'private')
on conflict (id) do nothing;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000072', true);

-- A second account can repost a public post and can read its own durable row.
insert into public.post_reposts (source_post_id, user_id, caption)
values ('c3000000-0000-4000-8000-000000000073',
        'b2000000-0000-4000-8000-000000000072',
        'My persistent repost');

do $$
declare
  v_count integer;
begin
  select count(*) into v_count
  from public.post_reposts
  where source_post_id = 'c3000000-0000-4000-8000-000000000073'
    and user_id = auth.uid();
  if v_count <> 1 then
    raise exception 'Expected account B to read its own durable repost, got %', v_count;
  end if;

  begin
    insert into public.post_reposts (source_post_id, user_id)
    values ('c3000000-0000-4000-8000-000000000073',
            'b2000000-0000-4000-8000-000000000072');
    raise exception 'Duplicate personal repost unexpectedly succeeded';
  exception when unique_violation then null;
  end;

  begin
    insert into public.post_reposts (source_post_id, user_id)
    values ('c3000000-0000-4000-8000-000000000073',
            'a1000000-0000-4000-8000-000000000071');
    raise exception 'Account B unexpectedly impersonated account A';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into public.post_reposts (source_post_id, user_id)
    values ('d4000000-0000-4000-8000-000000000074',
            'b2000000-0000-4000-8000-000000000072');
    raise exception 'Account B unexpectedly reposted a private post owned by A';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- The source author can see a public repost but cannot delete another
-- account's repost. Ownership of the source post is not repost ownership.
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000071', true);
do $$
declare
  v_count integer;
  v_deleted integer;
begin
  select count(*) into v_count
  from public.post_reposts
  where source_post_id = 'c3000000-0000-4000-8000-000000000073';
  if v_count <> 1 then
    raise exception 'Source author should be able to read the public repost, got %', v_count;
  end if;

  delete from public.post_reposts
  where source_post_id = 'c3000000-0000-4000-8000-000000000073';
  get diagnostics v_deleted = row_count;
  if v_deleted <> 0 then
    raise exception 'Source author deleted another account repost';
  end if;
end;
$$;

-- The repost owner can remove their own row.
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000072', true);
delete from public.post_reposts
where source_post_id = 'c3000000-0000-4000-8000-000000000073'
  and user_id = auth.uid();

do $$
declare
  v_count integer;
begin
  select count(*) into v_count
  from public.post_reposts
  where source_post_id = 'c3000000-0000-4000-8000-000000000073';
  if v_count <> 0 then
    raise exception 'Account B could not remove its own repost';
  end if;
end;
$$;

reset role;
rollback;
