begin;

do $$
begin
  if to_regclass('public.page_media_cleanup_jobs') is null then
    raise exception 'Apply the Page media cleanup queue migration before running this test';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'page_media_cleanup_jobs'
      and column_name = 'next_attempt_at'
      and is_nullable = 'NO'
  ) then
    raise exception 'Cleanup jobs must have a non-null retry schedule';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'page_media_cleanup_jobs'
      and column_name = 'claim_token'
      and is_nullable = 'YES'
  ) then
    raise exception 'Cleanup jobs must store unique claim fencing tokens';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.page_media_cleanup_jobs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%dead%'
  ) then
    raise exception 'Cleanup jobs must support the exhausted dead-letter state';
  end if;
end;
$$;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a1000000-0000-4000-8000-000000000011', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'cleanup-owner@example.invalid', '', now(), now(), now()),
  ('b2000000-0000-4000-8000-000000000022', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'cleanup-admin@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.pages (id, created_by, name)
values ('c3000000-0000-4000-8000-000000000033',
        'a1000000-0000-4000-8000-000000000011',
        'Cleanup queue test Page')
on conflict (id) do nothing;

insert into public.page_members (page_id, user_id, role)
values
  ('c3000000-0000-4000-8000-000000000033',
   'a1000000-0000-4000-8000-000000000011', 'owner'),
  ('c3000000-0000-4000-8000-000000000033',
   'b2000000-0000-4000-8000-000000000022', 'admin')
on conflict (page_id, user_id) do nothing;

insert into storage.objects (bucket_id, name)
select
  'facehub-media',
  'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/queued-delete.jpg'
where not exists (
  select 1
  from storage.objects
  where bucket_id = 'facehub-media'
    and name = 'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/queued-delete.jpg'
);

insert into public.page_posts (
  id, page_id, author_id, body, media_path, media_type
) values (
  'd4000000-0000-4000-8000-000000000044',
  'c3000000-0000-4000-8000-000000000033',
  'a1000000-0000-4000-8000-000000000011',
  'Post whose media cleanup must be queued',
  'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/queued-delete.jpg',
  'image'
)
on conflict (id) do nothing;

-- A Page admin who did not upload the media deletes the post.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000022', true);

delete from public.page_posts
where id = 'd4000000-0000-4000-8000-000000000044';

do $$
begin
  begin
    perform count(*) from public.page_media_cleanup_jobs;
    raise exception 'Authenticated clients unexpectedly read the private cleanup queue';
  exception when insufficient_privilege then
    null;
  end;

  begin
    perform public.facehub_enqueue_page_media_cleanup(
      'c3000000-0000-4000-8000-000000000033',
      'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/not-my-file.jpg'
    );
    raise exception 'Cross-account media path unexpectedly entered the cleanup queue';
  exception when others then
    if sqlerrm = 'Cross-account media path unexpectedly entered the cleanup queue' then
      raise;
    end if;
  end;
end;
$$;

reset role;

do $$
declare
  queued_count integer;
  queued_requester uuid;
  queued_path text;
begin
  select count(*) into queued_count
  from public.page_media_cleanup_jobs
  where storage_path = 'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/queued-delete.jpg';

  select requested_by, storage_path into queued_requester, queued_path
  from public.page_media_cleanup_jobs
  where storage_path = 'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/queued-delete.jpg'
  limit 1;

  if queued_count <> 1 then
    raise exception 'Expected exactly one durable cleanup job; got %', queued_count;
  end if;
  if queued_requester <> 'b2000000-0000-4000-8000-000000000022' then
    raise exception 'Cleanup job must be scoped to the authenticated deleting admin';
  end if;
  if queued_path is null then
    raise exception 'Cleanup job lost its storage path';
  end if;
end;
$$;

-- The uploader can enqueue a failed-upload orphan, but cannot enqueue another
-- account's storage object.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000011', true);

select public.facehub_enqueue_page_media_cleanup(
  'c3000000-0000-4000-8000-000000000033',
  'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/failed-insert.jpg'
);

reset role;

-- Simulate an exhausted job. Re-enqueueing the same owned path must reset
-- the retry budget, while completed jobs remain completed.
update public.page_media_cleanup_jobs
set status = 'dead', attempts = 5, last_error = 'simulated exhausted job'
where storage_path = 'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/failed-insert.jpg';

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000011', true);
select public.facehub_enqueue_page_media_cleanup(
  'c3000000-0000-4000-8000-000000000033',
  'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/failed-insert.jpg'
);
reset role;

do $$
begin
  if not exists (
    select 1 from public.page_media_cleanup_jobs
    where storage_path = 'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/failed-insert.jpg'
      and status = 'pending'
      and attempts = 0
      and claimed_at is null
      and last_error is null
  ) then
    raise exception 'Re-enqueueing an exhausted job must reset its retry budget';
  end if;
end;
$$;


-- A recovered claim must fence out the worker that originally owned it.
do $cleanup_fence$
declare
  job uuid;
  stale_claim timestamptz := now() - interval '10 minutes';
  new_claim timestamptz := now();
  stale_token uuid := gen_random_uuid();
  new_token uuid := gen_random_uuid();
  affected integer;
begin
  select id into job
  from public.page_media_cleanup_jobs
  where storage_path = 'a1000000-0000-4000-8000-000000000011/pages/c3000000-0000-4000-8000-000000000033/failed-insert.jpg';

  update public.page_media_cleanup_jobs
  set status = 'processing', claimed_at = stale_claim, claim_token = stale_token, attempts = 1
  where id = job;

  -- Crash recovery requeues the expired claim.
  update public.page_media_cleanup_jobs
  set status = 'pending', claimed_at = null, claim_token = null, next_attempt_at = now()
  where id = job and status = 'processing' and claim_token = stale_token;

  -- A delayed old worker must not complete the recovered job.
  update public.page_media_cleanup_jobs
  set status = 'complete', claimed_at = null, completed_at = now()
  where id = job and status = 'processing' and claim_token = stale_token;
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'Stale worker unexpectedly completed a recovered job';
  end if;

  -- A newer worker may claim and complete it using its own claim timestamp.
  update public.page_media_cleanup_jobs
  set status = 'processing', claimed_at = new_claim, claim_token = new_token, attempts = 2
  where id = job and status = 'pending';
  update public.page_media_cleanup_jobs
  set status = 'complete', claimed_at = null, completed_at = now()
  where id = job and status = 'processing' and claim_token = new_token;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'Current claim owner could not complete its job';
  end if;
end;
$cleanup_fence$;

rollback;
