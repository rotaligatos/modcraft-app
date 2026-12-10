-- Run on its own after supabase_hatid_pk_holds.sql. Ends in an error on purpose ("RESULT: ..."), so nothing is saved.
do $$ declare r text := ''; v_admin uuid; o1 uuid; o2 uuid; o3 uuid; v pk_visits; vid uuid; h pk_holds; h2 pk_holds; o pk_orders; n int; m int; s numeric; m1 numeric; ph text[]; e text;
  d date := (now() at time zone 'Asia/Manila')::date;
begin
  select id into v_admin from job_staff where role = 'admin' and active and companies is null limit 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  insert into pk_orders (company, site, kind, so_no, client_name, pickup_date, status, lines) values ('MSSI','plant1','scheduled','ZZ-HOLD-1','ZZ CLIENT', d, 'in_queue',
    '[{"i":0,"desc":"18mm White Plywood","qty":10,"unit":"pc","amount":1000,"taken":0,"want":true},{"i":1,"desc":"Calacatta Slab 3.05x0.76m","qty":2,"unit":"pc","amount":4000,"taken":0,"want":true}]') returning id into o1;
  insert into pk_orders (company, site, kind, so_no, client_name, pickup_date, status, lines) values ('MSSI','plant1','scheduled','ZZ-HOLD-2','ZZ CLIENT', d, 'in_queue',
    '[{"i":0,"desc":"18mm White Plywood","qty":5,"unit":"pc","amount":500,"taken":0,"want":true},{"i":1,"desc":"MSSI Service","qty":1,"unit":"lot","amount":900,"taken":0,"want":true}]') returning id into o2;
  insert into pk_visits (site, company, series, queue_day, queue_no, label, client_name, status, arrived_at, notified_at, accepted_at, ready_at, so_count, counted)
    values ('plant1','MSSI','C', d, 998, 'ZZ-998','ZZ CLIENT','ready', now() - interval '12 min', now(), now(), now(), 2, true) returning * into v;
  vid := v.id;
  insert into pk_visit_orders (visit_id, order_id, si_no) values (vid, o1, '1'), (vid, o2, '2');
  ph := array['pickups/'||vid||'/a.jpg','pickups/'||vid||'/b.jpg','pickups/'||vid||'/c.jpg'];
  -- refusals
  begin perform pk_step(vid, 'loaded', ph, jsonb_build_object(o1::text, '{"0":9,"1":0}'::jsonb, o2::text, '{"0":0,"1":0}'::jsonb, '_hold', jsonb_build_object(o1::text, '{"0":{"k":"slab","q":1}}'::jsonb))); r := r || ' FAIL-notslab'; exception when others then r := r || case when sqlerrm like '%not a slab%' then ' ok-notslab' else ' FAIL:' || sqlerrm end; end;
  begin perform pk_step(vid, 'loaded', ph, jsonb_build_object(o1::text, '{"0":1,"1":0}'::jsonb, o2::text, '{}'::jsonb, '_hold', jsonb_build_object(o1::text, '{"0":{"k":"inspect","q":1}}'::jsonb))); r := r || ' FAIL-nosvc'; exception when others then r := r || case when sqlerrm like '%has no MSSI%' then ' ok-nosvc' else ' FAIL:' || sqlerrm end; end;
  begin perform pk_step(vid, 'loaded', null, jsonb_build_object(o1::text, '{"0":10,"1":0}'::jsonb, o2::text, '{"0":0,"1":0}'::jsonb, '_hold', jsonb_build_object(o1::text, '{"1":{"k":"slab","q":2}}'::jsonb))); r := r || ' FAIL-nophoto'; exception when others then r := r || case when sqlerrm like '%photos%' then ' ok-nophoto' else ' FAIL:' || sqlerrm end; end;
  -- SO1: boards loaded, slab at Steintek. SO2: everything being inspected
  v := pk_step(vid, 'loaded', ph, jsonb_build_object(o1::text, '{"0":10,"1":0}'::jsonb, o2::text, '{"0":0,"1":0}'::jsonb,
    '_hold', jsonb_build_object(o1::text, '{"1":{"k":"slab","q":2}}'::jsonb, o2::text, '{"0":{"k":"inspect","q":5},"1":{"k":"inspect","q":1}}'::jsonb)));
  m1 := v.minutes;
  select count(*) into n from pk_holds where visit_id = vid and status = 'waiting'; select count(*) into m from pk_orders where id in (o1,o2) and status = 'balance' and hold_only;
  r := r || case when v.status = 'done' and n = 2 and m = 2 then ' ok' else format(' FAIL(%s %s %s)', v.status, n, m) end || '-released';
  select count(*) into n from pk_events where order_id in (o1,o2) and kind = 'balance'; select count(*) into m from pk_events where order_id in (o1,o2) and kind = 'hold';
  r := r || case when n = 0 and m = 2 then ' ok' else ' FAIL' end || '-log';
  select coalesce(string_agg(body, ' '), '(none)') into e from job_outbox where body like '%ZZ-HOLD%'; r := r || case when e not like '%Still to be picked up%' then ' ok' else ' FAIL' end || '-msg[' || left(e, 260) || ']';
  -- can't cancel / move / queue again / reopen / shrink
  begin update pk_orders set status = 'cancelled' where id = o1; r := r || ' FAIL-cancel'; exception when others then r := r || ' ok-cancel'; end;
  begin update pk_orders set site = 'annex' where id = o1; r := r || ' FAIL-site'; exception when others then r := r || ' ok-site'; end;
  update pk_orders set status = 'open' where id = o1 returning * into o; r := r || case when o.status = 'balance' then ' ok' else ' FAIL' end || '-noreopen';
  begin insert into pk_visit_orders (visit_id, order_id) values ((select id from pk_visits where id <> vid limit 1), o1); r := r || ' FAIL-queue2'; exception when others then r := r || case when sqlerrm like '%no queue number%' then ' ok' else ' FAIL:' || sqlerrm end || '-queue2'; end;
  -- slab: no photo refused, half, then the rest
  select * into h from pk_holds where order_id = o1; select * into h2 from pk_holds where order_id = o2;
  begin perform pk_hold_close(h.id, null, null); r := r || ' FAIL-slabphoto'; exception when others then r := r || ' ok-slabphoto'; end;
  h := pk_hold_close(h.id, '{"1":1}', ph[1:1]); select * into o from pk_orders where id = o1;
  r := r || case when h.status = 'waiting' and o.status = 'balance' and o.hold_only and (o.lines->1->>'hold')::numeric = 1 and (o.lines->1->>'taken')::numeric = 1 then ' ok' else ' FAIL' end || '-half';
  h := pk_hold_close(h.id, null, ph[2:2]); select * into o from pk_orders where id = o1; select sales into s from pk_visit_orders where visit_id = vid and order_id = o1; select * into v from pk_visits where id = vid;
  r := r || case when h.status = 'done' and o.status = 'done' and o.closed_at is not null and not (o.lines->1 ? 'hold') and s = 5000 and v.minutes = m1 then ' ok' else format(' FAIL(%s %s %s)', h.status, o.status, s) end || '-closed';
  begin perform pk_hold_close(h.id, null, ph[1:1]); r := r || ' FAIL-twice'; exception when others then r := r || ' ok-twice'; end;
  -- inspected: returned = ordinary balance
  begin perform pk_hold_return(h2.id, ' '); r := r || ' FAIL-noreason'; exception when others then r := r || ' ok-noreason'; end;
  perform pk_hold_return(h2.id, 'failed inspection'); select * into o from pk_orders where id = o2;
  r := r || case when o.status = 'balance' and not o.hold_only and pk_held_qty(o.lines) = 0 then ' ok' else ' FAIL' end || '-returned';
  -- undo the release: holds go away
  insert into pk_orders (company, site, kind, so_no, client_name, pickup_date, status, lines) values ('MSSI','plant1','scheduled','ZZ-HOLD-3','ZZ CLIENT', d, 'in_queue', '[{"i":0,"desc":"Quartz slab","qty":1,"unit":"pc","amount":10,"taken":0,"want":true}]') returning id into o3;
  insert into pk_visits (site, company, series, queue_day, queue_no, label, status, arrived_at, ready_at, so_count, counted) values ('plant1','MSSI','C', d, 999, 'ZZ-999','ready', now(), now(), 1, true) returning * into v;
  insert into pk_visit_orders (visit_id, order_id, si_no) values (v.id, o3, '3');
  v := pk_step(v.id, 'loaded', null, jsonb_build_object(o3::text, '{"0":0}'::jsonb, '_hold', jsonb_build_object(o3::text, '{"0":{"k":"slab","q":1}}'::jsonb)));
  r := r || case when v.status = 'done' then ' ok' else ' FAIL' end || '-onlyheld-nophotos';
  update pk_visits set status = 'ready' where id = v.id; select * into o from pk_orders where id = o3; select * into h from pk_holds where order_id = o3;
  r := r || case when h.status = 'undone' and pk_held_qty(o.lines) = 0 and not o.hold_only then ' ok' else ' FAIL' end || '-undo';
  -- access
  perform set_config('request.jwt.claims', '{"role":"anon"}', true); execute 'set local role anon';
  begin select count(*) into n from pk_holds; r := r || ' FAIL-anon'; exception when insufficient_privilege then r := r || ' ok-anon'; end;
  begin perform pk_hold_close(h.id, null, ph); r := r || ' FAIL-anonfn'; exception when insufficient_privilege then r := r || ' ok-anonfn'; end;
  execute 'reset role'; execute 'set local role authenticated'; perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  select count(*) into n from pk_holds; r := r || case when n = 0 then ' ok' else ' FAIL' end || '-stranger';
  begin perform pk_hold_unline(h); r := r || ' FAIL-inner'; exception when insufficient_privilege then r := r || ' ok-inner'; end;
  execute 'reset role';
  raise exception 'RESULT:%', r;
end $$;
