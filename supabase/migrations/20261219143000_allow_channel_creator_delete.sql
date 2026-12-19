-- Allow Channel creators to permanently delete their own Channel.
-- RLS restricts deletion to the authenticated creator; child records cascade by FK.
drop policy if exists channels_delete_creator on public.channels;
create policy channels_delete_creator
on public.channels for delete to authenticated
using (created_by = (select auth.uid()));
