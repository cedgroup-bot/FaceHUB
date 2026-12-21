-- Durable, user-scoped queue for Page media cleanup.
begin;

create table if not exists public.page_media_cleanup_jobs (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null,
  storage_path text not null unique,
  requested_by uuid not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'complete', 'dead')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  claim_token uuid,
  completed_at timestamptz
);

create index if not exists page_media_cleanup_pending_idx
  on public.page_media_cleanup_jobs(requested_by, created_at)
  where status in ('pending', 'processing');

alter table public.page_media_cleanup_jobs enable row level security;
revoke all on public.page_media_cleanup_jobs from public, anon, authenticated;
grant all on public.page_media_cleanup_jobs to service_role;

create or replace function private.facehub_enqueue_deleted_page_post_media()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $facehub$
begin
  if old.media_path is not null and length(old.media_path) > 0 then
    insert into public.page_media_cleanup_jobs (
      page_id, storage_path, requested_by
    ) values (
      old.page_id, old.media_path, coalesce(auth.uid(), old.author_id)
    )
    on conflict (storage_path) do nothing;
  end if;
  return old;
end;
$facehub$;

revoke all on function private.facehub_enqueue_deleted_page_post_media()
  from public, anon, authenticated;

drop trigger if exists facehub_queue_deleted_page_post_media on public.page_posts;
create trigger facehub_queue_deleted_page_post_media
  after delete on public.page_posts
  for each row execute function private.facehub_enqueue_deleted_page_post_media();

-- A failed upload insert can also leave a file with no page_posts row.
-- Only the authenticated owner of the uploaded object may enqueue this path.
create or replace function public.facehub_enqueue_page_media_cleanup(
  p_page_id uuid,
  p_storage_path text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $facehub$
declare
  requester uuid := auth.uid();
  expected_prefix text;
  job_id uuid;
begin
  if requester is null then
    raise exception 'Authentication is required';
  end if;
  if p_page_id is null or p_storage_path is null or length(p_storage_path) > 1024 then
    raise exception 'Invalid Page media cleanup request';
  end if;

  expected_prefix := requester::text || '/pages/' || p_page_id::text || '/';
  if left(p_storage_path, length(expected_prefix)) <> expected_prefix
     or p_storage_path like '%..%' then
    raise exception 'You may only enqueue your own uploaded Page media';
  end if;

  insert into public.page_media_cleanup_jobs (
    page_id, storage_path, requested_by
  ) values (p_page_id, p_storage_path, requester)
  on conflict (storage_path) do update
    set status = case
      when page_media_cleanup_jobs.status = 'complete' then 'complete'
      else 'pending'
    end,
    attempts = case
      when page_media_cleanup_jobs.status = 'complete' then page_media_cleanup_jobs.attempts
      else 0
    end,
    claimed_at = null,
    next_attempt_at = case
      when page_media_cleanup_jobs.status = 'complete' then page_media_cleanup_jobs.next_attempt_at
      else now()
    end,
    last_error = case
      when page_media_cleanup_jobs.status = 'complete' then page_media_cleanup_jobs.last_error
      else null
    end
  returning id into job_id;

  return job_id;
end;
$facehub$;

revoke all on function public.facehub_enqueue_page_media_cleanup(uuid, text)
  from public, anon;
grant execute on function public.facehub_enqueue_page_media_cleanup(uuid, text)
  to authenticated;

commit;
