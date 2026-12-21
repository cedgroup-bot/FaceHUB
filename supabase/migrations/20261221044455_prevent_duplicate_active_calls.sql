-- Ensure concurrent call-start requests cannot create multiple active calls
-- for the same direct conversation.
create unique index if not exists call_sessions_one_active_per_conversation_uidx
  on public.call_sessions (conversation_id)
  where status in ('ringing', 'accepted');