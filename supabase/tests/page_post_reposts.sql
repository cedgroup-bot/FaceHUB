begin;

do $$
begin
  if to_regclass('public.page_post_reposts') is null then
    raise exception 'Apply the Page-post repost migration before running this test';
  end if;
end;
$$;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a1000000-0000-4000-8000-000000000011', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'repost-a@example.invalid', '', now(), now(), now()),
  ('b2000000-0000-4000-8000-000000000022', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'repost-b@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.pages (id, created_by, name)
values
  ('c3000000-0000-4000-8000-000000000033', 'a1000000-0000-4000-8000-000000000011', 'Repost source Page'),
  ('d4000000-0000-4000-8000-000000000044', 'b2000000-0000-4000-8000-000000000022', 'Repost target Page')
on conflict (id) do nothing;

insert into public.page_members (page_id, user_id, role)
values
  ('c3000000-0000-4000-8000-000000000033', 'a1000000-0000-4000-8000-000000000011', 'owner'),
  ('d4000000-0000-4000-8000-000000000044', 'b2000000-0000-4000-8000-000000000022', 'admin')
on conflict (page_id, user_id) do nothing;

insert into public.page_posts (id, page_id, author_id, body)
values ('e5000000-0000-4000-8000-000000000055',
        'c3000000-0000-4000-8000-000000000033',
        'a1000000-0000-4000-8000-000000000011',
        'Original Page post for repost tests')
on conflict (id) do nothing;

-- Account B can repost publicly to its personal Feed.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000022', true);

insert into public.page_post_reposts (source_post_id, user_id, caption)
values ('e5000000-0000-4000-8000-000000000055',
        'b2000000-0000-4000-8000-000000000022', 'My own comment');

do $$
begin
  begin
    insert into public.page_post_reposts (source_post_id, user_id)
    values ('e5000000-0000-4000-8000-000000000055',
            'b2000000-0000-4000-8000-000000000022');
    raise exception 'Duplicate personal repost unexpectedly succeeded';
  exception when unique_violation then null;
  end;

  begin
    insert into public.page_post_reposts (source_post_id, user_id)
    values ('e5000000-0000-4000-8000-000000000055',
            'a1000000-0000-4000-8000-000000000011');
    raise exception 'Cross-account repost impersonation unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into public.page_post_reposts (source_post_id, user_id, target_page_id)
    values ('e5000000-0000-4000-8000-000000000055',
            'b2000000-0000-4000-8000-000000000022',
            'c3000000-0000-4000-8000-000000000033');
    raise exception 'Non-admin Page repost unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Account B is an admin of the target Page, so Page-target reposting is allowed.
insert into public.page_post_reposts (source_post_id, user_id, target_page_id, caption)
values ('e5000000-0000-4000-8000-000000000055',
        'b2000000-0000-4000-8000-000000000022',
        'd4000000-0000-4000-8000-000000000044',
        'Shared to the Page');

do $$
begin
  begin
    insert into public.page_post_reposts (source_post_id, user_id, target_page_id)
    values ('e5000000-0000-4000-8000-000000000055',
            'b2000000-0000-4000-8000-000000000022',
            'd4000000-0000-4000-8000-000000000044');
    raise exception 'Duplicate Page repost unexpectedly succeeded';
  exception when unique_violation then null;
  end;
end;
$$;

do $$
declare
  total_rows integer;
begin
  select count(*) into total_rows
  from public.page_post_reposts
  where source_post_id = 'e5000000-0000-4000-8000-000000000055';
  if total_rows <> 2 then
    raise exception 'Expected personal and Page repost rows, got %', total_rows;
  end if;
end;
$$;

-- The aggregate RPC must respect the caller's RLS context and reflect deletes.
do $$
declare
  v_count bigint;
begin
  select repost_count into v_count
  from public.get_page_post_repost_counts(array['e5000000-0000-4000-8000-000000000055'::uuid]);
  if coalesce(v_count, 0) <> 2 then
    raise exception 'Expected SQL repost count 2, got %', v_count;
  end if;
end;
$$;

-- The source Page owner is not allowed to delete another user's personal
-- repost or their repost to a different Page.
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000011', true);
do $$
declare
  affected integer;
begin
  delete from public.page_post_reposts
  where source_post_id = 'e5000000-0000-4000-8000-000000000055';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'Source Page owner deleted another account repost';
  end if;
end;
$$;

-- Restore Account B to prove its own Page repost can be removed.
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000022', true);
delete from public.page_post_reposts
where source_post_id = 'e5000000-0000-4000-8000-000000000055'
  and target_page_id = 'd4000000-0000-4000-8000-000000000044';

do $$
declare
  v_count bigint;
begin
  select repost_count into v_count
  from public.get_page_post_repost_counts(array['e5000000-0000-4000-8000-000000000055'::uuid]);
  if coalesce(v_count, 0) <> 1 then
    raise exception 'Expected repost count 1 after deletion, got %', v_count;
  end if;
end;
$$;

reset role;
rollback;
