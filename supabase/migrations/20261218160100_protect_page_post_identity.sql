-- Keep Page post identity immutable after creation.
-- Page admins may edit content and pin state, but must not rewrite the
-- original publishing account or move a post to another Page.
create or replace function public.facehub_guard_page_post_identity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $facehub$
begin
  if new.page_id is distinct from old.page_id
     or new.author_id is distinct from old.author_id then
    raise insufficient_privilege
      using message = 'Page post Page and author identity cannot be changed';
  end if;
  return new;
end;
$facehub$;

drop trigger if exists page_posts_identity_immutable on public.page_posts;
create trigger page_posts_identity_immutable
before update of page_id, author_id on public.page_posts
for each row execute function public.facehub_guard_page_post_identity();
