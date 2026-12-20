-- Publish Feed post and media changes to authenticated Realtime subscribers.
-- Clients use these events only to invalidate their Feed and then re-query under RLS.
do $$
declare
  table_name text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise exception 'Required Supabase publication supabase_realtime does not exist';
  end if;

  foreach table_name in array array['posts', 'post_media'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end
$$;
