-- Profile viewing privacy and opt-in visitor history.
-- Both the profile owner and visitor must opt in before a visit is stored.

create table if not exists public.profile_view_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  history_enabled boolean not null default false,
  share_visits boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.profile_views (
  profile_owner_id uuid not null references auth.users(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  last_viewed_at timestamptz not null default now(),
  view_count bigint not null default 1 check (view_count > 0),
  primary key (profile_owner_id, viewer_id),
  constraint profile_views_no_self_view check (profile_owner_id <> viewer_id)
);

create index if not exists profile_views_owner_recent_idx
  on public.profile_views (profile_owner_id, last_viewed_at desc);

alter table public.profile_view_settings enable row level security;
alter table public.profile_views enable row level security;

drop policy if exists profile_view_settings_select_own on public.profile_view_settings;
create policy profile_view_settings_select_own
  on public.profile_view_settings for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists profile_view_settings_insert_own on public.profile_view_settings;
create policy profile_view_settings_insert_own
  on public.profile_view_settings for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists profile_view_settings_update_own on public.profile_view_settings;
create policy profile_view_settings_update_own
  on public.profile_view_settings for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists profile_views_select_owner on public.profile_views;
create policy profile_views_select_owner
  on public.profile_views for select to authenticated
  using (profile_owner_id = (select auth.uid()));

revoke all on public.profile_view_settings from anon, authenticated;
grant select, insert, update on public.profile_view_settings to authenticated;
revoke all on public.profile_views from anon, authenticated;
grant select on public.profile_views to authenticated;

create or replace function public.record_profile_view(target_profile_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_viewer_id uuid := auth.uid();
  owner_enabled boolean;
  viewer_opted_in boolean;
begin
  if current_viewer_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if target_profile_id is null or target_profile_id = current_viewer_id then
    return;
  end if;

  select coalesce(s.history_enabled, false)
    into owner_enabled
    from public.profile_view_settings s
    where s.user_id = target_profile_id;

  select coalesce(s.share_visits, false)
    into viewer_opted_in
    from public.profile_view_settings s
    where s.user_id = current_viewer_id;

  if coalesce(owner_enabled, false) and coalesce(viewer_opted_in, false) then
    insert into public.profile_views (profile_owner_id, viewer_id, last_viewed_at, view_count)
    values (target_profile_id, current_viewer_id, now(), 1)
    on conflict (profile_owner_id, viewer_id)
    do update set
      last_viewed_at = excluded.last_viewed_at,
      view_count = public.profile_views.view_count + 1;
  end if;
end;
$$;

revoke all on function public.record_profile_view(uuid) from public, anon;
grant execute on function public.record_profile_view(uuid) to authenticated;

create or replace function public.clear_my_profile_view_history()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.profile_views
  where profile_owner_id = auth.uid();
$$;

revoke all on function public.clear_my_profile_view_history() from public, anon;
grant execute on function public.clear_my_profile_view_history() to authenticated;

comment on table public.profile_view_settings is
  'Private profile viewing preferences. Both profile owner history_enabled and visitor share_visits must be true to record a visit.';
comment on table public.profile_views is
  'Private visitor history; only the profile owner can read or clear their rows.';
