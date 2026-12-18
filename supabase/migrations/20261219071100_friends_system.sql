-- Authenticated FaceHUB friendship graph.
-- Friendships are represented by accepted rows in friend_requests so both
-- participants can see the same relationship without duplicating edges.
create table if not exists public.friend_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  pair_low uuid generated always as (least(requester_id, recipient_id)) stored,
  pair_high uuid generated always as (greatest(requester_id, recipient_id)) stored,
  status text not null default 'pending'
    check (status in ('pending','accepted','declined','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  responded_at timestamptz,
  constraint friend_requests_not_self check (requester_id <> recipient_id)
);

create unique index if not exists friend_requests_one_active_pair
  on public.friend_requests(pair_low, pair_high)
  where status in ('pending','accepted');
create index if not exists friend_requests_requester_status
  on public.friend_requests(requester_id, status, created_at desc);
create index if not exists friend_requests_recipient_status
  on public.friend_requests(recipient_id, status, created_at desc);

create table if not exists public.blocked_users (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint blocked_users_not_self check (blocker_id <> blocked_id)
);
create index if not exists blocked_users_blocked_id on public.blocked_users(blocked_id);

-- Blocking is an atomic relationship boundary: remove existing requests and
-- follows in both directions, and prevent either side from following again.
create or replace function public.facehub_cleanup_blocked_relationships()
returns trigger
language plpgsql
security definer
set search_path = ''
as $blocked_cleanup$
begin
  delete from public.friend_requests
  where (requester_id = new.blocker_id and recipient_id = new.blocked_id)
     or (requester_id = new.blocked_id and recipient_id = new.blocker_id);

  delete from public.follows
  where (follower_id = new.blocker_id and following_id = new.blocked_id)
     or (follower_id = new.blocked_id and following_id = new.blocker_id);
  return new;
end;
$blocked_cleanup$;

revoke all on function public.facehub_cleanup_blocked_relationships() from public, anon, authenticated;
drop trigger if exists facehub_cleanup_blocked_relationships on public.blocked_users;
create trigger facehub_cleanup_blocked_relationships
after insert on public.blocked_users
for each row execute function public.facehub_cleanup_blocked_relationships();

create or replace function public.facehub_guard_follow_blocked()
returns trigger
language plpgsql
security definer
set search_path = ''
as $follow_guard$
begin
  if exists (
    select 1 from public.blocked_users b
    where (b.blocker_id = new.follower_id and b.blocked_id = new.following_id)
       or (b.blocker_id = new.following_id and b.blocked_id = new.follower_id)
  ) then
    raise exception 'This person is unavailable';
  end if;
  return new;
end;
$follow_guard$;

revoke all on function public.facehub_guard_follow_blocked() from public, anon, authenticated;
drop trigger if exists facehub_guard_follow_blocked on public.follows;
create trigger facehub_guard_follow_blocked
before insert on public.follows
for each row execute function public.facehub_guard_follow_blocked();

create or replace function public.facehub_guard_friend_request_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $friend_guard$
begin
  if exists (
    select 1 from public.blocked_users b
    where (b.blocker_id = new.requester_id and b.blocked_id = new.recipient_id)
       or (b.blocker_id = new.recipient_id and b.blocked_id = new.requester_id)
  ) then
    raise exception 'This person is unavailable';
  end if;
  return new;
end;
$friend_guard$;

revoke all on function public.facehub_guard_friend_request_insert() from public, anon, authenticated;
drop trigger if exists facehub_guard_friend_request_insert on public.friend_requests;
create trigger facehub_guard_friend_request_insert
before insert on public.friend_requests
for each row execute function public.facehub_guard_friend_request_insert();

create or replace function public.facehub_guard_friend_request_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.requester_id <> old.requester_id or new.recipient_id <> old.recipient_id then
    raise exception 'Friend request participants cannot be changed';
  end if;
  if (select auth.uid()) = old.recipient_id then
    if old.status = 'pending' then
      if new.status not in ('accepted','declined') then
        raise exception 'Recipients may only accept or decline requests';
      end if;
    elsif old.status in ('accepted','declined') then
      if not (new.status = 'pending' and old.responded_at > now() - interval '10 seconds') then
        raise exception 'This request can no longer be restored';
      end if;
    else
      raise exception 'This request can no longer be changed';
    end if;
  elsif (select auth.uid()) = old.requester_id then
    if old.status <> 'pending' or new.status <> 'cancelled' then
      raise exception 'Requesters may only cancel pending requests';
    end if;
  else
    raise exception 'Not allowed to change this friend request';
  end if;
  new.updated_at := now();
  new.responded_at := now();
  return new;
end;
$$;

drop trigger if exists facehub_guard_friend_request_update on public.friend_requests;
create trigger facehub_guard_friend_request_update
before update on public.friend_requests
for each row execute function public.facehub_guard_friend_request_update();

alter table public.friend_requests enable row level security;
alter table public.blocked_users enable row level security;

drop policy if exists "Friend requests visible to participants" on public.friend_requests;
create policy "Friend requests visible to participants"
on public.friend_requests for select to authenticated
using ((select auth.uid()) = requester_id or (select auth.uid()) = recipient_id);

drop policy if exists "Users can send friend requests" on public.friend_requests;
create policy "Users can send friend requests"
on public.friend_requests for insert to authenticated
with check (
  (select auth.uid()) = requester_id
  and requester_id <> recipient_id
);

drop policy if exists "Participants can respond to friend requests" on public.friend_requests;
create policy "Participants can respond to friend requests"
on public.friend_requests for update to authenticated
using (
  ((status = 'pending')
    or (status in ('accepted','declined') and responded_at > now() - interval '10 seconds'))
  and ((select auth.uid()) = requester_id or (select auth.uid()) = recipient_id)
)
with check (
  (requester_id = (select auth.uid()) and status = 'cancelled')
  or (recipient_id = (select auth.uid()) and status in ('accepted','declined','pending'))
);

drop policy if exists "Participants can remove friend requests" on public.friend_requests;
create policy "Participants can remove friend requests"
on public.friend_requests for delete to authenticated
using ((select auth.uid()) = requester_id or (select auth.uid()) = recipient_id);

drop policy if exists "Users can view their blocked list" on public.blocked_users;
create policy "Users can view their blocked list"
on public.blocked_users for select to authenticated
using ((select auth.uid()) = blocker_id);

drop policy if exists "Users can block others" on public.blocked_users;
create policy "Users can block others"
on public.blocked_users for insert to authenticated
with check ((select auth.uid()) = blocker_id and blocker_id <> blocked_id);

drop policy if exists "Users can unblock others" on public.blocked_users;
create policy "Users can unblock others"
on public.blocked_users for delete to authenticated
using ((select auth.uid()) = blocker_id);


create or replace function public.get_friend_mutual_counts(p_target_ids uuid[])
returns table(target_user_id uuid, mutual_count integer)
language plpgsql
stable
security definer
set search_path = ''
as $friend_counts$
declare
  current_user_id uuid := (select auth.uid());
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;
  if cardinality(coalesce(p_target_ids, array[]::uuid[])) > 200 then
    raise exception 'A maximum of 200 profiles can be checked at once';
  end if;

  return query
  with requested as (
    select distinct target_id
    from unnest(coalesce(p_target_ids, array[]::uuid[])) as ids(target_id)
    where target_id <> current_user_id
  ),
  my_friends as (
    select case when fr.requester_id = current_user_id then fr.recipient_id else fr.requester_id end as friend_id
    from public.friend_requests fr
    where fr.status = 'accepted'
      and (fr.requester_id = current_user_id or fr.recipient_id = current_user_id)
  ),
  target_friends as (
    select r.target_id,
      case when fr.requester_id = r.target_id then fr.recipient_id else fr.requester_id end as friend_id
    from requested r
    join public.friend_requests fr
      on (fr.requester_id = r.target_id or fr.recipient_id = r.target_id)
     and fr.status = 'accepted'
  )
  select r.target_id, count(distinct mf.friend_id)::integer
  from requested r
  left join target_friends tf on tf.target_id = r.target_id
  left join my_friends mf on mf.friend_id = tf.friend_id
  group by r.target_id;
end;
$friend_counts$;

revoke all on function public.get_friend_mutual_counts(uuid[]) from public, anon;
grant execute on function public.get_friend_mutual_counts(uuid[]) to authenticated;

grant select, insert, update, delete on public.friend_requests to authenticated;
grant select, insert, delete on public.blocked_users to authenticated;
