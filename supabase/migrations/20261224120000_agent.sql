-- The assistant (Claude, over /api/mcp): one personal token per user, stored only as a
-- SHA-256 hash. Apart from the widget's, which can only read.
create table private.agent_tokens (
  user_id uuid primary key references auth.users on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now()
);

create function public.set_agent_token(p_user uuid, p_hash text)
returns void language sql security definer set search_path = '' as $$
  insert into private.agent_tokens (user_id, token_hash) values (p_user, p_hash)
  on conflict (user_id) do update set token_hash = excluded.token_hash, created_at = now();
$$;

create function public.revoke_agent_token(p_user uuid)
returns void language sql security definer set search_path = '' as $$
  delete from private.agent_tokens where user_id = p_user;
$$;

/** Whose token it is; nobody's once the account is no longer invited. */
create function public.agent_user(p_hash text)
returns uuid language sql security definer stable set search_path = '' as $$
  select user_id from private.agent_tokens
  where token_hash = p_hash and private.invited(user_id);
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'set_agent_token(uuid, text)', 'revoke_agent_token(uuid)', 'agent_user(text)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- «Revocar todo» forgets this token too (the rest is as in 20261107000000_delete_account).
create or replace function public.revoke_connections(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets
  where id in (select secret_id from private.oauth_tokens where user_id = p_user);
  delete from private.oauth_tokens where user_id = p_user;
  delete from public.google_channels where user_id = p_user;
  delete from private.widget_tokens where user_id = p_user;
  delete from private.agent_tokens where user_id = p_user;
  -- Imported events would go stale without their connection.
  delete from public.calendar_events where user_id = p_user;
  delete from public.calendars where user_id = p_user;
  update public.settings set google_plan_calendar = null where user_id = p_user;
end $$;
