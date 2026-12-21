-- Restrict the global Messenger online-presence topic to signed-in users.
-- Realtime validates these policies when a private Presence channel is joined.
drop policy if exists "FaceHUB users can read Messenger presence" on realtime.messages;
create policy "FaceHUB users can read Messenger presence"
on realtime.messages
for select
to authenticated
using (
  realtime.messages.extension = 'presence'
  and realtime.topic() = 'facehub:messenger:presence'
  and (select auth.uid()) is not null
  and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
);

drop policy if exists "FaceHUB users can publish Messenger presence" on realtime.messages;
create policy "FaceHUB users can publish Messenger presence"
on realtime.messages
for insert
to authenticated
with check (
  realtime.messages.extension = 'presence'
  and realtime.topic() = 'facehub:messenger:presence'
  and (select auth.uid()) is not null
  and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
  and realtime.messages.payload ->> 'user_id' = (select auth.uid())::text
);