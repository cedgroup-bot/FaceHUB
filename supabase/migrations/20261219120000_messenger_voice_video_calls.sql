-- FaceHUB Messenger voice/video call signaling.
-- Media is peer-to-peer WebRTC; this schema stores only call state and SDP/ICE signaling.
create table if not exists public.call_sessions (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  caller_id uuid not null references auth.users(id) on delete cascade,
  callee_id uuid not null references auth.users(id) on delete cascade,
  call_type text not null check (call_type in ('audio','video')),
  status text not null default 'ringing' check (status in ('ringing','accepted','declined','missed','ended','failed')),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz,
  constraint call_sessions_distinct_users check (caller_id <> callee_id)
);
create index if not exists call_sessions_callee_recent_idx on public.call_sessions(callee_id, created_at desc);
create index if not exists call_sessions_caller_recent_idx on public.call_sessions(caller_id, created_at desc);
create table if not exists public.call_signals (
  id bigint generated always as identity primary key,
  call_id uuid not null references public.call_sessions(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  signal_type text not null check (signal_type in ('offer','answer','ice','decline','end')),
  payload jsonb not null default '{}'::jsonb check (pg_column_size(payload) <= 65536),
  created_at timestamptz not null default now()
);
create index if not exists call_signals_call_recent_idx on public.call_signals(call_id, id);
alter table public.call_sessions enable row level security;
alter table public.call_signals enable row level security;
drop policy if exists call_sessions_read_participants on public.call_sessions;
create policy call_sessions_read_participants on public.call_sessions for select to authenticated
using (caller_id = (select auth.uid()) or callee_id = (select auth.uid()));
drop policy if exists call_sessions_insert_member_caller on public.call_sessions;
create policy call_sessions_insert_member_caller on public.call_sessions for insert to authenticated
with check (
  caller_id = (select auth.uid())
  and exists (
    select 1 from public.conversations c
    where c.id = call_sessions.conversation_id and c.kind = 'direct'
  )
  and (
    select count(*) from public.conversation_members cm
    where cm.conversation_id = call_sessions.conversation_id
  ) = 2
  and exists (
    select 1 from public.conversation_members a
    join public.conversation_members b on b.conversation_id = a.conversation_id
    where a.conversation_id = call_sessions.conversation_id
      and a.user_id = (select auth.uid())
      and b.user_id = call_sessions.callee_id
  )
);
drop policy if exists call_sessions_update_participants on public.call_sessions;
create policy call_sessions_update_participants on public.call_sessions for update to authenticated
using (caller_id = (select auth.uid()) or callee_id = (select auth.uid()))
with check (caller_id = (select auth.uid()) or callee_id = (select auth.uid()));
drop policy if exists call_signals_read_participants on public.call_signals;
create policy call_signals_read_participants on public.call_signals for select to authenticated
using (exists (
  select 1 from public.call_sessions c where c.id = call_signals.call_id
    and (c.caller_id = (select auth.uid()) or c.callee_id = (select auth.uid()))
));
drop policy if exists call_signals_insert_sender on public.call_signals;
create policy call_signals_insert_sender on public.call_signals for insert to authenticated
with check (
  sender_id = (select auth.uid())
  and exists (
    select 1 from public.call_sessions c where c.id = call_signals.call_id
      and (c.caller_id = (select auth.uid()) or c.callee_id = (select auth.uid()))
      and c.status in ('ringing','accepted')
  )
);
revoke update on public.call_sessions from authenticated;
grant select, insert on public.call_sessions to authenticated;
grant update (status, answered_at, ended_at) on public.call_sessions to authenticated;
grant select, insert on public.call_signals to authenticated;
grant usage, select on sequence public.call_signals_id_seq to authenticated;
do $$ begin
  alter publication supabase_realtime add table public.call_sessions;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.call_signals;
exception when duplicate_object then null;
end $$;

-- Enforce legal call-state transitions and signaling roles at the database boundary.
create or replace function public.facehub_validate_call_session_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare actor uuid := auth.uid();
begin
  if new.caller_id <> old.caller_id or new.callee_id <> old.callee_id
     or new.conversation_id <> old.conversation_id or new.call_type <> old.call_type then
    raise insufficient_privilege using message = 'Call identity fields are immutable';
  end if;
  if new.status is distinct from old.status then
    if new.status = 'accepted' and actor = old.callee_id and old.status = 'ringing' then
      null;
    elsif new.status in ('declined','missed') and actor = old.callee_id and old.status = 'ringing' then
      null;
    elsif new.status = 'ended' and actor in (old.caller_id, old.callee_id) and old.status in ('ringing','accepted') then
      null;
    elsif new.status = 'failed' and actor in (old.caller_id, old.callee_id) and old.status in ('ringing','accepted') then
      null;
    else
      raise insufficient_privilege using message = 'Invalid call status transition for this participant';
    end if;
  end if;
  -- Keep state and lifecycle timestamps consistent even when a client updates only status.
  if new.status = 'accepted' and (new.answered_at is null or new.ended_at is not null) then
    raise insufficient_privilege using message = 'Accepted calls require answered_at and cannot already be ended';
  elsif new.status in ('declined','missed','ended','failed') and new.ended_at is null then
    raise insufficient_privilege using message = 'Terminal call states require ended_at';
  elsif new.status = 'ringing' and (new.answered_at is not null or new.ended_at is not null) then
    raise insufficient_privilege using message = 'Ringing calls cannot have lifecycle timestamps';
  end if;
  if new.answered_at is distinct from old.answered_at
     and not (actor = old.callee_id and old.status = 'ringing'
              and new.status = 'accepted' and old.answered_at is null
              and new.answered_at is not null) then
    raise insufficient_privilege using message = 'Only the callee may timestamp call acceptance';
  end if;
  if new.ended_at is distinct from old.ended_at
     and not (new.status in ('declined','missed','ended','failed')
              and old.status in ('ringing','accepted')
              and new.ended_at is not null and old.ended_at is null
              and ((new.status in ('declined','missed') and actor = old.callee_id)
                   or (new.status in ('ended','failed') and actor in (old.caller_id,old.callee_id)))) then
    raise insufficient_privilege using message = 'Only an authorized terminal transition may timestamp call end';
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_validate_call_session_update on public.call_sessions;
create trigger facehub_validate_call_session_update
before update on public.call_sessions
for each row execute function public.facehub_validate_call_session_update();

create or replace function public.facehub_validate_call_signal()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  c public.call_sessions%rowtype;
  actor uuid := auth.uid();
begin
  if actor is null or new.sender_id <> actor then
    raise insufficient_privilege using message = 'Call signal sender must match the signed-in user';
  end if;
  select * into c from public.call_sessions where id = new.call_id for update;
  if not found or actor not in (c.caller_id, c.callee_id) then
    raise insufficient_privilege using message = 'Only call participants may signal';
  end if;
  if new.signal_type = 'offer' and (actor <> c.caller_id or c.status <> 'ringing') then
    raise insufficient_privilege using message = 'Only the caller may send an offer while ringing';
  elsif new.signal_type = 'answer' and (actor <> c.callee_id or c.status <> 'accepted') then
    raise insufficient_privilege using message = 'Only the callee may answer an accepted call';
  elsif new.signal_type = 'decline' and (actor <> c.callee_id or c.status <> 'ringing') then
    raise insufficient_privilege using message = 'Only the callee may decline a ringing call';
  elsif new.signal_type = 'ice' and c.status not in ('ringing','accepted') then
    raise insufficient_privilege using message = 'ICE candidates are only valid during an active call setup';
  elsif new.signal_type = 'end' and c.status not in ('ringing','accepted') then
    raise insufficient_privilege using message = 'End signals are only valid during an active call';
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_validate_call_signal on public.call_signals;
create trigger facehub_validate_call_signal
before insert on public.call_signals
for each row execute function public.facehub_validate_call_signal();


-- A call must enter the lifecycle through an authenticated caller-created ringing row.
create or replace function public.facehub_validate_call_session_insert()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare actor uuid := auth.uid();
begin
  if actor is null or new.caller_id is distinct from actor then
    raise insufficient_privilege using message = 'Only the authenticated caller may create a call';
  end if;
  if new.status is distinct from 'ringing'
     or new.answered_at is not null
     or new.ended_at is not null then
    raise insufficient_privilege using message = 'New calls must start ringing without lifecycle timestamps';
  end if;
  return new;
end;
$$;
drop trigger if exists facehub_validate_call_session_insert on public.call_sessions;
create trigger facehub_validate_call_session_insert
before insert on public.call_sessions
for each row execute function public.facehub_validate_call_session_insert();
