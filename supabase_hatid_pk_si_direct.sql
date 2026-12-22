-- HATID Pick-up — slab / solid surface only: Logistics receives the SI (Rommel 2026-12-22)
-- Why: for these SOs the SI is handed straight to Logistics, but only the warehouse could tap "SI received", so clients waited
-- (Nov 10 – Dec 22: 25 queue numbers, typical 11 min for that tap alone, 3 never tapped). Steintek serves slabs and their adhesive.
--   * pk_visits.si_direct is set when Sales Support enters the SI: everything going this time is a Steintek item
--     (slab, solid surface / quartz adhesive, Steintek service) or a charge line. One board, edgeband, etc. → warehouse as before.
--   * Logistics taps "SI received" → straight to Ready for loading: Load & release already asks about every line, so there is no
--     separate dispatch check and nothing to send back to the warehouse.
--   * Undoing that step goes back to "SI entered". The KEYSTONE feed leaves these out of the warehouse's preparing time.
--   * Adhesive and Steintek service lines can also be "For pick-up at Steintek"; charge lines no longer force photos when every
--     real item is on hold.
-- Existing functions are patched in place (each replacement must match the stated number of times, or the migration stops).

alter table pk_visits add column if not exists si_direct boolean not null default false;

-- served by Steintek (same rule as pkAtSt in hatid.html)
create or replace function public.pk_st_line(d text) returns boolean language sql immutable set search_path to 'public' as $$
  select coalesce(d ~* '\m(slabs?|steintek)\M|\m(solid\s+surface|quartz)\s+adhesive', false) $$;
-- a charge, not something to load (same rule as pkIsCharge in hatid.html)
create or replace function public.pk_charge_line(d text) returns boolean language sql immutable set search_path to 'public' as $$
  select coalesce(not pk_st_line(d) and d ~* '\m(solid\s+surface|quartz)\s+(fabrication|installation|delivery|polishing)|\m(charges?|fees?|discounts?)\M', false) $$;

create or replace function public.pk_visit_direct(p_visit uuid) returns boolean
 language sql stable security definer set search_path to 'public' as $$
  select coalesce(bool_and(pk_st_line(r.descr) or pk_charge_line(r.descr)) and bool_or(pk_st_line(r.descr) or r.descr ~* '\m(solid\s+surface|quartz)\M'), false)
         and not exists (select 1 from pk_visit_orders vo join pk_orders o on o.id = vo.order_id where vo.visit_id = p_visit and o.mssi_qt)
    from pk_review_lines(p_visit) r $$;
revoke all on function public.pk_visit_direct(uuid) from public, anon, authenticated;

create or replace function pg_temp.patch(p_fn regprocedure, p_from text, p_to text, p_times int default 1) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn); n int;
begin
  n := (length(d) - length(replace(d, p_from, ''))) / length(p_from);
  if n <> p_times then raise exception 'patch %: found % times: %', p_fn, n, left(p_from, 80); end if;
  execute replace(d, p_from, p_to);
end $$;

-- notify: who gets the SI
select pg_temp.patch('pk_step(uuid,text,text[],jsonb)', $a$notified_name = coalesce(me.name, me.email) where id = v.id returning * into v;$a$,
  $b$notified_name = coalesce(me.name, me.email), si_direct = pk_visit_direct(v.id) where id = v.id returning * into v;$b$);
select pg_temp.patch('pk_step(uuid,text,text[],jsonb)', $a$array['warehouse'], 'pickup_si', v.label || ' — SI forwarded'$a$,
  $b$case when v.si_direct then array['logistics'] else array['warehouse'] end, 'pickup_si', v.label || case when v.si_direct then ' — SI for you to receive (slab / solid surface only)' else ' — SI forwarded' end$b$);
-- accept: Logistics when direct, and it is then ready for loading
select pg_temp.patch('pk_step(uuid,text,text[],jsonb)', $a$    if not pk_can(array['warehouse']) then raise exception 'Only the warehouse can accept the SI.'; end if;
    if v.notified_at is null then raise exception 'Sales Support hasn''t entered the SI yet.'; end if;$a$,
  $b$    if v.si_direct and not pk_can(array['logistics']) then raise exception 'Slab / solid surface only — Logistics receives this SI.'; end if;
    if not v.si_direct and not pk_can(array['warehouse']) then raise exception 'Only the warehouse can accept the SI.'; end if;
    if v.notified_at is null then raise exception 'Sales Support hasn''t entered the SI yet.'; end if;
    if v.si_direct then
      if v.status <> 'notified' then raise exception 'The SI of % was already received.', v.label; end if;
      update pk_visits set status = 'ready', accepted_at = now(), accepted_name = coalesce(me.name, me.email), ready_at = now(), ready_name = coalesce(me.name, me.email)
       where id = v.id returning * into v;
      perform pk_notify(v.site, v.company, array['sales_support'], 'pickup_ready', v.label || ' — Logistics received the SI', 'Slab / solid surface only' || coalesce(' · ' || v.client_name, ''), v.id);
      perform pk_log(null, v.id, 'accept', 'SI received by Logistics (slab / solid surface only)');
      return v;
    end if;$b$);
