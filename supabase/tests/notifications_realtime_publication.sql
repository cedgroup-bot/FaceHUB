-- The notifications table must be part of Supabase Realtime publication.
do $test$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'notifications'
  ) then
    raise exception 'notifications is missing from supabase_realtime publication';
  end if;
end;
$test$;
