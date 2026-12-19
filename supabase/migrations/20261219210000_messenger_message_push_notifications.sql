-- Extend the existing Messenger notification trigger with media-aware message text.
-- The earlier social notification migration already owns the single messages trigger;
-- replacing its function avoids creating a second notification for every message.
begin;

create or replace function private.notify_message_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.notifications(recipient_id, actor_id, kind, entity_type, entity_id, body)
  select cm.user_id,
         new.sender_id,
         'message',
         'conversation',
         new.conversation_id,
         case
           when nullif(btrim(coalesce(new.body, '')), '') is not null
             then left(btrim(new.body), 200)
           when new.media_type = 'video' then 'Sent a video'
           when new.media_type is not null then 'Sent a photo'
           else 'Sent you a message'
         end
  from public.conversation_members cm
  where cm.conversation_id = new.conversation_id
    and cm.user_id <> new.sender_id;

  return new;
end;
$$;

commit;
