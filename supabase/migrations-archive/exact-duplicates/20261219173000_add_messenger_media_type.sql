-- Persist attachment type so Messenger renders video and image messages correctly.
alter table public.messages
  add column if not exists media_type text;

do $migration$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.messages'::regclass
      and conname = 'messages_media_type_check'
  ) then
    alter table public.messages
      add constraint messages_media_type_check
      check (media_type is null or media_type in ('image', 'video'));
  end if;
end;
$migration$;
