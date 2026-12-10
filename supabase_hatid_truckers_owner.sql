-- HATID: external truckers, part 2 (2026-12-10, HATID project). Run after supabase_hatid_truckers.sql; replaces its tk_home.
--   owner  → his trucks on a map, their status, marks a truck not available, changes a driver (Rommel's rules):
--            rule 1: once a load is locked (or the office put its own driver on the truck) a driver change is a REQUEST the office decides
--            rule 2: marking a truck unavailable never moves deliveries; the office is alerted when that truck has deliveries on those days
--   office → sees exactly what each person sees (tk_admin_preview), decides the requests
-- Owners still never see client names, addresses, numbers, SOs or amounts.

alter table public.truck_availability add column if not exists by_trucker uuid references public.truckers(id) on delete set null;

create table if not exists public.trucker_requests (
  id uuid primary key default gen_random_uuid(),
  trucker_id uuid not null references public.truckers(id) on delete cascade,
  user_id uuid references public.trucker_users(id) on delete set null, asked_by text,
  truck_id uuid not null references public.trucks(id) on delete cascade,
  work_date date not null, driver text not null, contact_no text,
  status text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  created_at timestamptz not null default now(),
  decided_by uuid, decided_by_name text, decided_at timestamptz, decision_note text);
create unique index if not exists trucker_requests_one on public.trucker_requests (truck_id, work_date) where status = 'pending';
create index if not exists trucker_requests_trucker on public.trucker_requests (trucker_id);
alter table public.trucker_requests enable row level security;
revoke all on public.trucker_requests from anon, authenticated;

-- Everything one person sees. Internal: called by tk_home (himself) and tk_admin_preview (the office).
create or replace function public.tk_view(u public.trucker_users) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_day date := (now() at time zone 'Asia/Manila')::date; v_trucks jsonb := '[]'; v_drops jsonb; v_drivers jsonb := '[]'; st text[] := array['scheduled','dispatched','in_progress','issue','completed'];
begin
  if u.kind = 'owner' then
    select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'label', k.label, 'plate', k.plate_no,
        'shop', k.status = 'maintenance',
        'offs', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'from', a.date_from, 'to', a.date_to, 'reason', a.reason, 'mine', a.by_trucker is not distinct from u.trucker_id) order by a.date_from), '[]')
          from truck_availability a where a.truck_id = k.id and a.date_to >= v_day),
        'pos', (select jsonb_build_object('lat', p.lat, 'lon', p.lon, 'at', p.at, 'kmh', round(p.speed_kmh)) from truck_last_position p where p.truck_id = k.id and p.at > now() - interval '24 hours'),
        'days', (select jsonb_agg(jsonb_build_object('day', g.d, 'driver', coalesce(nullif(btrim(c.driver), ''), (select s.name from job_truck_drivers td join job_staff s on s.id = td.staff_id where td.truck_id = k.id and td.day = g.d limit 1), k.default_driver),
              'locked', tk_crew_locked(k.id, g.d), 'asked', (select jsonb_build_object('id', r.id, 'driver', r.driver) from trucker_requests r where r.truck_id = k.id and r.work_date = g.d and r.status = 'pending')) order by g.d)
          from (select v_day + i as d from generate_series(0, 7) i) g left join truck_crews c on c.truck_id = k.id and c.work_date = g.d),
        'drops', (select coalesce(jsonb_agg(jsonb_build_object('day', j.scheduled_date, 'trip', j.trip_no, 'dest', d.name, 'status', j.status, 'outcome', j.delivery_outcome)
            order by j.scheduled_date, j.trip_no, j.drop_seq), '[]')
          from jobs j left join delivery_destinations d on d.id = j.destination_id
          where j.truck_id = k.id and j.scheduled_date between v_day and v_day + 1 and j.status = any(st))) order by k.label), '[]')
    into v_trucks from trucker_trucks tt join trucks k on k.id = tt.truck_id
    where tt.trucker_id = u.trucker_id and k.removed_at is null and k.status <> 'retired';
    -- names he can pick from: his drivers with a sign-in, and his trucks' usual drivers
    select coalesce(jsonb_agg(jsonb_build_object('name', n, 'phone', p) order by n), '[]') into v_drivers from (
      select distinct on (lower(n)) n, p from (
        select btrim(x.name) n, '0' || substr(x.phone, 3) p from trucker_users x where x.trucker_id = u.trucker_id and x.kind = 'driver' and x.active
        union all select btrim(k.default_driver), k.contact_no from trucker_trucks tt join trucks k on k.id = tt.truck_id where tt.trucker_id = u.trucker_id and k.removed_at is null and nullif(btrim(k.default_driver), '') is not null
      ) q order by lower(n), p nulls last) z;
  end if;
  -- His own drops: the crew of that truck that day is him (same mobile number, or same name), on his trucker's trucks only.
  select coalesce(jsonb_agg(jsonb_build_object('day', j.scheduled_date, 'truck', k.label, 'trip', j.trip_no, 'seq', j.drop_seq, 'so', j.quotation_serial,
      'client', j.client_name, 'address', j.address, 'contact', j.client_contact_name, 'phone', j.client_phone, 'dest', d.name, 'status', j.status, 'outcome', j.delivery_outcome)
      order by j.scheduled_date, j.trip_no, j.drop_seq), '[]') into v_drops
  from jobs j join trucker_trucks tt on tt.truck_id = j.truck_id and tt.trucker_id = u.trucker_id join trucks k on k.id = j.truck_id
    left join truck_crews c on c.truck_id = j.truck_id and c.work_date = j.scheduled_date
    left join delivery_destinations d on d.id = j.destination_id
  where j.scheduled_date between v_day and v_day + 1 and j.status = any(st)
    and case when nullif(btrim(c.driver), '') is not null
      then lower(btrim(c.driver)) = lower(btrim(u.name)) or (u.phone is not null and tk_phone(c.contact_no) = u.phone)
      else not exists (select 1 from job_truck_drivers td where td.truck_id = j.truck_id and td.day = j.scheduled_date)
        and (lower(btrim(k.default_driver)) = lower(btrim(u.name)) or (u.phone is not null and tk_phone(k.contact_no) = u.phone)) end;
  return jsonb_build_object('ok', true, 'name', u.name, 'kind', u.kind, 'trucker', (select name from truckers where id = u.trucker_id),
    'today', v_day, 'trucks', v_trucks, 'drivers', v_drivers, 'drops', v_drops);
