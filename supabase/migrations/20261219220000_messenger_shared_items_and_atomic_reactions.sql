-- Atomic Feed reaction changes and structured Messenger share previews.
begin;

-- Upsert can replace an existing reaction without a delete/insert gap.
drop policy if exists reactions_update_self on public.post_reactions;
create policy reactions_update_self on public.post_reactions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Shared post/note previews live with the message, so they are delivered and
-- retained under the same conversation-membership RLS as ordinary messages.
alter table public.messages
  add column if not exists shared_item jsonb;

alter table public.messages
  drop constraint if exists messages_shared_item_shape_check;

alter table public.messages
  add constraint messages_shared_item_shape_check
  check (
    shared_item is null
    or (
      jsonb_typeof(shared_item) = 'object'
      and coalesce(shared_item->>'type', '') in ('post', 'note')
      and coalesce(shared_item->>'id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and char_length(coalesce(shared_item->>'author', '')) between 1 and 120
      and char_length(coalesce(shared_item->>'text', '')) between 1 and 3000
    )
  );


-- Never trust a client-supplied preview for a private/followers-only post.
-- A malicious client could otherwise copy private post text into a message,
-- where conversation members could read it even though they cannot read the post.
create or replace function public.enforce_messenger_shared_item_visibility()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_post_id uuid;
  v_visibility text;
  v_body text;
begin
  if new.shared_item is null then
    return new;
  end if;

  -- Let the table CHECK constraint reject malformed/missing item types.
  if coalesce(new.shared_item->>'type', '') not in ('post', 'note') then
    return new;
  end if;

  if coalesce(new.shared_item->>'id', '') !~*
     '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise check_violation using message = 'Invalid shared post reference';
  end if;

  v_post_id := (new.shared_item->>'id')::uuid;
  select p.visibility, p.body
    into v_visibility, v_body
    from public.posts p
    where p.id = v_post_id;

  if not found then
    raise check_violation using message = 'Shared post does not exist';
  end if;

  if v_visibility <> 'public' then
    if new.shared_item->>'text' <> 'A post was shared with you. Tap to open it in FaceHUB.' then
      raise check_violation using message = 'Private post previews must not contain post content';
    end if;
  elsif char_length(btrim(coalesce(v_body, ''))) between 1 and 3000 then
    if new.shared_item->>'text' <> btrim(v_body) then
      raise check_violation using message = 'Public post preview does not match the source post';
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists messages_shared_item_visibility_guard on public.messages;
create trigger messages_shared_item_visibility_guard
before insert or update of shared_item on public.messages
for each row execute function public.enforce_messenger_shared_item_visibility();

commit;
 then
    raise check_violation using message = 'Invalid shared post reference';
  end if;

  v_post_id := (new.shared_item->>'id')::uuid;
  select p.visibility, p.body
    into v_visibility, v_body
    from public.posts p
    where p.id = v_post_id;

  if not found then
    raise check_violation using message = 'Shared post does not exist';
  end if;

  if v_visibility <> 'public' then
    if new.shared_item->>'text' <> 'A post was shared with you. Tap to open it in FaceHUB.' then
      raise check_violation using message = 'Private post previews must not contain post content';
    end if;
  elsif char_length(btrim(coalesce(v_body, ''))) between 1 and 3000 then
    if new.shared_item->>'text' <> btrim(v_body) then
      raise check_violation using message = 'Public post preview does not match the source post';
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists messages_shared_item_visibility_guard on public.messages;
create trigger messages_shared_item_visibility_guard
before insert or update of shared_item on public.messages
for each row execute function public.enforce_messenger_shared_item_visibility();

commit;
 then
    raise check_violation using message = 'Invalid shared post reference';
  end if;

  v_post_id := (new.shared_item->>'id')::uuid;
  select p.visibility, p.body
    into v_visibility, v_body
    from public.posts p
    where p.id = v_post_id;

  if not found then
    raise check_violation using message = 'Shared post does not exist';
  end if;

  if v_visibility <> 'public' then
    if new.shared_item->>'text' <> 'A post was shared with you. Tap to open it in FaceHUB.' then
      raise check_violation using message = 'Private post previews must not contain post content';
    end if;
  elsif char_length(btrim(coalesce(v_body, ''))) between 1 and 3000 then
    if new.shared_item->>'text' <> btrim(v_body) then
      raise check_violation using message = 'Public post preview does not match the source post';
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists messages_shared_item_visibility_guard on public.messages;
create trigger messages_shared_item_visibility_guard
before insert or update of shared_item on public.messages
for each row execute function public.enforce_messenger_shared_item_visibility();

commit;
 then
    raise check_violation using message = 'Invalid shared post reference';
  end if;

  v_post_id := (new.shared_item->>'id')::uuid;
  select p.visibility, p.body
    into v_visibility, v_body
    from public.posts p
    where p.id = v_post_id;

  if not found then
    raise check_violation using message = 'Shared post does not exist';
  end if;

  if v_visibility <> 'public' then
    if new.shared_item->>'text' <> 'A post was shared with you. Tap to open it in FaceHUB.' then
      raise check_violation using message = 'Private post previews must not contain post content';
    end if;
  elsif char_length(btrim(coalesce(v_body, ''))) between 1 and 3000 then
    if new.shared_item->>'text' <> btrim(v_body) then
      raise check_violation using message = 'Public post preview does not match the source post';
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists messages_shared_item_visibility_guard on public.messages;
create trigger messages_shared_item_visibility_guard
before insert or update of shared_item on public.messages
for each row execute function public.enforce_messenger_shared_item_visibility();

commit;
