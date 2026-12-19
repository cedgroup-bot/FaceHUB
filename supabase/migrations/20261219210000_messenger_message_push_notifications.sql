-- Create one recipient-scoped notification for each Messenger message.
-- The existing notification INSERT trigger then dispatches FCM to each recipient device.
begin;

create or replace function private.notify_messenger_message_push_event()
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

drop trigger if exists facehub_notify_messenger_message_push on public.messages;
create trigger facehub_notify_messenger_message_push
after insert on public.messages
for each row execute function private.notify_messenger_message_push_event();

commit;
