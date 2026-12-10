-- HATID 2026-12-10: a driver set up in Fleet (or typed) who has no HATID account can drive any truck, company-owned too.
-- Before: job_trip_update refused to lock a company-owned truck's load unless a driver WITH an account was assigned.
-- Only that one condition changes; every other check on locking stays. Safe to run again.
do $$
declare d text; old text := 'and not (coalesce(t.fleet_type, '''') <> ''company_owned'' and exists (select 1 from truck_crews c where c.truck_id = p_truck and c.work_date = p_date and nullif(btrim(c.driver), '''') is not null)) then';
        new text := 'and not exists (select 1 from truck_crews c where c.truck_id = p_truck and c.work_date = p_date and nullif(btrim(c.driver), '''') is not null) then';
begin
  d := pg_get_functiondef('public.job_trip_update(date,uuid,integer,jsonb)'::regprocedure);
  if position(new in d) > 0 then return; end if;
  if position(old in d) = 0 then raise exception 'job_trip_update changed: driver check not found'; end if;
  execute replace(d, old, new);
end $$;
