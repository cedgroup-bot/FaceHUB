-- Permit a conversation member to access only media attached to messages in that conversation.
create policy facehub_media_read_conversation_messages on storage.objects
for select to authenticated
using (
  bucket_id = 'facehub-media'
  and exists (
    select 1 from public.messages m
    where m.media_path = storage.objects.name
      and (select private.is_conversation_member(m.conversation_id))
  )
);
