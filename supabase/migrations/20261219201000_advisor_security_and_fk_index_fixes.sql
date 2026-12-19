-- Close the anonymous execution gap and add indexes for uncovered foreign keys.
begin;

revoke all on function public.remove_affinity_slot(uuid) from public, anon;
grant execute on function public.remove_affinity_slot(uuid) to authenticated;

create index if not exists affinity_events_friend_id_idx on public.affinity_events(friend_id);
create index if not exists affinity_familiarity_friend_id_idx on public.affinity_familiarity(friend_id);
create index if not exists affinity_requests_sender_id_idx on public.affinity_requests(sender_id);
create index if not exists affinity_slots_friend_id_idx on public.affinity_slots(friend_id);
create index if not exists call_sessions_conversation_id_idx on public.call_sessions(conversation_id);
create index if not exists call_signals_sender_id_idx on public.call_signals(sender_id);
create index if not exists page_post_reactions_user_id_idx on public.page_post_reactions(user_id);
create index if not exists profile_views_viewer_id_idx on public.profile_views(viewer_id);
create index if not exists story_custom_audience_user_id_idx on public.story_custom_audience(user_id);
create index if not exists story_reactions_user_id_idx on public.story_reactions(user_id);
create index if not exists story_replies_user_id_idx on public.story_replies(user_id);
create index if not exists story_views_viewer_id_idx on public.story_views(viewer_id);

commit;
