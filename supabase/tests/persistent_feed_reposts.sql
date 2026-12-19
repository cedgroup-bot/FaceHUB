-- Contract and authorization checks for durable personal Feed reposts.
begin;

do $$
declare
  v_table regclass := to_regclass('public.post_reposts');
begin
  if v_table is null then
    raise exception 'public.post_reposts was not created';
  end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'post_reposts_personal_unique'
  ) then
    raise exception 'Personal repost uniqueness constraint is missing';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'post_reposts'
      and policyname = 'post_reposts_read_visible' and cmd = 'SELECT'
  ) then
    raise exception 'Repost visibility policy is missing';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'post_reposts'
      and policyname = 'post_reposts_insert_self' and cmd = 'INSERT'
  ) then
    raise exception 'Repost owner insert policy is missing';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'post_reposts'
      and policyname = 'post_reposts_delete_self' and cmd = 'DELETE'
  ) then
    raise exception 'Repost owner delete policy is missing';
  end if;
end;
$$;

rollback;
