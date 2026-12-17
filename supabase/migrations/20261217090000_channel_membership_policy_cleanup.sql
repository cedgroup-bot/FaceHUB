-- Consolidate overlapping INSERT policies while preserving creator-managed membership
-- and self-join for public channels.
drop policy if exists channel_members_insert_creator on public.channel_members;
drop policy if exists channel_members_join_public on public.channel_members;
create policy channel_members_insert_authorized on public.channel_members
for insert to authenticated
with check (
  exists (
    select 1 from public.channels c
    where c.id = channel_members.channel_id and c.created_by = (select auth.uid())
  )
  or (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.channels c
      where c.id = channel_members.channel_id and c.is_public
    )
  )
);

create index if not exists channel_poll_votes_user_idx
  on public.channel_poll_votes(user_id);
create index if not exists page_followers_user_idx
  on public.page_followers(user_id);
