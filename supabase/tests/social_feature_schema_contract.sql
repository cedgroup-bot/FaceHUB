-- Guard the schema fields queried by the Stories, Pages, and Channels UI.
-- This runs after a clean migration replay and catches migration drift before release.
begin;

do $$
declare
  missing_columns text[];
begin
  select array_agg(format('%I.%I', required.table_name, required.column_name) order by required.table_name, required.column_name)
    into missing_columns
  from (values
    ('stories', 'caption_x'),
    ('stories', 'caption_y'),
    ('stories', 'media_type'),
    ('stories', 'archived_at'),
    ('pages', 'category'),
    ('pages', 'cta_type'),
    ('pages', 'cta_label'),
    ('pages', 'cta_url'),
    ('channels', 'sign_messages')
  ) as required(table_name, column_name)
  where not exists (
    select 1
    from information_schema.columns actual
    where actual.table_schema = 'public'
      and actual.table_name = required.table_name
      and actual.column_name = required.column_name
  );

  if missing_columns is not null then
    raise exception 'FaceHUB social feature schema is incomplete. Missing columns: %',
      array_to_string(missing_columns, ', ');
  end if;
end
$$;

rollback;
