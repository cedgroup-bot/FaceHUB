-- Push device tokens are private server-managed credentials.
do $test$
declare
  privilege_name text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.push_devices'::regclass) then
    raise exception 'push_devices must have row-level security enabled';
  end if;

  foreach privilege_name in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
    if has_table_privilege('anon', 'public.push_devices', privilege_name) then
      raise exception 'anon unexpectedly has % on push_devices', privilege_name;
    end if;
    if has_table_privilege('authenticated', 'public.push_devices', privilege_name) then
      raise exception 'authenticated unexpectedly has direct % on push_devices', privilege_name;
    end if;
  end loop;

  if not has_table_privilege('service_role', 'public.push_devices', 'SELECT')
     or not has_table_privilege('service_role', 'public.push_devices', 'DELETE') then
    raise exception 'service_role must retain read/delete access for the FCM sender';
  end if;

  if not has_function_privilege('authenticated', 'public.register_push_device(text,text)', 'EXECUTE') then
    raise exception 'authenticated must be able to register its own push token through the RPC';
  end if;
  if not has_function_privilege('authenticated', 'public.unregister_push_device(text)', 'EXECUTE') then
    raise exception 'authenticated must be able to unregister its own push token through the RPC';
  end if;
  if has_function_privilege('anon', 'public.register_push_device(text,text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.unregister_push_device(text)', 'EXECUTE') then
    raise exception 'anon must not execute push-device management RPCs';
  end if;
end;
$test$;
