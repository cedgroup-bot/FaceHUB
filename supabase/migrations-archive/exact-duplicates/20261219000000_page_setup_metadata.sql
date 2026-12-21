-- Persist public Page setup metadata (category and primary action).
-- Existing pages receive safe defaults; RLS remains enforced by the current
-- pages_update_owner_or_admin policy from the Page administration migrations.
alter table public.pages
  add column if not exists category text not null default 'Community'
    check (char_length(category) between 1 and 60),
  add column if not exists cta_type text not null default 'Follow'
    check (cta_type in ('Follow', 'Message', 'Learn More', 'Shop Now', 'Call Now')),
  add column if not exists cta_label text not null default ''
    check (char_length(cta_label) <= 40),
  add column if not exists cta_url text not null default ''
    check (
      char_length(cta_url) <= 500
      and (cta_url = '' or cta_url ~* '^(https://|tel:|mailto:)')
    );

grant select on public.pages to authenticated;
grant update (name, description, theme_color, category, cta_type, cta_label, cta_url, avatar_path, cover_path)
  on public.pages to authenticated;
