-- Reconstructed migration equivalent from the live production schema.
-- This is NOT the original historical SQL source; the deployed object was
-- verified as a unique partial index for ringing/accepted calls per conversation.
-- The matching version is already recorded in production migration history.
create unique index if not exists call_sessions_one_active_per_conversation_uidx
  on public.call_sessions (conversation_id)
  where status in ('ringing', 'accepted');
