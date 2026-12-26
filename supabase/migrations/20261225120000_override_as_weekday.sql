-- «Ese día, como un domingo» (`asWeekday`): the assistant sets it and a backup brings it,
-- but it was never stored, so the next load of the account lost it.
alter table public.day_overrides
  add column if not exists as_weekday smallint check (as_weekday between 0 and 6);
