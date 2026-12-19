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
    ('channels', 'sign_messages'),
    ('page_posts', 'updated_at'),
    ('call_sessions', 'id'),
    ('call_sessions', 'conversation_id'),
    ('call_sessions', 'caller_id'),
    ('call_sessions', 'callee_id'),
    ('call_sessions', 'call_type'),
    ('call_sessions', 'status'),
    ('call_sessions', 'created_at'),
    ('call_sessions', 'answered_at'),
    ('call_sessions', 'ended_at'),
    ('call_signals', 'id'),
    ('call_signals', 'call_id'),
    ('call_signals', 'sender_id'),
    ('call_signals', 'signal_type'),
    ('call_signals', 'payload'),
    ('call_signals', 'created_at')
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
