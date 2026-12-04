-- HATID: Load Checker photos — at least 3, no upper limit (Rommel 2026-12-04).
-- Removes the "5 photos at most" check from job_trip_update; the 3-photo minimum stays.
-- Driver delivery photos and pick-up release photos are unchanged (3 to 5).
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.job_trip_update(date,uuid,integer,jsonb)'::regprocedure);
  n := replace(d, E'    if cardinality(ph) > 5 then raise exception ''5 photos at most'' using errcode = ''P0001''; end if;\n', '');
  if n = d then raise exception 'max-5 check not found'; end if;
  execute n;
end $$;