select pg_temp.patch('pk_set_si(uuid,uuid,text)', $a$before the warehouse accepts it$a$, $b$before it is received$b$);

-- lines changed while the SI is waiting to be received → send it to the right team
create or replace function public.pk_si_direct_sync() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v pk_visits; d boolean;
begin
  for v in select pv.* from pk_visits pv join pk_visit_orders vo on vo.visit_id = pv.id where vo.order_id = new.id and pv.status = 'notified' loop
    d := pk_visit_direct(v.id);
    if d is distinct from v.si_direct then
      update pk_visits set si_direct = d where id = v.id;
      perform pk_notify(v.site, v.company, case when d then array['logistics'] else array['warehouse'] end, 'pickup_si', v.label || ' — SI for you to receive',
        'The items changed' || coalesce(' · ' || v.client_name, ''), v.id);
    end if;
  end loop;
  return null;
end $$;
revoke all on function public.pk_si_direct_sync() from public, anon, authenticated;
drop trigger if exists pk_orders_si_direct on pk_orders;
create trigger pk_orders_si_direct after update of lines on pk_orders for each row when (old.lines is distinct from new.lines) execute function pk_si_direct_sync();

-- undo: a direct SI goes from ready back to "SI entered"
select pg_temp.patch('ticket_undo_plan(text,uuid)', $a$elsif v.status = 'ready' then back_to := 'accepted';$a$, $b$elsif v.status = 'ready' then back_to := case when v.si_direct then 'notified' else 'accepted' end;$b$);
select pg_temp.patch('ticket_undo_apply(ticket_undo_requests)', $a$  elsif r.from_status = 'ready' then update$a$,
  $b$  elsif r.from_status = 'ready' and v.si_direct then update pk_visits set status = 'notified', accepted_at = null, accepted_name = null, ready_at = null, ready_name = null where id = v.id;
  elsif r.from_status = 'ready' then update$b$);

-- alarms and KEYSTONE
select pg_temp.patch('pk_tick()', $a$when 'notified' then 'warehouse to accept'$a$, $b$when 'notified' then case when v.si_direct then 'Logistics to receive the SI' else 'warehouse to accept' end$b$, 2);
select pg_temp.patch('job_ks_pickup(text[],jsonb)', $a$extract(epoch from v.ready_at - v.accepted_at) / 60.0 / v.so_count s_prep$a$,
  $b$case when not v.si_direct then extract(epoch from v.ready_at - v.accepted_at) / 60.0 / v.so_count end s_prep$b$);

-- holds: adhesive and Steintek service too; charge lines don't need photos
select pg_temp.patch('pk_hold_apply(pk_visits,pk_orders,jsonb,jsonb)', $a$if l->>'desc' !~* '\mslabs?\M' then raise exception '% is not a slab.', l->>'desc'; end if;$a$,
  $b$if not pk_st_line(l->>'desc') then raise exception '% is not picked up at Steintek.', l->>'desc'; end if;$b$);
create or replace function public.pk_hold_label(p_kind text) returns text language sql immutable set search_path to 'public' as $$
  select case p_kind when 'slab' then 'to pick up at Steintek' else 'component being inspected' end $$;
select pg_temp.patch('pk_msg_done(uuid,uuid)', $a$Slab to pick up at Steintek:$a$, $b$To pick up at Steintek:$b$, 2);
select pg_temp.patch('pk_hold_close(uuid,jsonb,text[])', $a$'Slab loaded at Steintek: '$a$, $b$'Loaded at Steintek: '$b$);
select pg_temp.patch('pk_hold_close(uuid,jsonb,text[])', $a$' — slab loaded at Steintek'$a$, $b$' — loaded at Steintek'$b$);
create or replace function public.pk_only_held(p_visit uuid, p_taken jsonb) returns boolean language sql stable set search_path to 'public' as $$
  select (exists (select 1 from jsonb_each(coalesce(p_taken->'_hold', '{}')) h, jsonb_each(h.value) z where (z.value->>'q')::numeric > 0)
       or exists (select 1 from jsonb_each(coalesce(p_taken->'_why', '{}')) h, jsonb_each_text(h.value) z where btrim(z.value) <> ''))
     and not exists (select 1 from pk_visit_orders vo where vo.visit_id = p_visit and not (p_taken ? vo.order_id::text))
     and not exists (select 1 from jsonb_each(p_taken) o, jsonb_each_text(o.value) z where left(o.key, 1) <> '_' and z.value::numeric > 0
       and not exists (select 1 from pk_orders po, jsonb_array_elements(po.lines) l where po.id::text = o.key and l->>'i' = z.key and pk_charge_line(l->>'desc'))) $$;

select pg_temp.patch('pk_hold_guard()', $a$Waiting: slab at Steintek /$a$, $b$Waiting: at Steintek /$b$);

-- SIs still waiting right now
update pk_visits set si_direct = true where status = 'notified' and pk_visit_direct(id);