end $$;

-- Rule 1: a locked load that day, or a driver the office assigned from its own staff → the office decides.
create or replace function public.tk_crew_locked(p_truck uuid, p_day date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from job_trips t where t.truck_id = p_truck and t.trip_date = p_day and t.load_locked_at is not null)
      or exists (select 1 from jobs j where j.truck_id = p_truck and j.scheduled_date = p_day and j.status in ('dispatched','in_progress','issue'))
      or exists (select 1 from job_truck_drivers d where d.truck_id = p_truck and d.day = p_day) $$;

create or replace function public.tk_home(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u trucker_users;
begin
  u := tk_session(p_token);
  if u.id is null then return '{"ok":false,"signed_out":true}'; end if;
  if u.must_change then return jsonb_build_object('ok', true, 'must_change', true, 'name', u.name); end if;
  return tk_view(u);
end $$;

-- The truck, if this token is an owner who may act on it (own trucker, passcode already changed).
create or replace function public.tk_own_truck(p_token text, p_truck uuid) returns public.trucks
language sql stable security definer set search_path = public as $$
  select k.* from trucks k join trucker_trucks tt on tt.truck_id = k.id, tk_session(p_token) u
  where k.id = p_truck and u.kind = 'owner' and not u.must_change and tt.trucker_id = u.trucker_id and k.removed_at is null and k.status <> 'retired' $$;

create or replace function public.tk_tell_office(p_truck uuid, p_day date, p_kind text, p_title text, p_body text) returns void
language sql volatile security definer set search_path = public as $$
  insert into job_notifications (user_id, kind, title, body, ref_type, ref_id, ref_date)
  select s.id, p_kind, p_title, p_body, 'trucker', p_truck, p_day from job_staff s, trucks k join logistics_pools p on p.id = k.pool_id
  where k.id = p_truck and s.active and s.role in ('admin','manager','dispatcher') and (s.companies is null or s.companies && p.companies) $$;

create or replace function public.tk_set_off(p_token text, p_truck uuid, p_from date, p_to date, p_reason text, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare u trucker_users; k trucks; v_day date := (now() at time zone 'Asia/Manila')::date; n int; v_first date; v_txt text;
begin
  u := tk_session(p_token); if u.id is null then return '{"ok":false,"signed_out":true}'; end if;
  k := tk_own_truck(p_token, p_truck); if k.id is null then return '{"ok":false,"error":"That truck is not on your list."}'; end if;
  if p_from is null or p_to is null or p_from < v_day or p_to < p_from or p_to > v_day + 90 then return '{"ok":false,"error":"Check the dates. They must start today or later, up to 90 days."}'; end if;
  if p_reason is null or p_reason not in ('maintenance','breakdown','driver_absent','not_available') then return '{"ok":false,"error":"Choose the reason."}'; end if;
  perform pg_advisory_xact_lock(hashtext('tk_off' || k.id));
  if exists (select 1 from truck_availability where truck_id = k.id and date_from <= p_to and date_to >= p_from) then return '{"ok":false,"error":"The truck is already marked not available on some of those days."}'; end if;
  insert into truck_availability (truck_id, date_from, date_to, reason, note, by_trucker)
    values (k.id, p_from, p_to, p_reason, concat_ws(' — ', nullif(left(btrim(p_note), 200), ''), 'marked by ' || u.name || ', ' || (select name from truckers where id = u.trucker_id)), u.trucker_id);
  select count(*), min(scheduled_date) into n, v_first from jobs where truck_id = k.id and scheduled_date between p_from and p_to and status in ('scheduled','dispatched','in_progress','issue');
  if n > 0 then
    v_txt := to_char(p_from, 'Mon FMDD') || case when p_to > p_from then ' to ' || to_char(p_to, 'Mon FMDD') else '' end;
    perform tk_tell_office(k.id, v_first, 'trucker_off', '⚠ Not available: ' || k.label || ', ' || v_txt,
      u.name || ' marked it not available. It still has ' || n || ' deliver' || case when n = 1 then 'y' else 'ies' end || ' on those days. Nothing was moved; please assign another truck.');
  end if;
  insert into trucker_log (trucker_id, user_id, who, action, detail) values (u.trucker_id, u.id, u.name, 'truck_off', jsonb_build_object('truck', k.label, 'from', p_from, 'to', p_to, 'reason', p_reason, 'deliveries', n));
  return jsonb_build_object('ok', true, 'deliveries', n);
end $$;

-- Available again. He can only take back what his own side marked; an entry already running is ended yesterday.
create or replace function public.tk_clear_off(p_token text, p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare u trucker_users; a truck_availability; v_day date := (now() at time zone 'Asia/Manila')::date;
begin
  u := tk_session(p_token); if u.id is null then return '{"ok":false,"signed_out":true}'; end if;
  select * into a from truck_availability where id = p_id and by_trucker = u.trucker_id for update;
  if a.id is null or (tk_own_truck(p_token, a.truck_id)).id is null then return '{"ok":false,"error":"The office marked this. Please call them."}'; end if;
  if a.date_from < v_day then update truck_availability set date_to = v_day - 1 where id = a.id and date_to >= v_day; else delete from truck_availability where id = a.id; end if;
  insert into trucker_log (trucker_id, user_id, who, action, detail) values (u.trucker_id, u.id, u.name, 'truck_on', jsonb_build_object('truck', a.truck_id, 'from', a.date_from, 'to', a.date_to));
  return '{"ok":true}';
end $$;

create or replace function public.tk_set_driver(p_token text, p_truck uuid, p_day date, p_driver text, p_phone text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare u trucker_users; k trucks; v_day date := (now() at time zone 'Asia/Manila')::date; v_name text := left(nullif(btrim(p_driver), ''), 80); v_phone text := nullif(btrim(p_phone), ''); v_when text := to_char(p_day, 'Dy Mon FMDD');
begin
  u := tk_session(p_token); if u.id is null then return '{"ok":false,"signed_out":true}'; end if;
  k := tk_own_truck(p_token, p_truck); if k.id is null then return '{"ok":false,"error":"That truck is not on your list."}'; end if;
  if p_day is null or p_day < v_day or p_day > v_day + 7 then return '{"ok":false,"error":"Choose a day from today up to 7 days ahead."}'; end if;
  if v_name is null then return '{"ok":false,"error":"Type the driver''s name."}'; end if;
  if v_phone is null then return '{"ok":false,"error":"Type the driver''s mobile number."}'; end if;
  if tk_phone(v_phone) is null then return '{"ok":false,"error":"That mobile number does not look right. Use 09XX XXX XXXX."}'; end if;
  v_phone := '0' || substr(tk_phone(v_phone), 3);
  perform pg_advisory_xact_lock(hashtext('tk_drv' || k.id || p_day));
  if tk_crew_locked(k.id, p_day) then
    update trucker_requests set driver = v_name, contact_no = v_phone, user_id = u.id, asked_by = u.name, created_at = now() where truck_id = k.id and work_date = p_day and status = 'pending';
    if not found then insert into trucker_requests (trucker_id, user_id, asked_by, truck_id, work_date, driver, contact_no) values (u.trucker_id, u.id, u.name, k.id, p_day, v_name, v_phone); end if;
    perform tk_tell_office(k.id, p_day, 'trucker_request', '🔁 Driver change to approve: ' || k.label || ', ' || v_when, u.name || ' asks for ' || v_name || ' (' || v_phone || ') as the driver. The load is already locked or the office assigned the driver, so it needs your approval.');
    insert into trucker_log (trucker_id, user_id, who, action, detail) values (u.trucker_id, u.id, u.name, 'driver_asked', jsonb_build_object('truck', k.label, 'day', p_day, 'driver', v_name));
    return '{"ok":true,"asked":true}';
  end if;
  update trucker_requests set status = 'cancelled' where truck_id = k.id and work_date = p_day and status = 'pending';
  insert into truck_crews (truck_id, work_date, driver, contact_no, helper, updated_at) values (k.id, p_day, v_name, v_phone, k.default_helper, now())
    on conflict (truck_id, work_date) do update set driver = excluded.driver, contact_no = excluded.contact_no, updated_by = null, updated_at = now();
  if exists (select 1 from jobs where truck_id = k.id and scheduled_date = p_day and status = 'scheduled') then
    perform tk_tell_office(k.id, p_day, 'trucker_driver', '👤 Driver changed: ' || k.label || ', ' || v_when, u.name || ' set ' || v_name || ' (' || v_phone || ') as the driver.');
  end if;
  insert into trucker_log (trucker_id, user_id, who, action, detail) values (u.trucker_id, u.id, u.name, 'driver_set', jsonb_build_object('truck', k.label, 'day', p_day, 'driver', v_name));
  return '{"ok":true}';
end $$;

create or replace function public.tk_cancel_request(p_token text, p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare u trucker_users;
begin
  u := tk_session(p_token); if u.id is null then return '{"ok":false,"signed_out":true}'; end if;
  update trucker_requests set status = 'cancelled', decided_at = now() where id = p_id and status = 'pending' and trucker_id = u.trucker_id and (tk_own_truck(p_token, truck_id)).id is not null;
  if not found then return '{"ok":false,"error":"The office already answered this request."}'; end if;
  return '{"ok":true}';
end $$;

/* ---------- Office side. Seeing and deciding requests: admin, manager, dispatcher of the pool. Setting up: admin and manager. ---------- */
create or replace function public.tk_admin_list() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'pool_id', t.pool_id, 'name', t.name, 'contact_name', t.contact_name, 'notes', t.notes, 'active', t.active,
    'trucks', (select coalesce(jsonb_agg(truck_id), '[]') from trucker_trucks where trucker_id = t.id),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'truck_id', r.truck_id, 'day', r.work_date, 'driver', r.driver, 'phone', r.contact_no, 'by', r.asked_by, 'at', r.created_at) order by r.work_date, r.created_at), '[]')
      from trucker_requests r where r.trucker_id = t.id and r.status = 'pending' and r.work_date >= (now() at time zone 'Asia/Manila')::date),
    'users', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'kind', u.kind, 'name', u.name, 'phone', u.phone, 'email', u.email, 'active', u.active,
        'must_change', u.must_change, 'last_login', u.last_login, 'locked', coalesce(u.locked_until > now(), false)) order by u.kind desc, u.name), '[]')
      from trucker_users u where u.trucker_id = t.id)) order by t.name), '[]')
  from truckers t where job_can_access_pool(t.pool_id, true) $$;

