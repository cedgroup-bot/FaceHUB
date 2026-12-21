-- SQL-side Page repost counts. Keep aggregation inside PostgreSQL and under caller RLS.
begin;

create or replace function public.get_page_post_repost_counts(p_post_ids uuid[])
returns table (
  post_id uuid,
  repost_count bigint
)
language sql
stable
security invoker
set search_path = pg_catalog, public
as $facehub$
  select r.source_post_id, count(*)::bigint
  from public.page_post_reposts r
  where r.source_post_id = any(coalesce(p_post_ids, '{}'::uuid[]))
  group by r.source_post_id;
$facehub$;

revoke all on function public.get_page_post_repost_counts(uuid[]) from public, anon;
grant execute on function public.get_page_post_repost_counts(uuid[]) to authenticated;

commit;
