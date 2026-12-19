-- Durable per-member read cursor for Messenger inbox unread counts.
alter table public.conversation_members
  add column if not exists last_read_at timestamptz not null default now();

create or replace function public.get_messenger_inbox_summary()
returns table (
  conversation_id uuid,
  last_message_body text,
  last_message_media_type text,
  last_message_at timestamptz,
  last_sender_id uuid,
  unread_count bigint
)
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select
    cm.conversation_id,
    latest.body,
    latest.media_type,
    latest.created_at,
    latest.sender_id,
    coalesce(unread.total, 0)::bigint
  from public.conversation_members cm
  left join lateral (
    select m.body, m.media_type, m.created_at, m.sender_id
    from public.messages m
    where m.conversation_id = cm.conversation_id
    order by m.created_at desc, m.id desc
    limit 1
  ) latest on true
  left join lateral (
    select count(*)::bigint as total
    from public.messages m
    where m.conversation_id = cm.conversation_id
      and m.sender_id <> auth.uid()
      and m.created_at > cm.last_read_at
  ) unread on true
  where cm.user_id = auth.uid();
$$;

create or replace function public.mark_messenger_conversation_read(p_conversation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  update public.conversation_members
  set last_read_at = pg_catalog.now()
  where conversation_id = p_conversation_id
    and user_id = auth.uid();
  if not found then
    raise exception 'Conversation membership required';
  end if;
end;
$$;

revoke all on function public.get_messenger_inbox_summary() from public, anon;
grant execute on function public.get_messenger_inbox_summary() to authenticated;
revoke all on function public.mark_messenger_conversation_read(uuid) from public, anon;
grant execute on function public.mark_messenger_conversation_read(uuid) to authenticated;
