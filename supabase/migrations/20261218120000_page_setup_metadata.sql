-- Extend FaceHUB Pages with setup-wizard metadata and public CTA configuration.
alter table public.pages
  add column if not exists category text not null default 'Community'
    check (char_length(category) between 1 and 60),
  add column if not exists cta_type text not null default 'Follow'
    check (cta_type in ('Follow','Message','Learn More','Shop Now','Call Now')),
  add column if not exists cta_label text not null default '',
  add column if not exists cta_url text not null default ''
    check (char_length(cta_url) <= 500);

-- Keep Page metadata editable by the Page creator; member role checks remain in the app
-- and are additionally enforced by the existing page_posts policies.
grant select on public.pages to authenticated;
grant update (name, description, theme_color, category, cta_type, cta_label, cta_url, avatar_path, cover_path)
  on public.pages to authenticated;
