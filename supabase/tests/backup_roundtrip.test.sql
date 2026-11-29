begin;
create extension if not exists pgtap with schema extensions;
delete from auth.users where email = 'prueba@critical.test';
delete from private.app_config where key = 'owner';
delete from public.invites;
select plan(20);

-- Un respaldo bajado se vuelve a cargar siempre (SPEC §18.27): la base no acepta lo que el
-- import rechaza.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000f1', 'f1@test.local');
insert into public.activities (id, user_id, name, color)
values ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1',
        'Física', '#0A72FF');
insert into public.tasks (id, user_id, activity_id, title)
values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000000a1', 'Parcial');

select lives_ok(
  $$ update public.activities set color = '#aBc123' $$,
  'a #rrggbb colour fits (any case)'
);
select throws_ok($$ update public.activities set color = 'red' $$, '23514', null, 'a named colour is refused');
select throws_ok($$ update public.activities set color = '#FFF' $$, '23514', null, 'a short hex is refused');
select throws_ok($$ update public.activities set color = '#GGGGGG' $$, '23514', null, 'a non-hex colour is refused');
select throws_ok(
  $$ update public.activities set max_session_minutes = 1441 $$,
  '23514', null, 'a session of more than a day is refused'
);
select throws_ok(
  $$ update public.activities set min_block_minutes = 200, max_session_minutes = 100 $$,
  '23514', null, 'a block longer than the session is refused'
);
select throws_ok(
  $$ update public.activities set preferred_start = 600, preferred_end = 600 $$,
  '23514', null, 'a preferred range that ends where it starts is refused'
);
select lives_ok(
  $$ update public.activities set preferred_start = 480, preferred_end = 600 $$,
  'a preferred range fits'
);
select throws_ok(
  $$ update public.tasks set deadline = '2150-01-01' $$,
  '23514', null, 'a deadline in the year 2150 is refused'
);
select throws_ok(
  $$ update public.tasks set deadline = '1990-01-01' $$,
  '23514', null, 'a deadline before 2000 is refused'
);
select lives_ok(
  $$ update public.tasks set deadline = '2031-01-10 12:00+00' $$,
  'a deadline in range fits'
);
select throws_ok(
  $$ update public.tasks set session_minutes = 1441 $$,
  '23514', null, 'a task session of more than a day is refused'
);
select throws_ok(
  $$ update public.tasks set ended_at = '12000-01-01' $$,
  '23514', null, 'an end date past year 9999 is refused'
);
select throws_ok(
  $$ insert into public.task_units (user_id, task_id, title, estimate_minutes)
     values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'p', 0) $$,
  '23514', null, 'a part of 0 minutes is refused'
);
select throws_ok(
  $$ insert into public.task_units (user_id, task_id, title, estimate_minutes)
     values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'p', 60001) $$,
  '23514', null, 'a part of more than 60000 minutes is refused'
);
select lives_ok(
  $$ insert into public.task_units (user_id, task_id, title, estimate_minutes)
     values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'p', 60000) $$,
  'a part at the limit fits'
);

-- Topes de largo que faltaban.
select throws_ok(
  $$ insert into public.invites (email) values (repeat('a', 10000) || '@x.local') $$,
  '23514', null, 'a 10 KB invited email is refused'
);
select lives_ok(
  $$ insert into public.invites (email) values (repeat('a', 300) || '@x.local') $$,
  'an email of 320 characters fits'
);
select throws_ok(
  $$ insert into public.deleted_rows (user_id, table_name, row_key)
     values ('00000000-0000-0000-0000-0000000000f1', 'plan_blocks', repeat('k', 2001)) $$,
  '23514', null, 'a tombstone key over 2000 characters is refused'
);
select lives_ok(
  $$ insert into public.deleted_rows (user_id, table_name, row_key)
     values ('00000000-0000-0000-0000-0000000000f1', 'plan_blocks', repeat('k', 2000)) $$,
  'a tombstone key of 2000 characters fits'
);

select * from finish();
rollback;
