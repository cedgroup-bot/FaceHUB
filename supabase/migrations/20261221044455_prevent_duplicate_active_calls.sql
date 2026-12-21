-- Permit at most one ringing or accepted call per conversation.
-- The partial unique index is the final concurrency guard for call creation.
create unique index if not exists call_sessions_one_active_per_conversation_uidx
  on public.call_sessions (conversation_id)
  where status in ('ringing', 'accepted');
