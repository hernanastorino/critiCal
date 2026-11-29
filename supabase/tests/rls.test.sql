begin;
create extension if not exists pgtap with schema extensions;
-- Start from an app without accounts: the local seed's test account would own it.
delete from auth.users where email = 'prueba@critical.test';
delete from private.app_config where key = 'owner';
select plan(17);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'a@test.local'),
  ('00000000-0000-0000-0000-00000000000b', 'b@test.local');
-- The first account owns the app; the second needs an invitation, matched to its
-- Google identity.
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('google-b', '00000000-0000-0000-0000-00000000000b', '{"email": "b@test.local"}', 'google');
insert into public.invites (email) values ('b@test.local');

-- User A creates data.
set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-00000000000a"}';
insert into public.activities (id, name, color)
  values ('00000000-0000-0000-0000-0000000000a1', 'Matemática', '#FF8800');
insert into public.tasks (activity_id, title, min_minutes)
  select id, 'Práctico 5', 60 from public.activities;
insert into public.check_ins (block_id, task_id, status)
  select 'b1', id, 'done' from public.tasks;
select lives_ok($$ insert into public.check_ins (block_id, task_id, status) select 'b1', id, 'retired' from public.tasks $$, 'a record can be retired (undo adds a record)');

select lives_ok($$ insert into public.check_ins (block_id, task_id, status, origin) select 'b2', id, 'missed', 'slept' from public.tasks $$, 'a «dormías» record can be written');
select throws_ok($$ insert into public.check_ins (block_id, task_id, status, origin) select 'b3', id, 'missed', 'other' from public.tasks $$, '23514', null, 'an unknown origin is refused');

select is((select count(*)::int from public.tasks), 1, 'A sees own task');

-- User B sees nothing of A and cannot write as A.
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-00000000000b"}';
select is((select count(*)::int from public.activities), 0, 'B cannot see A activities');
select is((select count(*)::int from public.check_ins), 0, 'B cannot see A check-ins');
select throws_ok(
  $$ insert into public.activities (user_id, name, color)
     values ('00000000-0000-0000-0000-00000000000a', 'x', '#000000') $$,
  '42501', null, 'B cannot insert rows for A'
);
select throws_ok(
  $$ insert into public.tasks (activity_id, title)
     values ('00000000-0000-0000-0000-0000000000a1', 'x') $$,
  '23503', null, 'B cannot attach a task to A activity'
);
select throws_ok(
  $$ select * from private.oauth_tokens $$,
  '42501', null, 'tokens are not reachable through the API'
);

-- Check-ins are append-only.
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-00000000000a"}';
select throws_ok($$ update public.check_ins set status = 'missed' $$, '42501', null, 'check-ins cannot be edited');
select throws_ok($$ delete from public.check_ins $$, '42501', null, 'check-ins cannot be deleted');
select is((select paused from public.tasks), false, 'silos start unpaused');

-- Deleting a silo entirely takes its check-ins along, only for its owner.
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-00000000000b"}';
delete from public.tasks;
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-00000000000a"}';
select is((select count(*)::int from public.tasks), 1, 'B cannot delete A tasks');
select lives_ok($$ delete from public.tasks $$, 'A can delete a silo that has check-ins');
select is((select count(*)::int from public.check_ins), 0, 'its check-ins go with it');

select ok(
  has_table_privilege('authenticated', 'public.tasks', 'INSERT'),
  'authenticated can write tasks (rows still filtered by RLS)'
);
select ok(
  not has_table_privilege('authenticated', 'public.check_ins', 'UPDATE'),
  'authenticated has no UPDATE on check-ins'
);
select * from finish();
rollback;
