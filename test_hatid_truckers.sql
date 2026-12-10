-- Run right after supabase_hatid_truckers.sql in the SAME batch. Always ends in an error on purpose, so nothing is saved.
do $$ declare r text := ''; v_admin uuid; v_drv uuid; v_pool uuid; v_t uuid[]; v_tr uuid; v_tr2 uuid; o jsonb; d jsonb; tok text; dtok text; h jsonb; e text; v_day date := (now() at time zone 'Asia/Manila')::date; i int; n int;
begin
  select id into v_admin from job_staff where role = 'admin' and active and companies is null limit 1;
  select id into v_drv from job_staff where role = 'field' and active limit 1;
  select pool_id, array_agg(id order by label) into v_pool, v_t from trucks where removed_at is null and fleet_type = '3pl' group by pool_id having count(*) >= 3 limit 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  v_tr := tk_admin_save(null, v_pool, 'ZZ Test Trucker', null, null, true, v_t[1:2]);
  v_tr2 := tk_admin_save(null, v_pool, 'ZZ Other', null, null, true, v_t[3:3]);
  begin perform tk_admin_save(null, v_pool, 'ZZ Third', null, null, true, v_t[1:1]); r := r || ' FAIL-truck-twice'; exception when others then r := r || ' ok-truck-twice'; end;
  o := tk_admin_user(null, v_tr, 'owner', 'ZZ Owner', null, 'ZZ@owner.test', true);
  d := tk_admin_user(null, v_tr, 'driver', 'ZZ Driver', '0917 000 1111', null, true);
  begin perform tk_admin_user(null, v_tr2, 'driver', 'X', '+63 917 000 1111', null, true); r := r || ' FAIL-dup-phone'; exception when others then r := r || ' ok-dup-phone'; end;
  begin perform count(*) from trucker_users; r := r || ' FAIL-table-open'; exception when insufficient_privilege then r := r || ' ok-table-closed'; end;
  begin perform tk_session('x'); r := r || ' FAIL-helper-open'; exception when insufficient_privilege then r := r || ' ok-helper-closed'; end;
  -- a driver on staff may not manage
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_drv, 'role', 'authenticated')::text, true);
  r := r || case when tk_admin_list() = '[]' then ' ok-staffdriver-list' else ' FAIL-staffdriver-list' end;
  begin perform tk_admin_reset((o->>'id')::uuid); r := r || ' FAIL-staffdriver-reset'; exception when others then r := r || ' ok-staffdriver-reset'; end;
  execute 'reset role';
  -- deliveries: one on each of the two trucks (driver on truck 1 only) and one on the other trucker's truck
  insert into truck_crews (truck_id, work_date, driver, contact_no) values (v_t[1], v_day, 'someone', '+639170001111'), (v_t[2], v_day, 'Other Man', null), (v_t[3], v_day, 'ZZ Driver', '09170001111')
    on conflict (truck_id, work_date) do update set driver = excluded.driver, contact_no = excluded.contact_no;
  alter table jobs disable trigger user;
  insert into jobs (quotation_serial, company, client_name, address, client_phone, scheduled_date, status, truck_id, trip_no, job_type)
    select 'ZZ-' || g, p.companies[1], 'SECRET CLIENT ' || g, 'SECRET ADDRESS', '0999', v_day, 'scheduled', v_t[g], 9, (select job_type from jobs where job_type is not null limit 1) from generate_series(1,3) g, logistics_pools p where p.id = v_pool;
  alter table jobs enable trigger user;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true); execute 'set local role anon';
  begin perform tk_admin_list(); r := r || ' FAIL-anon-admin'; exception when insufficient_privilege then r := r || ' ok-anon-admin'; end;
  begin perform count(*) from trucker_sessions; r := r || ' FAIL-anon-table'; exception when insufficient_privilege then r := r || ' ok-anon-table'; end;
  h := tk_login('zz@OWNER.test', o->>'passcode'); tok := h->>'token';
  r := r || case when (h->>'ok')::bool and (h->>'must_change')::bool then ' ok-owner-login' else ' FAIL-owner-login' end;
  h := tk_home(tok); r := r || case when h ? 'trucks' then ' FAIL-before-change' else ' ok-before-change' end;
  r := r || case when (tk_set_pass(tok, o->>'passcode', '123456')->>'ok')::bool then ' FAIL-easy' else ' ok-easy-refused' end;
  r := r || case when (tk_set_pass(tok, o->>'passcode', '739105')->>'ok')::bool then ' ok-changed' else ' FAIL-changed' end;
  h := tk_home(tok);
  r := r || case when jsonb_array_length(h->'trucks') = 2 then ' ok-owner-2-trucks' else ' FAIL-owner-trucks ' || jsonb_array_length(h->'trucks') end;
  r := r || case when h::text ~ 'SECRET|ZZ-|0999' then ' FAIL-owner-sees-client' else ' ok-owner-no-client' end;
  dtok := tk_login('0917-000-1111', d->>'passcode')->>'token'; perform tk_set_pass(dtok, d->>'passcode', '804217');
  h := tk_home(dtok);
  r := r || case when h::text like '%SECRET CLIENT 1%' and h::text !~ 'CLIENT (2|3)' and h->'trucks' = '[]' then ' ok-driver-own-only' else ' FAIL-driver ' || left(h::text, 600) end;
  r := r || case when tk_home('bogus')->>'signed_out' = 'true' and tk_home(null)->>'signed_out' = 'true' then ' ok-bogus' else ' FAIL-bogus' end;
  for i in 1..5 loop perform tk_login('09170001111', '000000'); end loop;
  r := r || case when (tk_login('09170001111', '804217')->>'ok')::bool then ' FAIL-lock' else ' ok-lock' end;
  r := r || case when tk_login('09170001111', '1') = tk_login('nobody@x.y', '1') then ' ok-same-answer' else ' FAIL-same-answer' end;
  execute 'reset role'; perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true); execute 'set local role authenticated';
  e := tk_admin_reset((d->>'id')::uuid);
  r := r || case when tk_home(dtok)->>'signed_out' = 'true' and (tk_login('09170001111', e)->>'ok')::bool then ' ok-reset' else ' FAIL-reset' end;
  perform tk_admin_save(v_tr, v_pool, 'ZZ Test Trucker', null, null, false, v_t[1:2]);
  r := r || case when tk_home(tok)->>'signed_out' = 'true' and not (tk_login('zz@owner.test','739105')->>'ok')::bool then ' ok-switched-off' else ' FAIL-switched-off' end;
  raise exception 'RESULT:%', r;
end $$;
