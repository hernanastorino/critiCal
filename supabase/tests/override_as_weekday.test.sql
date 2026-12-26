begin;
create extension if not exists pgtap with schema extensions;
delete from auth.users where email = 'prueba@critical.test';
delete from private.app_config where key = 'owner';
select plan(3);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'e1@test.local');

set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-0000000000e1"}';
insert into public.day_overrides (date, as_weekday) values ('2026-12-02', 0);
select is(
  (select as_weekday::int from public.day_overrides where date = '2026-12-02'), 0,
  'a day keeps which weekday it is lived as'
);
select lives_ok(
  $$ insert into public.day_overrides (date, wake) values ('2026-12-03', 480) $$,
  'it is optional'
);
select throws_ok(
  $$ update public.day_overrides set as_weekday = 7 where date = '2026-12-02' $$,
  '23514', null, 'only days of the week'
);

select * from finish();
rollback;
