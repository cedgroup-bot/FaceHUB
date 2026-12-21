-- Cover foreign-key columns used in joins, deletes, and RLS checks.
create index if not exists bookmarks_post_idx on public.bookmarks(post_id);
create index if not exists channel_members_user_idx on public.channel_members(user_id);
create index if not exists channel_messages_author_idx on public.channel_messages(author_id);
create index if not exists channels_created_by_idx on public.channels(created_by);
create index if not exists comments_author_idx on public.comments(author_id);
create index if not exists conversations_created_by_idx on public.conversations(created_by);
create index if not exists messages_sender_idx on public.messages(sender_id);
create index if not exists notifications_actor_idx on public.notifications(actor_id);
create index if not exists page_members_user_idx on public.page_members(user_id);
create index if not exists page_posts_author_idx on public.page_posts(author_id);
create index if not exists pages_created_by_idx on public.pages(created_by);
create index if not exists post_media_owner_idx on public.post_media(owner_id);
create index if not exists post_reactions_user_idx on public.post_reactions(user_id);
create index if not exists stories_user_idx on public.stories(user_id);
