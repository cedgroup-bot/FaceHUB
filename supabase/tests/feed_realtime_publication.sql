-- Feed Realtime must publish post creation and media attachment changes.
do $$
declare
  table_name text;
begin
  foreach table_name in array array['posts', 'post_media'] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = table_name
    ) then
      raise exception 'public.% is missing from supabase_realtime publication', table_name;
    end if;
  end loop;
end
$$;
