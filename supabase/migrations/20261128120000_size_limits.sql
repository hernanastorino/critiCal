-- Topes de largo y de rango en la base (SPEC §11 y §18.21). La app corta los nombres y los
-- minutos, pero un POST directo a la API aceptaba un título de 3 MB: la base pone los mismos
-- topes que `apps/web/src/limits.ts` (nombres y títulos 300 = BACKUP_TEXT_MAX, direcciones 200,
-- alias 500, minutos 100 000 = BACKUP_MINUTES_MAX, veces por semana 168). Antes de cada
-- tope se recorta o se acomoda lo que ya estuviera afuera, así la migración no falla.

-- Solo se borran filas sincronizadas de calendario (derivadas: se vuelven a bajar) con claves
-- de más de 2000 caracteres. Nada escrito por la persona se borra: se recorta o se acomoda.
delete from public.calendar_events
  where length(external_id) > 2000 or length(coalesce(calendar_id, '')) > 2000;
delete from public.calendars where length(external_id) > 2000;
update public.proposals set
  kind = left(kind, 100),
  payload = case when pg_column_size(payload) > 262144 then '{}' else payload end
where length(kind) > 100 or pg_column_size(payload) > 262144;
update public.push_subscriptions set keys = '{}' where pg_column_size(keys) > 2048;

-- activities
update public.activities set
  name = left(name, 300),
  color = left(color, 50),
  max_session_minutes = least(max_session_minutes, 100000),
  min_block_minutes = least(min_block_minutes, 100000),
  weekly_min_minutes = least(weekly_min_minutes, 100000),
  study_minutes = least(study_minutes, 100000),
  break_minutes = least(break_minutes, 100000),
  start_after = case when pg_column_size(start_after) > 1024 then null else start_after end,
  aliases = (
    select coalesce(array_agg(left(a, 24) order by i), '{}')
    from unnest(aliases) with ordinality t (a, i) where i <= 20
  )
where length(name) > 300 or length(color) > 50
  or max_session_minutes > 100000 or min_block_minutes > 100000
  or weekly_min_minutes > 100000 or study_minutes > 100000 or break_minutes > 100000
  or pg_column_size(start_after) > 1024
  or cardinality(aliases) > 50 or length(array_to_string(aliases, ',')) > 500;
alter table public.activities
  add constraint activities_limits check (
    length(name) <= 300 and length(color) <= 50
    and max_session_minutes <= 100000 and min_block_minutes <= 100000
    and weekly_min_minutes <= 100000 and study_minutes <= 100000 and break_minutes <= 100000
    and pg_column_size(start_after) <= 1024
    and cardinality(aliases) <= 50 and length(array_to_string(aliases, ',')) <= 500
  );

-- tasks
update public.tasks set
  title = left(title, 300),
  source_event_id = left(source_event_id, 1000),
  estimate_minutes = least(estimate_minutes, 100000),
  min_minutes = least(min_minutes, 100000),
  session_minutes = least(session_minutes, 100000),
  max_per_day_minutes = least(max_per_day_minutes, 100000),
  sessions_per_week = least(sessions_per_week, 168),
  start_after = case when pg_column_size(start_after) > 1024 then null else start_after end
where length(title) > 300 or length(source_event_id) > 1000
  or estimate_minutes > 100000 or min_minutes > 100000 or session_minutes > 100000
  or max_per_day_minutes > 100000 or sessions_per_week > 168
  or pg_column_size(start_after) > 1024;
alter table public.tasks
  add constraint tasks_limits check (
    length(title) <= 300 and length(source_event_id) <= 1000
    and estimate_minutes <= 100000 and min_minutes <= 100000 and session_minutes <= 100000
    and max_per_day_minutes <= 100000 and sessions_per_week <= 168
    and pg_column_size(start_after) <= 1024
  );

-- task_units
update public.task_units set
  title = left(title, 300),
  estimate_minutes = least(estimate_minutes, 100000),
  position = least(greatest(position, 0), 1000000)
