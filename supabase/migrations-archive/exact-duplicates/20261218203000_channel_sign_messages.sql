-- Persist the Channel signing preference used by the Telegram-style broadcast UI.
-- Existing Channels retain signed broadcasts by default.
alter table public.channels
  add column if not exists sign_messages boolean not null default true;