-- Exactly what that person sees. No p_user = the owner's screen of that trucker, even before he has a sign-in.
create or replace function public.tk_admin_preview(p_trucker uuid, p_user uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u trucker_users;
begin
  if not coalesce((select job_can_access_pool(pool_id, true) from truckers where id = p_trucker), false) then raise exception 'Only the office that books this trucker can open this.'; end if;
  if p_user is null then u.trucker_id := p_trucker; u.kind := 'owner';
  else select * into u from trucker_users where id = p_user and trucker_id = p_trucker; if u.id is null then raise exception 'That sign-in no longer exists.'; end if; end if;
  return tk_view(u);
end $$;

create or replace function public.tk_admin_decide(p_id uuid, p_approve boolean, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r trucker_requests; v_name text; d record; v_lbl text;
begin
  select * into r from trucker_requests where id = p_id for update;
  if r.id is null then raise exception 'Request not found.'; end if;
  if not coalesce(job_can_access_pool(job_truck_pool(r.truck_id), true), false) then raise exception 'Only the office that books this trucker can decide this.'; end if;
  if r.status <> 'pending' then raise exception 'This request was already %.', r.status; end if;
  select coalesce(nullif(btrim(name), ''), email) into v_name from job_staff where id = auth.uid();
  update trucker_requests set status = case when p_approve then 'approved' else 'declined' end, decided_by = auth.uid(), decided_by_name = v_name, decided_at = now(), decision_note = nullif(btrim(p_note), '') where id = r.id;
  if p_approve then
    for d in select staff_id from job_truck_drivers where truck_id = r.truck_id and day = r.work_date loop perform job_truck_driver_set(r.work_date, null, d.staff_id); end loop;
    insert into truck_crews (truck_id, work_date, driver, contact_no, updated_by, updated_at) values (r.truck_id, r.work_date, r.driver, r.contact_no, auth.uid(), now())
      on conflict (truck_id, work_date) do update set driver = excluded.driver, contact_no = excluded.contact_no, updated_by = excluded.updated_by, updated_at = now();
    insert into job_events (job_id, event_type, notes) select id, 'note', 'Driver changed to ' || r.driver || ' (asked by ' || coalesce(r.asked_by, 'the trucker') || ', approved by ' || v_name || ')'
      from jobs where truck_id = r.truck_id and scheduled_date = r.work_date and status in ('scheduled','dispatched','in_progress','issue');
  end if;
  insert into trucker_log (trucker_id, user_id, staff_id, who, action, detail) values (r.trucker_id, r.user_id, auth.uid(), v_name, case when p_approve then 'driver_approved' else 'driver_declined' end, jsonb_build_object('truck', r.truck_id, 'day', r.work_date, 'driver', r.driver));
  return jsonb_build_object('ok', true);
end $$;

do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'tk\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f); end loop; end $$;
grant execute on function public.tk_login(text,text), public.tk_logout(text), public.tk_set_pass(text,text,text), public.tk_home(text),
  public.tk_set_off(text,uuid,date,date,text,text), public.tk_clear_off(text,uuid), public.tk_set_driver(text,uuid,date,text,text), public.tk_cancel_request(text,uuid) to anon, authenticated;
grant execute on function public.tk_admin_list(), public.tk_admin_save(uuid,uuid,text,text,text,boolean,uuid[]), public.tk_admin_user(uuid,uuid,text,text,text,text,boolean), public.tk_admin_reset(uuid),
  public.tk_admin_preview(uuid,uuid), public.tk_admin_decide(uuid,boolean,text) to authenticated;