where length(title) > 300 or estimate_minutes > 100000 or position not between 0 and 1000000;
alter table public.task_units
  add constraint task_units_limits check (
    length(title) <= 300 and estimate_minutes <= 100000 and position between 0 and 1000000
  );

-- check_ins (el registro solo crece: se acomoda lo que se pasa de largo, no se borra)
update public.check_ins set
  block_id = left(block_id, 200),
  minutes_done = least(minutes_done, 100000),
  note = left(note, 1000),
  unit_ids = unit_ids[1:1000]
where length(block_id) > 200 or minutes_done > 100000 or length(note) > 1000
  or cardinality(unit_ids) > 1000;
alter table public.check_ins
  add constraint check_ins_limits check (
    length(block_id) <= 200 and minutes_done <= 100000 and length(note) <= 1000
    and cardinality(unit_ids) <= 1000
  );

-- plan_blocks
update public.plan_blocks set google_event_id = left(google_event_id, 1000)
  where length(google_event_id) > 1000;
alter table public.plan_blocks
  add constraint plan_blocks_limits check (
    length(id) <= 200 and length(google_event_id) <= 1000
  );

-- calendar_events (Google/iCloud: la sincronización recorta antes de escribir)
update public.calendar_events set
  title = left(title, 300),
  location = left(location, 500),
  link = left(link, 2000)
where length(title) > 300 or length(location) > 500 or length(link) > 2000;
alter table public.calendar_events
  add constraint calendar_events_limits check (
    length(title) <= 300 and length(location) <= 500 and length(link) <= 2000
    and length(external_id) <= 2000 and length(calendar_id) <= 2000
  );

-- calendars
update public.calendars set name = left(name, 300), color = left(color, 50)
  where length(name) > 300 or length(color) > 50;
alter table public.calendars
  add constraint calendars_limits check (
    length(name) <= 300 and length(color) <= 50 and length(external_id) <= 2000
  );

-- places y traslados
update public.places set
  name = left(name, 300),
  address = left(address, 200),
  lat = case when lat between -90 and 90 then lat end,
  lon = case when lon between -180 and 180 then lon end,
  aliases = (
    select coalesce(array_agg(left(a, 24) order by i), '{}')
    from unnest(aliases) with ordinality t (a, i) where i <= 20
  )
where length(name) > 300 or length(address) > 200
  or lat not between -90 and 90 or lon not between -180 and 180
  or cardinality(aliases) > 50 or length(array_to_string(aliases, ',')) > 500;
alter table public.places
  add constraint places_limits check (
    length(name) <= 300 and length(address) <= 200
    and lat between -90 and 90 and lon between -180 and 180
    and cardinality(aliases) <= 50 and length(array_to_string(aliases, ',')) <= 500
  );
update public.travel_times set minutes = 100000 where minutes > 100000;
alter table public.travel_times
  add constraint travel_times_limits check (minutes <= 100000);

-- proposals
update public.proposals set resolution = left(resolution, 300) where length(resolution) > 300;
alter table public.proposals
  add constraint proposals_limits check (
    length(kind) <= 100 and length(resolution) <= 300 and pg_column_size(payload) <= 262144
  );

-- push_subscriptions
-- El endpoint es único y lo da el navegador: no se recorta, el tope vale para los nuevos.
alter table public.push_subscriptions
  add constraint push_subscriptions_limits check (
    length(endpoint) <= 2048 and pg_column_size(keys) <= 2048
  ) not valid;

-- settings: `data` ya lo valida un trigger; `state` y el calendario del Plan, acá.
update public.settings set
  state = case when pg_column_size(state) > 1048576 then '{}' else state end,
  google_plan_calendar = left(google_plan_calendar, 1000)
where pg_column_size(state) > 1048576 or length(google_plan_calendar) > 1000;
alter table public.settings
  add constraint settings_limits check (
    pg_column_size(state) <= 1048576 and length(google_plan_calendar) <= 1000
  );
