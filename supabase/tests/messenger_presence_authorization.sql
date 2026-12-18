-- Regression tests for authenticated global Messenger online presence.
begin;

do $test$
declare
  read_policy text;
  write_policy text;
begin
  select qual into read_policy
  from pg_policies
  where schemaname = 'realtime'
    and tablename = 'messages'
    and policyname = 'FaceHUB users can read Messenger presence';

  select with_check into write_policy
  from pg_policies
  where schemaname = 'realtime'
    and tablename = 'messages'
    and policyname = 'FaceHUB users can publish Messenger presence';

  if read_policy is null then
    raise exception 'Missing authenticated Messenger presence read policy';
  end if;
  if write_policy is null then
    raise exception 'Missing authenticated Messenger presence publish policy';
  end if;
  if read_policy not ilike '%presence%'
     or read_policy not ilike '%facehub:messenger:presence%'
     or read_policy not ilike '%auth.uid%'
     or read_policy not ilike '%is_anonymous%' then
    raise exception 'Messenger presence read policy is not scoped to signed-in users and the intended topic';
  end if;
  if write_policy not ilike '%presence%'
     or write_policy not ilike '%facehub:messenger:presence%'
     or write_policy not ilike '%auth.uid%'
     or write_policy not ilike '%is_anonymous%'
     or write_policy not ilike '%payload%'
     or write_policy not ilike '%user_id%' then
    raise exception 'Messenger presence publish policy does not bind the payload identity to auth.uid()';
  end if;
end;
$test$;

rollback;
