-- HATID pick-up: slabs picked up at Steintek and MSSI / CWLI components being inspected (Rommel, 2026-12-10).
-- Once everything else on the queue number is loaded, Logistics releases it and the clock stops, but the SO stays open
-- until the held item is confirmed loaded. No new queue number, not a no-show. Waiting time is reported separately.
-- Project: HATID (nssviuuagtlvxjvvvagt). Only SOs with a slab or a service/component are affected.

create table if not exists pk_holds (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references pk_visits(id) on delete cascade,
  order_id uuid not null references pk_orders(id) on delete cascade,
  company text not null, site text not null,
  kind text not null check (kind in ('slab','inspect')),
  lines jsonb not null default '[]',            -- [{i, desc, unit, qty, loaded}]
  status text not null default 'waiting' check (status in ('waiting','done','returned','undone')),
  held_at timestamptz not null default now(), held_by uuid, held_name text,
  closed_at timestamptz, closed_by uuid, closed_name text,
  photo_urls text[] not null default '{}', note text,
  unique (visit_id, order_id, kind, held_at)
);
create index if not exists pk_holds_waiting on pk_holds (site, company) where status = 'waiting';
create index if not exists pk_holds_order on pk_holds (order_id);
create index if not exists pk_holds_visit on pk_holds (visit_id);
alter table pk_holds enable row level security;
revoke all on pk_holds from anon, authenticated;
grant select on pk_holds to authenticated;
create policy pk_holds_r on pk_holds for select to authenticated using (pk_sees(company));

alter table pk_orders add column if not exists hold_only boolean not null default false;   -- balance, and all that is left is a held item

-- quantity still free to pick up at the plant (not taken, not held)
create or replace function pk_free_left(p_lines jsonb) returns boolean language sql immutable set search_path to 'public' as $$
  select coalesce(bool_or((l->>'qty')::numeric > coalesce((l->>'taken')::numeric, 0) + coalesce((l->>'hold')::numeric, 0)), false)
    from jsonb_array_elements(coalesce(p_lines, '[]')) l $$;
create or replace function pk_held_qty(p_lines jsonb) returns numeric language sql immutable set search_path to 'public' as $$
  select coalesce(sum(coalesce((l->>'hold')::numeric, 0)), 0) from jsonb_array_elements(coalesce(p_lines, '[]')) l $$;
create or replace function pk_hold_label(p_kind text) returns text language sql immutable set search_path to 'public' as $$
  select case p_kind when 'slab' then 'slab to pick up at Steintek' else 'component being inspected' end $$;

-- nothing can quietly close, move or reload a ticket that has an item on hold
create or replace function pk_hold_guard() returns trigger language plpgsql set search_path to 'public' as $$
declare a numeric := pk_held_qty(old.lines); b numeric := pk_held_qty(new.lines);
begin
  if a > 0 and coalesce(current_setting('hatid.hold', true), '') <> '1' then
    if new.status = 'cancelled' or new.site is distinct from old.site or b < a then
      raise exception 'SO % still has an item on hold (slab at Steintek or component being inspected). Logistics has to finish it first: Pick-up › Logistics › Waiting: slab at Steintek / component inspection.', old.so_no; end if;
    if new.status = 'open' then new.status := 'balance'; end if;
  end if;
  new.hold_only := new.status = 'balance' and b > 0 and not pk_free_left(new.lines);
  return new;
end $$;
create or replace trigger pk_orders_hold_guard before update on pk_orders for each row execute function pk_hold_guard();

-- no queue number when the only thing left is on hold
create or replace function pk_hold_no_queue() returns trigger language plpgsql set search_path to 'public' as $$
declare s text;
begin
  select so_no into s from pk_orders where id = new.order_id and hold_only;
  if s is not null then raise exception 'SO % has nothing left to load here. What is left is on hold and needs no queue number: Logistics marks it loaded.', s; end if;
  return new;
end $$;
create or replace trigger pk_visit_orders_hold before insert on pk_visit_orders for each row execute function pk_hold_no_queue();

