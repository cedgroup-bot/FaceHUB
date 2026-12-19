-- Page post edits return updated_at to the client; persist it on every edit.
alter table public.page_posts
  add column if not exists updated_at timestamptz not null default now();

create or replace function public.facehub_touch_page_post_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists facehub_page_posts_touch_updated_at on public.page_posts;
create trigger facehub_page_posts_touch_updated_at
before update on public.page_posts
for each row
execute function public.facehub_touch_page_post_updated_at();
