-- Verify that browser roles cannot access or mutate the server-managed Firebase UID.
-- Run only against the disposable local Supabase database after all migrations.
do $test$
begin
  if has_table_privilege('anon', 'public.profiles', 'SELECT')
     or has_table_privilege('anon', 'public.profiles', 'INSERT')
     or has_table_privilege('anon', 'public.profiles', 'UPDATE')
     or has_table_privilege('anon', 'public.profiles', 'DELETE') then
    raise exception 'anon retains table-level privileges on profiles';
  end if;

  if has_table_privilege('authenticated', 'public.profiles', 'SELECT')
     or has_table_privilege('authenticated', 'public.profiles', 'INSERT')
     or has_table_privilege('authenticated', 'public.profiles', 'UPDATE')
     or has_table_privilege('authenticated', 'public.profiles', 'DELETE') then
    raise exception 'authenticated retains broad table-level privileges on profiles';
  end if;

  if has_column_privilege('authenticated', 'public.profiles', 'firebase_uid', 'SELECT')
     or has_column_privilege('authenticated', 'public.profiles', 'firebase_uid', 'INSERT')
     or has_column_privilege('authenticated', 'public.profiles', 'firebase_uid', 'UPDATE') then
    raise exception 'authenticated can access or mutate profiles.firebase_uid';
  end if;

  if has_column_privilege('authenticated', 'public.profiles', 'id', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'created_at', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'updated_at', 'UPDATE') then
    raise exception 'authenticated can mutate protected profile identity/timestamps';
  end if;

  if not has_column_privilege('authenticated', 'public.profiles', 'display_name', 'SELECT')
     or not has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE')
     or not has_column_privilege('authenticated', 'public.profiles', 'id', 'INSERT')
     or not has_column_privilege('authenticated', 'public.profiles', 'display_name', 'INSERT') then
    raise exception 'authenticated profile privileges required by the app are missing';
  end if;

  if not has_column_privilege('service_role', 'public.profiles', 'firebase_uid', 'SELECT')
     or not has_column_privilege('service_role', 'public.profiles', 'firebase_uid', 'UPDATE') then
    raise exception 'service_role lost Firebase identity access';
  end if;
end;
$test$;