-- called by pk_step: p_h = {"<line i>": {"k": "slab"|"inspect", "q": 2}}
create or replace function pk_hold_apply(p_visit pk_visits, p_order pk_orders, p_lines jsonb, p_h jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare me job_staff := pk_me(); l jsonb; x jsonb; q numeric; out_l jsonb := '[]'; s jsonb := '[]'; n jsonb := '[]'; one jsonb; v_svc boolean; k text;
begin
  if p_lines is null or p_h is null or p_h = '{}'::jsonb then return p_lines; end if;
  v_svc := coalesce(p_order.mssi_qt, false) or exists (select 1 from jsonb_array_elements(p_lines) z where z->>'desc' ~* '\m(mssi|services?)\M' and z->>'desc' !~* '\msteintek\M');
  for l in select z from jsonb_array_elements(p_lines) z order by (z->>'i')::int loop
    x := p_h -> (l->>'i');
    q := least(coalesce((x->>'q')::numeric, 0), (l->>'qty')::numeric - (l->>'taken')::numeric - coalesce((l->>'hold')::numeric, 0));
    if x is not null and q > 0 then
      k := x->>'k';
      if k = 'slab' then if l->>'desc' !~* '\mslabs?\M' then raise exception '% is not a slab.', l->>'desc'; end if;
      elsif k = 'inspect' then if not v_svc then raise exception 'SO % has no MSSI or CWLI service.', p_order.so_no; end if;
      else raise exception 'Unknown kind of hold.'; end if;
      one := jsonb_build_object('i', (l->>'i')::int, 'desc', l->>'desc', 'unit', l->>'unit', 'qty', q, 'loaded', 0);
      if k = 'slab' then s := s || one; else n := n || one; end if;
      l := jsonb_set(l, '{hold}', to_jsonb(coalesce((l->>'hold')::numeric, 0) + q));
    end if;
    out_l := out_l || jsonb_build_array(l);
  end loop;
  for k, one in select * from (values ('slab', s), ('inspect', n)) t(a, b) where b <> '[]'::jsonb loop
    insert into pk_holds (visit_id, order_id, company, site, kind, lines, held_by, held_name)
    values (p_visit.id, p_order.id, p_order.company, p_order.site, k, one, auth.uid(), coalesce(me.name, me.email));
    perform pk_log(p_order.id, p_visit.id, 'hold', initcap(left(pk_hold_label(k), 1)) || substr(pk_hold_label(k), 2) || ': '
      || (select string_agg(trim(to_char((z->>'qty')::numeric, 'FM999999990.##')) || ' × ' || (z->>'desc'), '; ') from jsonb_array_elements(one) z) || '. The clock stopped; the SO stays open.');
  end loop;
  return out_l;
end $$;

-- photos are not needed when nothing was loaded and everything is on hold
create or replace function pk_only_held(p_visit uuid, p_taken jsonb) returns boolean language sql stable set search_path to 'public' as $$
  select exists (select 1 from jsonb_each(coalesce(p_taken->'_hold', '{}')) h, jsonb_each(h.value) z where (z.value->>'q')::numeric > 0)
     and not exists (select 1 from pk_visit_orders vo where vo.visit_id = p_visit and not (p_taken ? vo.order_id::text))
     and not exists (select 1 from jsonb_each(p_taken) o, jsonb_each_text(o.value) z where left(o.key, 1) <> '_' and z.value::numeric > 0) $$;

do $do$
declare d text; a text[]; r text[];
begin
  d := pg_get_functiondef('public.pk_step(uuid,text,text[],jsonb)'::regprocedure);
  a := array[
    ['if coalesce(array_length(p_photos, 1), 0) not between 3 and 5 then raise',
     'if coalesce(array_length(p_photos, 1), 0) not between 3 and 5 and not (coalesce(array_length(p_photos, 1), 0) = 0 and pk_only_held(v.id, p_taken)) then raise'],
    ['least((l->>''qty'')::numeric - (l->>''taken'')::numeric,', 'least((l->>''qty'')::numeric - (l->>''taken'')::numeric - coalesce((l->>''hold'')::numeric, 0),'],
    ['      select bool_or((l->>''qty'')::numeric > (l->>''taken'')::numeric) into v_left',
     '      v_lines := pk_hold_apply(v, o, v_lines, p_taken -> ''_hold'' -> o.id::text);' || chr(10) || '      select bool_or((l->>''qty'')::numeric > (l->>''taken'')::numeric) into v_left'],
    ['if coalesce(v_left, false) then perform pk_log(', 'if pk_free_left(v_lines) then perform pk_log('],
    ['photo_urls = p_photos,', 'photo_urls = coalesce(p_photos, ''{}''),'],
    ['for i in 1 .. array_length(p_photos, 1) loop', 'for i in 1 .. coalesce(array_length(p_photos, 1), 0) loop']];
  foreach r slice 1 in array a loop
    if (length(d) - length(replace(d, r[1], ''))) / length(r[1]) <> 1 then raise exception 'pk_step changed, cannot patch: %', r[1]; end if;
    d := replace(d, r[1], r[2]);
  end loop;
  execute d;

  d := pg_get_functiondef('public.pk_msg_done(uuid,uuid)'::regprocedure);
  a := array[
    ['co text; got text; left_t text;', 'co text; got text; left_t text; h_s text; h_n text;'],
    ['''qty'', (l->>''qty'')::numeric - (l->>''taken'')::numeric, ''unit''', '''qty'', (l->>''qty'')::numeric - (l->>''taken'')::numeric - coalesce((l->>''hold'')::numeric, 0), ''unit'''],
    ['where (l->>''qty'')::numeric > (l->>''taken'')::numeric;',
     'where (l->>''qty'')::numeric > (l->>''taken'')::numeric + coalesce((l->>''hold'')::numeric, 0);' || chr(10)
     || '  select pk_items_text(jsonb_agg(z) filter (where h.kind = ''slab'')), pk_items_text(jsonb_agg(z) filter (where h.kind = ''inspect'')) into h_s, h_n' || chr(10)
     || '    from pk_holds h, jsonb_array_elements(h.lines) z where h.order_id = o.id and h.visit_id = v.id and h.status = ''waiting'';'],
    ['      || coalesce(E''\nStill to be picked up:\n''', '      || coalesce(E''\nSlab to pick up at Steintek:\n'' || h_s, '''') || coalesce(E''\nBeing inspected, to be loaded after:\n'' || h_n, '''')' || chr(10) || '      || coalesce(E''\nStill to be picked up:\n'''],
    ['|| coalesce(E''\nBalance left:\n'' || left_t, '''')', '|| coalesce(E''\nSlab to pick up at Steintek:\n'' || h_s, '''') || coalesce(E''\nBeing inspected:\n'' || h_n, '''') || coalesce(E''\nBalance left:\n'' || left_t, '''')']];
  foreach r slice 1 in array a loop
    if (length(d) - length(replace(d, r[1], ''))) / length(r[1]) <> 1 then raise exception 'pk_msg_done changed, cannot patch: %', r[1]; end if;
    d := replace(d, r[1], r[2]);
  end loop;
  execute d;
end $do$;

-- Logistics confirms a held item was loaded. p_qty = {"<line i>": qty} (missing = all of it). Partly loaded: the rest keeps waiting.
create or replace function pk_hold_close(p_hold uuid, p_qty jsonb default null, p_photos text[] default null) returns pk_holds
language plpgsql security definer set search_path to 'public' as $$
declare me job_staff := pk_me(); h pk_holds; o pk_orders; v pk_visits; ns record; v_q jsonb; v_lines jsonb; v_tk jsonb; v_sales numeric; v_all boolean; v_n int; v_min int; i int; v_folder text;
begin
  if not pk_can(array['logistics']) then raise exception 'Only Logistics can mark it loaded.'; end if;
  select * into h from pk_holds where id = p_hold for update;
  if h.id is null or not pk_sees(h.company) then raise exception 'Not found.'; end if;
  if h.status <> 'waiting' then raise exception 'This was already %.', case h.status when 'done' then 'marked loaded' when 'returned' then 'put back as a balance' else 'undone' end; end if;
  v_min := case h.kind when 'slab' then 1 else 3 end;
  v_n := coalesce(array_length(p_photos, 1), 0);
  if v_n < v_min or v_n > 10 then raise exception '%', case h.kind when 'slab' then 'Add at least 1 photo from Steintek (up to 10).' else 'Add at least 3 photos of the loaded items (up to 10).' end; end if;
  if exists (select 1 from unnest(p_photos) p where p not like 'pickups/' || h.visit_id || '/%') then raise exception 'A photo is not from this pick-up.'; end if;
  select * into o from pk_orders where id = h.order_id for update;
  select * into v from pk_visits where id = h.visit_id;
  -- what was loaded now, per line
  select jsonb_object_agg(z->>'i', q) filter (where q > 0), bool_and(q >= (z->>'qty')::numeric - (z->>'loaded')::numeric)
    into v_q, v_all
    from jsonb_array_elements(h.lines) z
    cross join lateral (select greatest(0, least((z->>'qty')::numeric - (z->>'loaded')::numeric,
      case when p_qty is null then (z->>'qty')::numeric else coalesce((p_qty->>(z->>'i'))::numeric, 0) end)) q) c;
  if v_q is null then raise exception 'Enter how many were loaded.'; end if;
  perform set_config('hatid.hold', '1', true);
  select jsonb_agg(case when v_q ? (l->>'i') then
           case when coalesce((l->>'hold')::numeric, 0) - c.q > 0 then jsonb_set(jsonb_set(l, '{taken}', to_jsonb((l->>'taken')::numeric + c.q)), '{hold}', to_jsonb((l->>'hold')::numeric - c.q))
                else jsonb_set(l - 'hold', '{taken}', to_jsonb((l->>'taken')::numeric + c.q)) end
         else l end order by (l->>'i')::int),
         sum(c.q * case when (l->>'qty')::numeric > 0 then coalesce((l->>'amount')::numeric, 0) / (l->>'qty')::numeric else 0 end)
    into v_lines, v_sales
    from jsonb_array_elements(o.lines) l cross join lateral (select coalesce((v_q->>(l->>'i'))::numeric, 0) q) c;
  update pk_orders set lines = v_lines,
         status = case when status = 'balance' and not exists (select 1 from jsonb_array_elements(v_lines) l where (l->>'qty')::numeric > (l->>'taken')::numeric) then 'done' else status end,
         closed_at = case when status = 'balance' and not exists (select 1 from jsonb_array_elements(v_lines) l where (l->>'qty')::numeric > (l->>'taken')::numeric) then now() else closed_at end,
         updated_at = now() where id = o.id;
  perform set_config('hatid.hold', '', true);
  -- the release it belongs to now includes it (contents, sales); its promptness is not touched
  select jsonb_agg(jsonb_build_object('i', t.i, 'qty', t.q) order by t.i) into v_tk from (
    select u.i, sum(u.q) q from (
      select (t->>'i')::int as i, (t->>'qty')::numeric as q from pk_visit_orders vo, jsonb_array_elements(coalesce(vo.taken, '[]')) t where vo.visit_id = h.visit_id and vo.order_id = h.order_id
      union all select k::int, x::numeric from jsonb_each_text(v_q) e(k, x)) u group by u.i) t;
  update pk_visit_orders set taken = coalesce(v_tk, '[]'), sales = round(coalesce(sales, 0) + coalesce(v_sales, 0), 2) where visit_id = h.visit_id and order_id = h.order_id;
  update pk_holds set lines = (select jsonb_agg(jsonb_set(z, '{loaded}', to_jsonb((z->>'loaded')::numeric + coalesce((v_q->>(z->>'i'))::numeric, 0))) order by (z->>'i')::int) from jsonb_array_elements(h.lines) z),
         photo_urls = photo_urls || p_photos, status = case when v_all then 'done' else 'waiting' end,
         closed_at = case when v_all then now() end, closed_by = case when v_all then auth.uid() end, closed_name = case when v_all then coalesce(me.name, me.email) end
   where id = h.id returning * into h;
  perform pk_log(h.order_id, h.visit_id, 'hold_loaded', case h.kind when 'slab' then 'Slab loaded at Steintek: ' else 'Component loaded after inspection: ' end
    || (select string_agg(trim(to_char((v_q->>(z->>'i'))::numeric, 'FM999999990.##')) || ' × ' || (z->>'desc'), '; ') from jsonb_array_elements(h.lines) z where v_q ? (z->>'i'))
    || case when v_all then '' else '. The rest is still waiting' end);
  perform pk_notify(h.site, h.company, array['sales_support'], 'pickup_hold', o.so_no || case h.kind when 'slab' then ' — slab loaded at Steintek' else ' — component inspected and loaded' end,
    coalesce(o.client_name || ' · ', '') || case when (select status from pk_orders where id = o.id) = 'done' then 'The SO is now closed.' else 'The SO still has items left.' end, h.visit_id);
  select * into ns from job_notify_settings where id;
  v_folder := 'HATID Pick-ups/' || v.company || '/' || v.queue_day || '/' || v.label || ' – ' || coalesce(regexp_replace(nullif(btrim(v.client_name), ''), '[/\\:*?"<>|]', '-', 'g'), 'client');
  for i in 1 .. v_n loop
    insert into job_outbox (company, ref_date, kind, channel, recipient, recipient_label, subject, body, status, last_error)
    values (v.company, v.queue_day, 'pickup_photo', 'drive', v_folder || '/' || to_char(now() at time zone 'Asia/Manila', 'YYYYMMDD-HH24MISS') || case h.kind when 'slab' then '-steintek-' else '-after-inspection-' end || i || '.jpg',
            'Google Drive', v_folder, p_photos[i], case when coalesce(ns.drive_enabled, false) then 'pending' else 'skipped' end,
            case when coalesce(ns.drive_enabled, false) then null else 'Saving photos to Google Drive is not set up yet' end);
  end loop;
  if coalesce(ns.drive_enabled, false) then perform job_outbox_kick(); end if;
  return h;
end $$;

-- The client won't take it this way (failed inspection, will collect here later): back to an ordinary balance
create or replace function pk_hold_return(p_hold uuid, p_reason text) returns pk_holds
language plpgsql security definer set search_path to 'public' as $$
declare me job_staff := pk_me(); h pk_holds; r text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not pk_can(array['logistics','sales_support']) then raise exception 'Only Logistics or Sales Support can do this.'; end if;
  select * into h from pk_holds where id = p_hold for update;
  if h.id is null or not pk_sees(h.company) then raise exception 'Not found.'; end if;
  if h.status <> 'waiting' then raise exception 'This is no longer waiting.'; end if;
  if r is null then raise exception 'Say why it was not loaded.'; end if;
  perform 1 from pk_orders where id = h.order_id for update;
  perform pk_hold_unline(h);
  update pk_holds set status = 'returned', note = r, closed_at = now(), closed_by = auth.uid(), closed_name = coalesce(me.name, me.email) where id = h.id returning * into h;
  perform pk_log(h.order_id, h.visit_id, 'hold_returned', 'Not loaded, back to an ordinary balance (' || pk_hold_label(h.kind) || '). Reason: ' || r);
  return h;
end $$;

create or replace function pk_hold_unline(h pk_holds) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  perform set_config('hatid.hold', '1', true);
  update pk_orders o set updated_at = now(), lines = (select jsonb_agg(case when c.q is null then l
       when coalesce((l->>'hold')::numeric, 0) - c.q > 0 then jsonb_set(l, '{hold}', to_jsonb((l->>'hold')::numeric - c.q)) else l - 'hold' end order by (l->>'i')::int)
     from jsonb_array_elements(o.lines) l
     left join lateral (select sum((z->>'qty')::numeric - (z->>'loaded')::numeric) q from jsonb_array_elements(h.lines) z where (z->>'i')::int = (l->>'i')::int) c on true)
   where o.id = h.order_id;
  perform set_config('hatid.hold', '', true);
end $$;

-- undoing the whole release takes its holds away too
create or replace function pk_hold_undo() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare h pk_holds;
begin
  for h in select * from pk_holds where visit_id = new.id and status in ('waiting','done') for update loop
    if h.status = 'waiting' then perform pk_hold_unline(h); end if;
    update pk_holds set status = 'undone', closed_at = coalesce(closed_at, now()) where id = h.id;
  end loop;
  return null;
end $$;
create or replace trigger pk_visits_hold_undo after update of status on pk_visits for each row when (old.status = 'done' and new.status <> 'done') execute function pk_hold_undo();

revoke all on function pk_hold_apply(pk_visits, pk_orders, jsonb, jsonb), pk_hold_unline(pk_holds), pk_hold_undo(), pk_hold_guard(), pk_hold_no_queue(), pk_only_held(uuid, jsonb), pk_free_left(jsonb), pk_held_qty(jsonb), pk_hold_label(text),
  pk_hold_close(uuid, jsonb, text[]), pk_hold_return(uuid, text) from public, anon, authenticated;
grant execute on function pk_hold_close(uuid, jsonb, text[]), pk_hold_return(uuid, text) to authenticated;
