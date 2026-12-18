-- Persist the editable About/profile fields per authenticated FaceHUB account.
alter table public.profiles
  add column if not exists work text not null default '',
  add column if not exists education text not null default '',
  add column if not exists hometown text not null default '',
  add column if not exists relationship text not null default '',
  add column if not exists status_note text not null default '';

comment on column public.profiles.work is 'User-provided work or workplace description.';
comment on column public.profiles.education is 'User-provided education description.';
comment on column public.profiles.hometown is 'User-provided hometown.';
comment on column public.profiles.relationship is 'User-provided relationship status.';
comment on column public.profiles.status_note is 'User profile status note.';
