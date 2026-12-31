begin;
create extension if not exists pgtap with schema extensions;
-- Start from an app without accounts: the local seed's test account would own it.
delete from auth.users where email = 'prueba@critical.test';
delete from private.app_config where key = 'owner';
select plan(7);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'a1@test.local'),
  ('00000000-0000-0000-0000-0000000000a2', 'a2@test.local');
insert into private.app_config (key, value) values ('owner', '00000000-0000-0000-0000-0000000000a1')
on conflict (key) do update set value = excluded.value;

set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-0000000000a1"}';
select throws_ok($$ select public.agent_user('h') $$, '42501', null, 'users cannot look up tokens');
select throws_ok(
  $$ select public.set_agent_token('00000000-0000-0000-0000-0000000000a1', 'h') $$,
  '42501', null, 'nor set one without the server'
);

reset role;
set local role service_role;
select public.set_agent_token('00000000-0000-0000-0000-0000000000a1', 'h1');
select is(public.agent_user('h1'), '00000000-0000-0000-0000-0000000000a1'::uuid, 'token finds its user');
select is(public.widget_user('h1'), null, 'it is not a widget token');
select public.set_agent_token('00000000-0000-0000-0000-0000000000a1', 'h2');
select is(public.agent_user('h1'), null, 'a new token replaces the old one');
select public.revoke_agent_token('00000000-0000-0000-0000-0000000000a1');
select is(public.agent_user('h2'), null, 'revoked');
select public.set_agent_token('00000000-0000-0000-0000-0000000000a2', 'h3');
select is(public.agent_user('h3'), null, 'nobody''s once the account is not invited');

select * from finish();
rollback;
