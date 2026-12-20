-- Regressions for the Supabase security/performance advisor findings.
begin;

do $$
declare
  v_index text;
  v_indexes text[] := array[
    'affinity_events_friend_id_idx',
    'affinity_familiarity_friend_id_idx',
    'affinity_requests_sender_id_idx',
    'affinity_slots_friend_id_idx',
    'call_sessions_conversation_id_idx',
    'call_signals_sender_id_idx',
    'page_post_reactions_user_id_idx',
    'post_reposts_user_created_idx',
    'profile_views_viewer_id_idx',
    'story_custom_audience_user_id_idx',
    'story_reactions_user_id_idx',
    'story_replies_user_id_idx',
    'story_views_viewer_id_idx'
  ];
begin
  foreach v_index in array v_indexes loop
    if to_regclass('public.' || v_index) is null then
      raise exception 'Expected foreign-key index % is missing', v_index;
    end if;
  end loop;

  if has_function_privilege('anon', 'public.remove_affinity_slot(uuid)', 'EXECUTE') then
    raise exception 'Anonymous users must not execute remove_affinity_slot';
  end if;
  if not has_function_privilege('authenticated', 'public.remove_affinity_slot(uuid)', 'EXECUTE') then
    raise exception 'Authenticated users must retain remove_affinity_slot access';
  end if;
end;
$$;

rollback;
