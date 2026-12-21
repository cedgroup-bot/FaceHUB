-- Enforce the cloud text Story contract after the base Story schema and
-- private Story authorization helpers have been installed.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'stories_text_content_valid'
      and conrelid = 'public.stories'::regclass
  ) then
    alter table public.stories
      add constraint stories_text_content_valid
      check (
        media_type <> 'text'
        or (
          media_path is null
          and text_content is not null
          and char_length(btrim(text_content)) between 1 and 240
        )
      );
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'stories_text_background_valid'
      and conrelid = 'public.stories'::regclass
  ) then
    alter table public.stories
      add constraint stories_text_background_valid
      check (
        media_type <> 'text'
        or background in (
          'linear-gradient(135deg,#1877f2,#6d28d9)',
          'linear-gradient(135deg,#ec4899,#7c3aed)',
          'linear-gradient(135deg,#f97316,#dc2626)',
          'linear-gradient(135deg,#059669,#0f766e)',
          'linear-gradient(135deg,#111827,#475569)',
          'linear-gradient(135deg,#f59e0b,#ea580c)'
        )
      );
  end if;
end
$$;
