-- Speed up owner-scoped repost lookups and FK checks when a user is deleted.
-- The existing unique (source_post_id, user_id) index does not cover user_id
-- as its leading column.
create index if not exists post_reposts_user_created_idx
  on public.post_reposts (user_id, created_at desc);
