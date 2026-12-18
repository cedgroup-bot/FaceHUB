-- Story helper functions must not remain exposed as public RPC endpoints.
begin;

do $test$
begin
  if to_regprocedure('public.can_view_story(uuid)') is not null then
    raise exception 'Public can_view_story RPC must be removed';
  end if;
  if to_regprocedure('public.is_story_owner(uuid)') is not null then
    raise exception 'Public is_story_owner RPC must be removed';
  end if;
  if to_regprocedure('private.can_view_story(uuid)') is null then
    raise exception 'Private can_view_story helper is missing';
  end if;
  if to_regprocedure('private.is_story_owner(uuid)') is null then
    raise exception 'Private is_story_owner helper is missing';
  end if;
  if not has_schema_privilege('authenticated', 'private', 'USAGE') then
    raise exception 'Authenticated role needs private schema usage for RLS';
  end if;
  if not has_function_privilege('authenticated', 'private.can_view_story(uuid)', 'EXECUTE') then
    raise exception 'Authenticated role needs can_view_story for RLS';
  end if;
  if has_function_privilege('anon', 'private.can_view_story(uuid)', 'EXECUTE') then
    raise exception 'Anonymous role must not execute Story helper';
  end if;
  if has_function_privilege('authenticated', 'public.can_view_story(uuid)', 'EXECUTE') then
    raise exception 'Authenticated role must not execute public Story RPC';
  end if;
end;
$test$;

do $test$
declare policy_count integer;
begin
  select count(*) into policy_count
  from pg_policies
  where (schemaname = 'public' and tablename in
    ('stories','story_custom_audience','story_reactions','story_replies','story_views'))
    and (coalesce(qual,'') like '%can_view_story%'
      or coalesce(qual,'') like '%is_story_owner%'
      or coalesce(with_check,'') like '%can_view_story%'
      or coalesce(with_check,'') like '%is_story_owner%')
    and (coalesce(qual,'') not like '%private.can_view_story%'
      or coalesce(qual,'') not like '%private.is_story_owner%'
      or coalesce(with_check,'') not like '%private.can_view_story%'
      or coalesce(with_check,'') not like '%private.is_story_owner%');
  if policy_count <> 0 then
    raise exception 'A Story RLS policy still references a public helper';
  end if;
end;
$test$;

rollback;