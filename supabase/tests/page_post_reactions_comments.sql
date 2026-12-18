-- Isolated integration tests for Page post reactions and comments.
-- Run only against a disposable Supabase local/test database after applying all migrations:
--   supabase db reset
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/page_post_reactions_comments.sql
-- This file creates temporary test identities and rolls every change back.
begin;

do $$
begin
  if to_regclass('public.page_post_reactions') is null
     or to_regclass('public.page_post_comments') is null then
    raise exception 'Apply the Page engagement migration before running this test';
  end if;
end;
$$;

insert into auth.users (
  id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values
  ('a1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'page-engagement-a@example.invalid', '', now(), now(), now()),
  ('b2000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'page-engagement-b@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;

insert into public.pages (id, created_by, name)
values ('c3000000-0000-4000-8000-000000000003',
        'a1000000-0000-4000-8000-000000000001', 'Engagement test page');

insert into public.page_members (page_id, user_id, role)
values ('c3000000-0000-4000-8000-000000000003',
        'a1000000-0000-4000-8000-000000000001', 'owner');

insert into public.page_posts (id, page_id, author_id, body)
values
  ('d4000000-0000-4000-8000-000000000004',
   'c3000000-0000-4000-8000-000000000003',
   'a1000000-0000-4000-8000-000000000001', 'First test post'),
  ('e5000000-0000-4000-8000-000000000005',
   'c3000000-0000-4000-8000-000000000003',
   'a1000000-0000-4000-8000-000000000001', 'Second test post');

-- Account A: reaction insert, toggle-off, reaction switch and own comment.
set local role authenticated;
select set_config('request.jwt.claim.sub',
  'a1000000-0000-4000-8000-000000000001', true);

do $$
declare
  toggled boolean;
  actual text;
  summary_row record;
begin
  toggled := public.set_page_post_reaction(
    'd4000000-0000-4000-8000-000000000004', 'like');
  if toggled is distinct from true then
    raise exception 'Expected first reaction call to create a reaction';
  end if;

  toggled := public.set_page_post_reaction(
    'd4000000-0000-4000-8000-000000000004', 'like');
  if toggled is distinct from false then
    raise exception 'Expected same reaction to toggle off';
  end if;

  perform public.set_page_post_reaction(
    'd4000000-0000-4000-8000-000000000004', 'love');
  select reaction into actual
    from public.page_post_reactions
    where post_id = 'd4000000-0000-4000-8000-000000000004'
      and user_id = auth.uid();
  if actual is distinct from 'love' then
    raise exception 'Expected reaction switch to love, got %', actual;
  end if;

  begin
    perform public.set_page_post_reaction(
      'd4000000-0000-4000-8000-000000000004', null);
    raise exception 'Expected NULL reaction to be rejected';
  exception when sqlstate '22023' then
    null;
  end;

  perform public.add_page_post_comment(
    'd4000000-0000-4000-8000-000000000004', 'Comment by account A');

  select * into summary_row
    from public.get_page_post_engagement_summary(
      array['d4000000-0000-4000-8000-000000000004'::uuid]);
  if summary_row.reaction_count <> 1
     or summary_row.comment_count <> 1
     or summary_row.my_reaction is distinct from 'love' then
    raise exception 'Unexpected engagement summary: reactions %, comments %, my reaction %',
      summary_row.reaction_count, summary_row.comment_count, summary_row.my_reaction;
  end if;
end;
$$;

-- Direct writes cannot impersonate another account; immutable reaction identity
-- cannot be reassigned even by its owner.
do $$
begin
  begin
    insert into public.page_post_reactions(post_id, user_id, reaction)
    values ('d4000000-0000-4000-8000-000000000004',
            'b2000000-0000-4000-8000-000000000002', 'like');
    raise exception 'Expected cross-account reaction insert to be rejected';
  exception when insufficient_privilege then
    null;
  end;

  begin
    update public.page_post_reactions
      set post_id = 'e5000000-0000-4000-8000-000000000005'
      where post_id = 'd4000000-0000-4000-8000-000000000004'
        and user_id = auth.uid();
    raise exception 'Expected reaction identity update to be rejected';
  exception when sqlstate '22023' then
    null;
  end;

  begin
    perform public.add_page_post_comment(
      'd4000000-0000-4000-8000-000000000004', '   ');
    raise exception 'Expected blank comment to be rejected';
  exception when sqlstate '22023' then
    null;
  end;
end;
$$;

-- Account A may edit its own comment, but cannot change its identity fields.
do $$
declare
  comment_id uuid;
  changed_at timestamptz;
begin
  select id into comment_id from public.page_post_comments
    where author_id = auth.uid() limit 1;
  update public.page_post_comments set body = 'Edited by account A'
    where id = comment_id;
  select updated_at into changed_at from public.page_post_comments
    where id = comment_id;
  if changed_at is null then
    raise exception 'Comment updated_at must be populated';
  end if;
  begin
    update public.page_post_comments set author_id =
      'b2000000-0000-4000-8000-000000000002' where id = comment_id;
    raise exception 'Expected comment author identity change to be rejected';
  exception when sqlstate '22023' then
    null;
  end;
end;
$$;

-- Account B is initially a non-member: it may read engagement, but cannot edit or
-- delete A's comment, nor create a comment attributed to A.
select set_config('request.jwt.claim.sub',
  'b2000000-0000-4000-8000-000000000002', true);

do $$
declare
  comment_id uuid;
  comment_body text;
  affected integer;
begin
  select id into comment_id
    from public.page_post_comments
    where author_id = 'a1000000-0000-4000-8000-000000000001'
    limit 1;

  update public.page_post_comments
    set body = 'Unauthorized edit'
    where id = comment_id;
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'Non-author account updated another user comment';
  end if;

  delete from public.page_post_comments where id = comment_id;
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'Non-member account deleted another user comment';
  end if;

  begin
    insert into public.page_post_comments(post_id, author_id, body)
    values ('d4000000-0000-4000-8000-000000000004',
            'a1000000-0000-4000-8000-000000000001', 'Impersonated comment');
    raise exception 'Expected cross-account comment insert to be rejected';
  exception when insufficient_privilege then
    null;
  end;

  select body into comment_body
    from public.page_post_comments where id = comment_id;
  if comment_body is distinct from 'Edited by account A' then
    raise exception 'Original comment was changed by non-author';
  end if;
end;
$$;

-- A Page admin can moderate comments, but still cannot impersonate the author.
reset role;
insert into public.page_members (page_id, user_id, role)
values ('c3000000-0000-4000-8000-000000000003',
        'b2000000-0000-4000-8000-000000000002', 'admin');
set local role authenticated;
select set_config('request.jwt.claim.sub',
  'b2000000-0000-4000-8000-000000000002', true);

do $$
declare
  comment_id uuid;
  affected integer;
begin
  select id into comment_id
    from public.page_post_comments
    where author_id = 'a1000000-0000-4000-8000-000000000001'
    limit 1;
  delete from public.page_post_comments where id = comment_id;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'Page admin should be able to moderate another user comment';
  end if;
end;
$$;

reset role;
rollback;
