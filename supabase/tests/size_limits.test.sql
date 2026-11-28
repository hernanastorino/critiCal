begin;
create extension if not exists pgtap with schema extensions;
delete from auth.users where email = 'prueba@critical.test';
delete from private.app_config where key = 'owner';
select plan(15);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'e1@test.local');

set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-0000000000e1"}';
insert into public.activities (id, name, color)
values ('00000000-0000-0000-0000-0000000000a1', 'Física', '#0A72FF');
insert into public.tasks (id, activity_id, title)
values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'Parcial');

select lives_ok(
  $$ insert into public.tasks (activity_id, title, estimate_minutes, sessions_per_week)
     values ('00000000-0000-0000-0000-0000000000a1', repeat('x', 300), 60000, 168) $$,
  'values at the limit fit'
);
select throws_ok(
  $$ insert into public.tasks (activity_id, title)
     values ('00000000-0000-0000-0000-0000000000a1', repeat('x', 3000000)) $$,
  '23514', null, 'a 3 MB task title is refused'
);
select throws_ok(
  $$ update public.tasks set estimate_minutes = 100001 $$,
  '23514', null, 'minutes over the limit are refused'
);
select throws_ok(
  $$ update public.tasks set sessions_per_week = 169 $$,
  '23514', null, 'more sessions than hours in a week are refused'
);
select throws_ok(
  $$ insert into public.task_units (task_id, title, estimate_minutes)
     values ('00000000-0000-0000-0000-0000000000b1', repeat('x', 301), 30) $$,
  '23514', null, 'a long part title is refused'
);
select throws_ok(
  $$ update public.activities set name = repeat('x', 301) $$,
  '23514', null, 'a long activity name is refused'
);
select throws_ok(
  $$ update public.activities set aliases = array_fill('a'::text, array[51]) $$,
  '23514', null, 'too many aliases are refused'
);
select throws_ok(
  $$ update public.activities set aliases = array[repeat('a', 501)] $$,
  '23514', null, 'aliases longer than the field are refused'
);
select throws_ok(
  $$ insert into public.places (name, address) values ('Casa', repeat('x', 201)) $$,
  '23514', null, 'a long address is refused'
);
select throws_ok(
  $$ insert into public.places (name, lat) values ('Casa', 91) $$,
  '23514', null, 'a latitude out of range is refused'
);
select throws_ok(
  $$ insert into public.calendar_events (source, external_id, title, start_at, end_at)
     values ('google', 'e1', repeat('x', 301), now(), now()) $$,
  '23514', null, 'a long event title is refused'
);
select throws_ok(
  $$ insert into public.calendars (source, external_id, name)
     values ('google', 'c1', repeat('x', 301)) $$,
  '23514', null, 'a long calendar name is refused'
);
select throws_ok(
  $$ insert into public.check_ins (block_id, task_id, status, note)
     values ('b', '00000000-0000-0000-0000-0000000000b1', 'done', repeat('x', 1001)) $$,
  '23514', null, 'a long check-in note is refused'
);
select throws_ok(
  $$ insert into public.proposals (kind, payload)
     values ('x', to_jsonb(repeat('x', 300000))) $$,
  '23514', null, 'a huge proposal payload is refused'
);
select lives_ok(
  $$ insert into public.calendar_events (source, external_id, title, start_at, end_at, location)
     values ('google', 'e2', repeat('x', 300), now(), now(), repeat('y', 500)) $$,
  'an event at the limits fits'
);

select * from finish();
rollback;
