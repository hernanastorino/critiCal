-- Un respaldo que la app bajó siempre se puede volver a cargar (SPEC §18.27). El import
-- rechaza lo que la base aceptaba (un color que no es #rrggbb, minutos de más, fechas
-- imposibles): la base pone los mismos topes. Antes de cada CHECK se acomoda lo que ya
-- estuviera afuera, sin borrar filas de la persona. Además, topes de largo que faltaban.

-- activities: color #rrggbb (el color por defecto de la app es el primero de la paleta)
update public.activities set color = '#FF8A00' where color !~ '^#[0-9a-fA-F]{6}$';
update public.activities set
  max_session_minutes = least(max_session_minutes, 1440),
  study_minutes = least(study_minutes, 1440),
  break_minutes = least(break_minutes, 1440)
where max_session_minutes > 1440 or study_minutes > 1440 or break_minutes > 1440;
update public.activities set min_block_minutes = least(min_block_minutes, max_session_minutes)
  where min_block_minutes > max_session_minutes;
update public.activities set preferred_start = null, preferred_end = null
  where (preferred_start is null) <> (preferred_end is null)
    or preferred_start > 1440 or preferred_end > 1440 or preferred_end <= preferred_start;
alter table public.activities
  add constraint activities_backup_ok check (
    color ~ '^#[0-9a-fA-F]{6}$'
    and max_session_minutes <= 1440
    and min_block_minutes <= max_session_minutes
    and study_minutes <= 1440 and break_minutes <= 1440
    and (
      (preferred_start is null and preferred_end is null)
      or (preferred_start between 0 and 1440 and preferred_end between 0 and 1440
          and preferred_end > preferred_start)
    )
  );

-- tasks: sesiones y máximos por día en minutos de un día; fechas que el respaldo lee
update public.tasks set
  session_minutes = least(session_minutes, 1440),
  max_per_day_minutes = least(max_per_day_minutes, 1440)
where session_minutes > 1440 or max_per_day_minutes > 1440;
update public.tasks set
  deadline = greatest('2000-01-01'::timestamptz, least(deadline, '2099-12-31 12:00+00'::timestamptz))
where deadline < '2000-01-01' or deadline >= '2100-01-01';
update public.tasks set
  skip_until = case when skip_until between '1900-01-01' and '9999-12-31' then skip_until end,
  ended_at = case when ended_at between '1900-01-01' and '9999-12-31' then ended_at end,
  auto_dropped_at =
    case when auto_dropped_at between '1900-01-01' and '9999-12-31' then auto_dropped_at end
where skip_until not between '1900-01-01' and '9999-12-31'
  or ended_at not between '1900-01-01' and '9999-12-31'
  or auto_dropped_at not between '1900-01-01' and '9999-12-31';
alter table public.tasks
  add constraint tasks_backup_ok check (
    (session_minutes is null or session_minutes <= 1440)
    and (max_per_day_minutes is null or max_per_day_minutes <= 1440)
    and (deadline is null or (deadline >= '2000-01-01' and deadline < '2100-01-01'))
    and (skip_until is null or skip_until between '1900-01-01' and '9999-12-31')
    and (ended_at is null or ended_at between '1900-01-01' and '9999-12-31')
    and (auto_dropped_at is null or auto_dropped_at between '1900-01-01' and '9999-12-31')
  );

-- task_units: una parte de 1 a 60 000 minutos (como el editor)
update public.task_units set estimate_minutes = least(greatest(estimate_minutes, 1), 60000)
  where estimate_minutes not between 1 and 60000;
update public.task_units set done_at = null
  where done_at not between '1900-01-01' and '9999-12-31';
alter table public.task_units
  add constraint task_units_backup_ok check (
    estimate_minutes between 1 and 60000
    and (done_at is null or done_at between '1900-01-01' and '9999-12-31')
  );

-- invites.email y deleted_rows.row_key: sin tope aceptaban 10 KB. Un correo de más de 320
-- caracteres no existe, y una lápida de más de 2000 no apunta a ninguna fila (son de 14 días).
delete from public.invites where length(email) > 320;
alter table public.invites
  add constraint invites_email_length check (length(email) <= 320);
delete from public.deleted_rows where length(row_key) > 2000;
alter table public.deleted_rows
  add constraint deleted_rows_key_length check (length(row_key) <= 2000);
