-- Deliver Feed post and media changes to active authenticated clients.
-- Realtime payloads are treated as invalidation signals by the client; the
-- subsequent loadFeed query remains subject to the caller's RLS policies.
do $$
declare
  table_name text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise exception 'Required Supabase publication supabase_realtime does not exist';
  end if;

  foreach table_name in array array['posts', 'post_media'] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end
$$;
