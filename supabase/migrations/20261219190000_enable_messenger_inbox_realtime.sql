-- Publish membership changes so a recipient's inbox discovers new conversations.
-- Message changes are already published; RLS remains the authorization boundary.
do $migration$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'conversation_members'
     ) then
    alter publication supabase_realtime add table public.conversation_members;
  end if;
end;
$migration$;
