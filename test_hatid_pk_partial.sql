-- Run on its own after supabase_hatid_pk_partial.sql. Ends in an error on purpose ("RESULT: ..."), so nothing is saved.
do $$ declare r text := ''; v_admin uuid; o1 uuid; o2 uuid; v pk_visits; h pk_holds; o pk_orders; n int; s numeric; ph text[]; e text; d date := (now() at time zone 'Asia/Manila')::date;
begin
  select id into v_admin from job_staff where role = 'admin' and active and companies is null limit 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  insert into pk_orders (company, site, kind, so_no, client_name, pickup_date, status, lines) values ('MSSI','plant1','scheduled','ZZ-PART-1','ZZ CLIENT', d, 'in_queue',
    '[{"i":0,"desc":"Pearl Slab","qty":3,"unit":"pc","amount":3000,"taken":0,"want":true},{"i":1,"desc":"MSSI Service cabinet door","qty":4,"unit":"pc","amount":400,"taken":0,"want":true}]') returning id into o1;
  insert into pk_orders (company, site, kind, so_no, client_name, pickup_date, status, lines) values ('MSSI','plant1','scheduled','ZZ-PART-2','ZZ CLIENT', d, 'in_queue',
    '[{"i":0,"desc":"Grey Slab","qty":1,"unit":"pc","amount":10,"taken":0,"want":true}]') returning id into o2;
  insert into pk_visits (site, company, series, queue_day, queue_no, label, client_name, status, arrived_at, notified_at, accepted_at, ready_at, so_count, counted)
    values ('plant1','MSSI','C', d, 998, 'ZZ-998','ZZ CLIENT','ready', now(), now(), now(), now(), 1, true) returning * into v;
  insert into pk_visit_orders (visit_id, order_id, si_no) values (v.id, o1, '1');
  ph := array['pickups/'||v.id||'/a.jpg','pickups/'||v.id||'/b.jpg','pickups/'||v.id||'/c.jpg'];
  -- 3 slabs at Steintek; 3 of 4 doors loaded, 1 damaged
  v := pk_step(v.id, 'loaded', ph, jsonb_build_object(o1::text, '{"0":0,"1":3}'::jsonb, '_hold', jsonb_build_object(o1::text, '{"0":{"k":"slab","q":3}}'::jsonb), '_why', jsonb_build_object(o1::text, '{"1":"Damaged, to be replaced"}'::jsonb)));
  select * into o from pk_orders where id = o1;
  r := r || case when o.status = 'balance' and not o.hold_only and o.lines->1->>'why' = 'Damaged, to be replaced' and (o.lines->1->>'taken')::numeric = 3 and not (o.lines->0 ? 'why') then ' ok' else ' FAIL' end || '-damaged';
  select count(*) into n from pk_events where order_id = o1 and kind = 'not_available' and notes like '1 × MSSI Service cabinet door — Damaged%'; r := r || case when n = 1 then ' ok' else ' FAIL' end || '-log';
  select string_agg(body, ' || ') into e from job_outbox where body like '%ZZ-PART-1%'; r := r || ' msg[' || coalesce(e, 'none') || ']';
  -- 1 of 3 slabs loaded, rest keeps waiting with a note
  select * into h from pk_holds where order_id = o1;
  h := pk_hold_close(h.id, '{"0":1,"_note":"2 still being cut"}', ph[1:1]); select * into o from pk_orders where id = o1;
  r := r || case when h.status = 'waiting' and h.note = '2 still being cut' and (o.lines->0->>'hold')::numeric = 2 then ' ok' else ' FAIL' end || '-waits';
  -- 1 more loaded, the last is not available
  h := pk_hold_close(h.id, '{"0":1,"_rest":"Slab not available"}', ph[2:2]); select * into o from pk_orders where id = o1; select sales into s from pk_visit_orders where visit_id = v.id and order_id = o1;
  r := r || case when h.status = 'returned' and h.closed_at is not null and (h.lines->0->>'loaded')::numeric = 2 and o.status = 'balance' and not o.hold_only and (o.lines->0->>'taken')::numeric = 2 and not (o.lines->0 ? 'hold')
    and o.lines->0->>'why' = 'Slab not available' and s = 2300 then ' ok' else format(' FAIL(%s %s %s %s)', h.status, o.status, s, o.lines) end || '-partial';
  -- _rest is ignored when everything was loaded; nothing loaded is refused
  -- later pick-up of the balance: the reason goes away and the SO closes
  insert into pk_visits (site, company, series, queue_day, queue_no, label, status, arrived_at, ready_at, so_count, counted, is_balance) values ('plant1','MSSI','C', d, 999, 'ZZ-999','ready', now(), now(), 1, false, true) returning * into v;
  insert into pk_visit_orders (visit_id, order_id, si_no) values (v.id, o1, '2'); update pk_orders set status = 'in_queue' where id = o1;
  v := pk_step(v.id, 'loaded', ph, jsonb_build_object(o1::text, '{"0":1,"1":1}'::jsonb)); select * into o from pk_orders where id = o1;
  r := r || case when o.status = 'done' and not (o.lines->0 ? 'why') and not (o.lines->1 ? 'why') then ' ok' else ' FAIL' end || '-later';
  -- nothing loaded because the only slab is not available: no photos asked; without a reason they are
  insert into pk_visits (site, company, series, queue_day, queue_no, label, status, arrived_at, ready_at, so_count, counted) values ('plant1','MSSI','C', d, 997, 'ZZ-997','ready', now(), now(), 1, true) returning * into v;
  insert into pk_visit_orders (visit_id, order_id, si_no) values (v.id, o2, '3');
  begin perform pk_step(v.id, 'loaded', null, jsonb_build_object(o2::text, '{"0":0}'::jsonb)); r := r || ' FAIL-photos'; exception when others then r := r || ' ok-photos'; end;
  v := pk_step(v.id, 'loaded', null, jsonb_build_object(o2::text, '{"0":0}'::jsonb, '_why', jsonb_build_object(o2::text, '{"0":"Slab not available"}'::jsonb))); select * into o from pk_orders where id = o2;
  select count(*) into n from pk_holds where order_id = o2;
  r := r || case when v.status = 'done' and o.status = 'balance' and not o.hold_only and n = 0 then ' ok' else ' FAIL' end || '-nothing';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true); execute 'set local role anon';
  begin perform pk_hold_return(h.id, 'x'); r := r || ' FAIL-anon'; exception when insufficient_privilege then r := r || ' ok-anon'; end;
  execute 'reset role'; execute 'set local role authenticated';
  begin perform pk_why_apply(v, o, '[]', '{}'); r := r || ' FAIL-inner'; exception when insufficient_privilege then r := r || ' ok-inner'; end;
  execute 'reset role';
  raise exception 'RESULT:%', r;
end $$;
