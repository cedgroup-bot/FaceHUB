-- Remove historical identity exposure when either party opts out.
create or replace function public.cleanup_profile_views_on_privacy_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not new.history_enabled then
    delete from public.profile_views where profile_owner_id = new.user_id;
  end if;
  if not new.share_visits then
    delete from public.profile_views where viewer_id = new.user_id;
  end if;
  return new;
end;
$$;

revoke all on function public.cleanup_profile_views_on_privacy_change() from public, anon, authenticated;

drop trigger if exists profile_view_settings_cleanup_history on public.profile_view_settings;
create trigger profile_view_settings_cleanup_history
after insert or update of history_enabled, share_visits
on public.profile_view_settings
for each row execute function public.cleanup_profile_views_on_privacy_change();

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
  blocked boolean;
begin
  if current_viewer_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if target_profile_id is null or target_profile_id = current_viewer_id then
    return;
  end if;

  select exists (
    select 1 from public.blocked_users b
    where (b.blocker_id = target_profile_id and b.blocked_id = current_viewer_id)
       or (b.blocker_id = current_viewer_id and b.blocked_id = target_profile_id)
  ) into blocked;

  if blocked then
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
