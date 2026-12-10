-- Run on its own, after both supabase_hatid_truckers*.sql files. Ends in an error on purpose ("RESULT: ..."), so nothing is saved.
do $$ declare r text := ''; v_admin uuid; v_drv uuid; v_pool uuid; v_t uuid[]; v_tr uuid; v_tr2 uuid; o jsonb; tok text; h jsonb; hp jsonb; q uuid; a uuid;
  v_day date := (now() at time zone 'Asia/Manila')::date; d1 date; d2 date; n int; m int;
begin
  d1 := v_day + 1; d2 := v_day + 2;
  select id into v_admin from job_staff where role = 'admin' and active and companies is null limit 1;
  select id into v_drv from job_staff s where role = 'field' and active and not exists (select 1 from job_truck_drivers x where x.staff_id = s.id and x.day = d1) limit 1;
  select pool_id, array_agg(id order by label) into v_pool, v_t from trucks k where removed_at is null and status <> 'retired' and fleet_type = '3pl'
    and not exists (select 1 from jobs j where j.truck_id = k.id and j.scheduled_date >= v_day) and not exists (select 1 from truck_availability x where x.truck_id = k.id and x.date_to >= v_day)
    and not exists (select 1 from trucker_trucks x where x.truck_id = k.id) and not exists (select 1 from job_truck_drivers x where x.truck_id = k.id and x.day >= v_day)
    group by pool_id having count(*) >= 3 limit 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_tr := tk_admin_save(null, v_pool, 'ZZ Test Trucker', null, null, true, v_t[1:2]); v_tr2 := tk_admin_save(null, v_pool, 'ZZ Other', null, null, true, v_t[3:3]);
  o := tk_admin_user(null, v_tr, 'owner', 'ZZ Owner', null, 'zz@owner.test', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true); execute 'set local role anon';
  tok := tk_login('zz@owner.test', o->>'passcode')->>'token';
  r := r || case when (tk_set_off(tok, v_t[1], d1, d1, 'breakdown', null)->>'ok')::bool then ' FAIL' else ' ok' end || '-before-passcode';
  perform tk_set_pass(tok, o->>'passcode', '739105');
  r := r || case when (tk_set_off(tok, v_t[3], d1, d1, 'breakdown', null)->>'ok')::bool or (tk_set_driver(tok, v_t[3], d1, 'X', '09170001111')->>'ok')::bool then ' FAIL' else ' ok' end || '-foreign-truck';
  r := r || case when (tk_set_off(tok, v_t[1], v_day - 1, d1, 'breakdown', null)->>'ok')::bool then ' FAIL' else ' ok' end || '-past-date';
  begin perform tk_admin_decide(gen_random_uuid(), true, null); r := r || ' FAIL-anon-decide'; exception when insufficient_privilege then r := r || ' ok-anon-decide'; end;
  begin perform tk_admin_preview(v_tr, null); r := r || ' FAIL-anon-preview'; exception when insufficient_privilege then r := r || ' ok-anon-preview'; end;
  execute 'reset role';
  insert into jobs (quotation_serial, company, client_name, address, client_phone, scheduled_date, status, truck_id, trip_no, job_type)
    select 'ZZ-OWN', p.companies[1], 'SECRET CLIENT', 'SECRET ADDRESS', '0999', d1, 'scheduled', v_t[1], 9, (select job_type from jobs where job_type is not null limit 1) from logistics_pools p where p.id = v_pool;
  select count(*) into m from job_notifications where kind = 'trucker_off';
  execute 'set local role anon';
  h := tk_set_off(tok, v_t[1], d1, d2, 'breakdown', 'engine');
  r := r || case when (h->>'deliveries')::int = 1 then ' ok' else ' FAIL' end || '-off-counts-delivery';
  r := r || case when (tk_set_off(tok, v_t[1], d2, d2, 'maintenance', null)->>'ok')::bool then ' FAIL' else ' ok' end || '-overlap';
  h := tk_home(tok); r := r || case when h::text ~ 'SECRET|ZZ-OWN|0999' then ' FAIL' else ' ok' end || '-no-client-data';
  execute 'reset role';
  select count(*) - m into n from job_notifications where kind = 'trucker_off';
  r := r || case when n > 0 and exists (select 1 from jobs where quotation_serial = 'ZZ-OWN' and truck_id = v_t[1] and scheduled_date = d1 and status = 'scheduled') then ' ok' else ' FAIL' end || '-office-told-' || n || '-nothing-moved';
  insert into truck_availability (truck_id, date_from, date_to, reason) values (v_t[2], d1, d1, 'maintenance') returning id into a;
  execute 'set local role anon';
  r := r || case when (tk_clear_off(tok, a)->>'ok')::bool then ' FAIL' else ' ok' end || '-office-entry-kept';
  select (x->>'id')::uuid into a from jsonb_array_elements(h->'trucks') t, jsonb_array_elements(t->'offs') x where t->>'id' = v_t[1]::text;
  r := r || case when (tk_clear_off(tok, a)->>'ok')::bool then ' ok' else ' FAIL' end || '-available-again';
  -- driver: straight away while the load is open, a request once it is locked
  h := tk_set_driver(tok, v_t[1], d1, 'ZZ New Man', '0917 000 2222'); r := r || case when (h->>'ok')::bool and not h ? 'asked' then ' ok' else ' FAIL' end || '-driver-direct';
  execute 'reset role';
  r := r || case when exists (select 1 from truck_crews where truck_id = v_t[1] and work_date = d1 and driver = 'ZZ New Man') then ' ok' else ' FAIL' end || '-driver-saved';
  insert into job_truck_drivers (truck_id, day, staff_id) values (v_t[2], d1, v_drv);
  insert into job_trips (truck_id, trip_date, trip_no, load_locked_at) values (v_t[1], d1, 9, now()) on conflict (truck_id, trip_date, trip_no) do update set load_locked_at = now();
  execute 'set local role anon';
  r := r || case when tk_set_driver(tok, v_t[1], d1, 'ZZ Third Man', '09170003333')->>'asked' = 'true' then ' ok' else ' FAIL' end || '-locked-asks';
  r := r || case when tk_set_driver(tok, v_t[2], d1, 'ZZ Fourth Man', '09170004444')->>'asked' = 'true' then ' ok' else ' FAIL' end || '-office-driver-asks';
  h := tk_home(tok); execute 'reset role';
  r := r || case when exists (select 1 from truck_crews where truck_id = v_t[1] and work_date = d1 and driver = 'ZZ New Man') then ' ok' else ' FAIL' end || '-unchanged-until-approved';
  -- office
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_drv, 'role', 'authenticated')::text, true); execute 'set local role authenticated';
  begin perform tk_admin_preview(v_tr, (o->>'id')::uuid); r := r || ' FAIL-staffdriver-preview'; exception when others then r := r || ' ok-staffdriver-preview'; end;
  execute 'reset role'; select id into q from trucker_requests where truck_id = v_t[1] and status = 'pending'; select id into a from trucker_requests where truck_id = v_t[2] and status = 'pending';
  execute 'set local role authenticated';
  begin perform tk_admin_decide(q, true, null); r := r || ' FAIL-staffdriver-decide'; exception when others then r := r || ' ok-staffdriver-decide'; end;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  hp := tk_admin_preview(v_tr, (o->>'id')::uuid); r := r || case when hp = h then ' ok' else ' FAIL' end || '-preview-identical';
  perform tk_admin_decide(q, true, null); perform tk_admin_decide(a, true, null);
  begin perform tk_admin_decide(q, true, null); r := r || ' FAIL-twice'; exception when others then r := r || ' ok-not-twice'; end;
  execute 'reset role';
  r := r || case when exists (select 1 from truck_crews where truck_id = v_t[1] and work_date = d1 and driver = 'ZZ Third Man') then ' ok' else ' FAIL' end || '-approved';
  r := r || case when exists (select 1 from truck_crews where truck_id = v_t[2] and work_date = d1 and driver = 'ZZ Fourth Man') and not exists (select 1 from job_truck_drivers where truck_id = v_t[2] and day = d1) then ' ok' else ' FAIL' end || '-office-driver-replaced';
  raise exception 'RESULT:%', r;
end $$;
