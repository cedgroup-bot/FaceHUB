-- Persist channel-level signing preference used by the Telegram-style channel UI.
alter table public.channels
  add column if not exists sign_messages boolean not null default true;
