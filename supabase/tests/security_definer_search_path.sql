-- Ensure public SECURITY DEFINER RPCs cannot resolve attacker-controlled objects.
begin;

do $$
declare
  v_signature text;
  v_oid oid;
  v_config text[];
  v_functions text[] := array[
    'public.add_affinity_points(uuid,text,uuid)',
    'public.facehub_enqueue_page_media_cleanup(uuid,text)',
    'public.facehub_is_page_admin(uuid)',
    'public.facehub_manage_page_admin(uuid,uuid,text)',
    'public.remove_affinity_slot(uuid)',
    'public.respond_affinity_request(uuid,boolean)',
    'public.send_affinity_request(uuid,text)'
  ];
begin
  foreach v_signature in array v_functions loop
    v_oid := to_regprocedure(v_signature);
    if v_oid is null then
      raise exception 'Expected SECURITY DEFINER function % is missing', v_signature;
    end if;
    select proconfig into v_config from pg_proc where oid = v_oid;
    if not coalesce(v_config @> array['search_path=""'], false) then
      raise exception 'Function % must use an empty search_path; found %', v_signature, v_config;
    end if;
    if has_function_privilege('anon', v_oid, 'EXECUTE') then
      raise exception 'Anonymous role must not execute %', v_signature;
    end if;
    if not has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Authenticated role lost EXECUTE on %', v_signature;
    end if;
  end loop;
end;
$$;

rollback;
