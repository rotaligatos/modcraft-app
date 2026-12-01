-- HATID: CWLI Plant (Cebu) as a third pick-up site (Rommel 2026-12-01).
-- Same pick-up process as WCLI; CWLI tickets are always at CWLI Plant, and CWLI Plant takes only CWLI tickets.
-- Queue numbers CW-001 (riders CW-R001). TV: hatid.html?tv=cwli.
-- Part 1 = Social-Content-Manager (nssviuuagtlvxjvvvagt). Part 2 = Modcraft (nkpekroogqsmfilypowd).

-- ===== Part 1: HATID project =====
alter table job_staff    drop constraint job_staff_pickup_site_check;
alter table job_staff    add  constraint job_staff_pickup_site_check  check (pickup_site = any (array['plant1','annex','cwli']));
alter table pk_orders    drop constraint pk_orders_site_check;
alter table pk_orders    add  constraint pk_orders_site_check         check (site = any (array['plant1','annex','cwli']));
alter table pk_visits    drop constraint pk_visits_site_check;
alter table pk_visits    add  constraint pk_visits_site_check         check (site = any (array['plant1','annex','cwli']));
alter table pk_tv_slides drop constraint pk_tv_slides_site_check;
alter table pk_tv_slides add  constraint pk_tv_slides_site_check      check (site = any (array['all','plant1','annex','cwli']));

create or replace function pk_site_name(s text) returns text language sql immutable as $$
  select case s when 'plant1' then 'Plant 1' when 'annex' then 'Annex' when 'cwli' then 'CWLI Plant' else coalesce(s, '') end $$;

create or replace function pk_site_prefix(p_site text) returns text language sql immutable set search_path to 'public' as $$
  select case p_site when 'annex' then 'AX' when 'cwli' then 'CW' else 'P1' end; $$;

-- a CWLI ticket / queue number is always at CWLI Plant; CWLI Plant serves CWLI only
create or replace function pk_site_guard() returns trigger language plpgsql set search_path to 'public' as $$
begin
  if tg_op = 'INSERT' then
    if new.company = 'CWLI' then new.site := 'cwli';
    elsif new.site = 'cwli' then new.site := 'plant1'; end if;
  elsif (new.company = 'CWLI') <> (new.site = 'cwli') then
    raise exception '% tickets are picked up at %.', new.company, case when new.company = 'CWLI' then 'CWLI Plant' else 'Plant 1 or the Annex' end;
  end if;
  return new;
end $$;
drop trigger if exists pk_orders_site_guard on pk_orders;
create trigger pk_orders_site_guard before insert or update of site, company on pk_orders for each row execute function pk_site_guard();
drop trigger if exists pk_visits_site_guard on pk_visits;
create trigger pk_visits_site_guard before insert or update of site, company on pk_visits for each row execute function pk_site_guard();

-- site checks in pk_set_site / pk_from_delivery accept the new site (exact text swaps; fail if not found)
do $do$
declare f text; d text; o text;
begin
  foreach f in array array['pk_set_site', 'pk_from_delivery'] loop
    d := pg_get_functiondef(('public.' || f)::regproc::oid); o := d;
    d := replace(d, $a$not in ('plant1','annex')$a$, $a$not in ('plant1','annex','cwli')$a$);
    d := replace(d, $a$'Pick Plant 1 or Annex.'$a$, $a$'Pick the pick-up site (Plant 1, Annex or CWLI Plant).'$a$);
    if d = o then raise exception '%: site check not found', f; end if;
    execute d;
  end loop;
end $do$;

-- ===== Part 2: Modcraft project (Command Center user list) =====
-- alter table jobboard_users drop constraint jobboard_users_pickup_site_check;
-- alter table jobboard_users add  constraint jobboard_users_pickup_site_check check (pickup_site = any (array['plant1','annex','cwli']));
