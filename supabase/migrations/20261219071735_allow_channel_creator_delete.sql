drop policy if exists channels_delete_creator on public.channels;
create policy channels_delete_creator
on public.channels for delete to authenticated
using (created_by = (select auth.uid()));