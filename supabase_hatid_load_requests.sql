-- HATID: undoing a locked load needs the Logistics Manager's approval (Rommel 2026-12-02).
-- Two requests, both from the office (checker, scheduler, supervisor, manager):
--   unlock  — a mistake in a locked load; the load is checked and locked again.
--   move    — the truck broke down before leaving; the drops move to another truck, which is checked and locked again.
-- Approved by: an admin, or the Logistics Manager of every company on the trip (own position or handed over
-- through My delegations, e.g. to the supervisor). An approver asking is approved at once (still recorded).
-- Only before the truck leaves.

create table if not exists public.job_load_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('unlock','move')),
  trip_date date not null,
  truck_id uuid not null references public.trucks(id) on delete cascade,
  trip_no int not null,
  to_truck uuid references public.trucks(id) on delete set null,
  to_trip int,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  companies text[],
  info jsonb,
  requested_by uuid, requested_by_name text, requested_at timestamptz not null default now(),
  decided_by uuid, decided_by_name text, decided_at timestamptz, decision_note text
);
create unique index if not exists job_load_requests_one_pending on public.job_load_requests (trip_date, truck_id, trip_no) where status = 'pending';
create index if not exists job_load_requests_date on public.job_load_requests (trip_date);
alter table public.job_load_requests enable row level security;
create policy jlr_read on public.job_load_requests for select to authenticated using (job_can_access_pool(job_truck_pool(truck_id), false));
revoke insert, update, delete on public.job_load_requests from anon, authenticated;
grant select on public.job_load_requests to authenticated;

-- companies of the open drops on a trip
create or replace function public.job_trip_companies(p_date date, p_truck uuid, p_trip int)
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct company order by company) filter (where company is not null), '{}')
    from jobs where truck_id = p_truck and scheduled_date = p_date and coalesce(trip_no, 1) = p_trip
     and status in ('scheduled','dispatched','in_progress','issue');
$$;

-- may this person approve undoing a load for these companies?
create or replace function public.job_load_approver_of(s public.job_staff, p_companies text[])
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_all jsonb; c text;
begin
  if s.id is null or not s.active then return false; end if;
  if s.role = 'admin' then return true; end if;
  if s.positions is null then return s.role = 'manager'; end if;
  v_all := s.positions || coalesce((select jsonb_agg(jsonb_build_object('p', g.position, 'co', to_jsonb(g.companies)))
             from job_delegations g where g.to_id = s.id and g.active and (g.until is null or g.until > now())), '[]');
  if coalesce(array_length(p_companies, 1), 0) = 0 then
    return exists (select 1 from jsonb_array_elements(v_all) e where e->>'p' = 'log_manager');
  end if;
  foreach c in array p_companies loop
    if not exists (select 1 from jsonb_array_elements(v_all) e where e->>'p' = 'log_manager'
                     and (jsonb_typeof(e->'co') <> 'array' or jsonb_array_length(e->'co') = 0 or (e->'co') ? c)) then
      return false;
    end if;
  end loop;
  return true;
end $$;

create or replace function public.job_load_can_approve(p_companies text[])
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select job_load_approver_of(s, p_companies) from job_staff s where s.id = auth.uid()), false);
$$;

-- the trip has left (or is leaving)
create or replace function public.job_trip_gone(p_date date, p_truck uuid, p_trip int)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from job_trips t where t.trip_date = p_date and t.truck_id = p_truck and t.trip_no = p_trip
                   and (t.departed_at is not null or t.gps_left_at is not null))
      or exists (select 1 from jobs j where j.truck_id = p_truck and j.scheduled_date = p_date and coalesce(j.trip_no, 1) = p_trip
                   and j.status in ('dispatched','in_progress','issue','completed'));
$$;

create or replace function public.job_load_decide(p_id uuid, p_approve boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r job_load_requests; tr job_trips; v_name text; note text := nullif(btrim(p_note), ''); lbl text; lbl2 text;
        base int; n int := 0; co text;
begin
  select * into r from job_load_requests where id = p_id for update;
  if r.id is null then raise exception 'Request not found' using errcode = 'P0001'; end if;
  if r.status <> 'pending' then raise exception 'This request was already %', r.status using errcode = 'P0001'; end if;
  if not job_load_can_approve(r.companies) then
    raise exception 'Only the Logistics Manager (or someone covering for them) or an admin can approve this' using errcode = '42501';
  end if;
  select coalesce(nullif(btrim(name), ''), email) into v_name from job_staff where id = auth.uid();
  lbl := job_trip_label(r.trip_date, r.truck_id, r.trip_no);
  co := r.companies[1];

  if not p_approve then
    update job_load_requests set status = 'declined', decided_by = auth.uid(), decided_by_name = v_name, decided_at = now(), decision_note = note where id = r.id;
    if r.requested_by is not null and r.requested_by is distinct from auth.uid() then
      insert into job_notifications (user_id, kind, title, body, ref_type, ref_date)
      values (r.requested_by, 'load_request_declined', '⛔ Not approved — ' || case r.kind when 'move' then 'move load, ' else 'unlock, ' end || lbl,
              v_name || coalesce(': ' || note, '') || '. The load stays locked.', 'trip', r.trip_date);
    end if;
    return jsonb_build_object('ok', true, 'status', 'declined');
  end if;

  select * into tr from job_trips where trip_date = r.trip_date and truck_id = r.truck_id and trip_no = r.trip_no;
  if job_trip_gone(r.trip_date, r.truck_id, r.trip_no) then
    raise exception 'This truck has already left — it can’t be unlocked or moved now' using errcode = 'P0001'; end if;

  if r.kind = 'unlock' then
    if tr.load_locked_at is not null then
      perform job_trip_unlock_do(tr, r.reason || coalesce(' (asked by ' || nullif(r.requested_by_name, v_name) || ')', ''), v_name);
    end if;
  else
    if r.to_truck is null then raise exception 'No truck to move to' using errcode = 'P0001'; end if;
    if exists (select 1 from job_trips t where t.trip_date = r.trip_date and t.truck_id = r.to_truck and t.trip_no = r.to_trip and t.load_locked_at is not null) then
      raise exception 'The other truck’s load is already locked — unlock it first or pick another trip' using errcode = 'P0001'; end if;
    if job_trip_gone(r.trip_date, r.to_truck, r.to_trip) then
      raise exception 'The other truck has already left on that trip' using errcode = 'P0001'; end if;
    lbl2 := job_trip_label(r.trip_date, r.to_truck, r.to_trip);
    if tr.load_locked_at is not null then
      perform job_trip_unlock_do(tr, 'moving the load to ' || lbl2 || ' — ' || r.reason, v_name);
    end if;
    select coalesce(max(drop_seq), 0) into base from jobs where truck_id = r.to_truck and scheduled_date = r.trip_date and coalesce(trip_no, 1) = r.to_trip;
    perform set_config('hatid.plan_apply', '1', true);
    perform set_config('hatid.skip_reorder', '1', true);
    with mv as (
      select id, row_number() over (order by drop_seq nulls last, created_at) rn from jobs
       where truck_id = r.truck_id and scheduled_date = r.trip_date and coalesce(trip_no, 1) = r.trip_no and status = 'scheduled')
    update jobs j set truck_id = r.to_truck, trip_no = r.to_trip, drop_seq = base + mv.rn, load_check = null, loaded_at = null, loaded_by = null
      from mv where j.id = mv.id;
    get diagnostics n = row_count;
    perform set_config('hatid.plan_apply', '', true);
    perform set_config('hatid.skip_reorder', '', true);
    insert into job_events (job_id, event_type, notes)
    select id, 'load_moved', 'Moved from ' || lbl || ' to ' || lbl2 || ' — ' || r.reason || ' (approved by ' || v_name || '). Check and lock the load on the new truck.'
      from jobs where truck_id = r.to_truck and scheduled_date = r.trip_date and coalesce(trip_no, 1) = r.to_trip and status = 'scheduled';
    insert into job_notifications (user_id, kind, title, body, ref_type, ref_date)
    select d, 'load_moved', '🚚 Load moved off your truck — ' || lbl, 'The drops go on ' || lbl2 || ': ' || r.reason || '. Unload for the transfer.', 'trip', r.trip_date
      from job_trip_drivers(r.trip_date, r.truck_id) d;
    insert into job_notifications (user_id, kind, title, body, ref_type, ref_date)
    select d, 'load_moved', '🚚 Load moved to your truck — ' || lbl2, n || ' drop(s) from ' || lbl || '. Wait for the load to be checked and locked before you receive it.', 'trip', r.trip_date
      from job_trip_drivers(r.trip_date, r.to_truck) d;
    perform job_notify_office(co, 'load_moved', '🚚 Load moved — ' || lbl || ' → ' || lbl2,
      v_name || ' approved: ' || r.reason || '. Check and lock the load on ' || lbl2 || ' again.', 'truck', r.to_truck, r.trip_date, auth.uid());
  end if;

  update job_load_requests set status = 'approved', decided_by = auth.uid(), decided_by_name = v_name, decided_at = now(), decision_note = note,
         info = coalesce(info, '{}') || jsonb_build_object('moved', n) where id = r.id;
  if r.requested_by is not null and r.requested_by is distinct from auth.uid() then
    insert into job_notifications (user_id, kind, title, body, ref_type, ref_date)
    values (r.requested_by, 'load_request_approved', '✅ Approved — ' || case r.kind when 'move' then 'load moved, ' else 'unlocked, ' end || lbl,
            v_name || coalesce(': ' || note, '') || '. Check and lock the load again.', 'trip', r.trip_date);
  end if;
  return jsonb_build_object('ok', true, 'status', 'approved', 'moved', n);
end $$;

create or replace function public.job_load_request(p_date date, p_truck uuid, p_trip int, p_kind text, p_reason text,
                                                   p_to_truck uuid default null, p_to_trip int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare tr job_trips; v_name text; reason text := nullif(btrim(p_reason), ''); cos text[]; rid uuid; lbl text; lbl2 text;
        kg_move numeric; kg_there numeric; max_kg numeric; to_trip int := coalesce(p_to_trip, 1); res jsonb; appr uuid[];
begin
  if not job_is_office() or not job_can_access_pool(job_truck_pool(p_truck), false) then
    raise exception 'Only office staff can ask for this' using errcode = '42501'; end if;
  if p_kind not in ('unlock','move') then raise exception 'Unknown request' using errcode = 'P0001'; end if;
  if reason is null then raise exception 'Give the reason' using errcode = 'P0001'; end if;
  select * into tr from job_trips where trip_date = p_date and truck_id = p_truck and trip_no = p_trip;
  if tr.load_locked_at is null then raise exception 'This load is not locked' using errcode = 'P0001'; end if;
  if job_trip_gone(p_date, p_truck, p_trip) then
    raise exception 'This truck has already left — it can’t be unlocked or moved now' using errcode = 'P0001'; end if;
  if exists (select 1 from job_load_requests where trip_date = p_date and truck_id = p_truck and trip_no = p_trip and status = 'pending') then
    raise exception 'A request for this truck is already waiting for approval' using errcode = 'P0001'; end if;
  cos := job_trip_companies(p_date, p_truck, p_trip);
  lbl := job_trip_label(p_date, p_truck, p_trip);
  if p_kind = 'move' then
    if p_to_truck is null then raise exception 'Choose the truck to move the load to' using errcode = 'P0001'; end if;
    if p_to_truck = p_truck then raise exception 'Choose a different truck' using errcode = 'P0001'; end if;
    if not exists (select 1 from trucks where id = p_to_truck and status = 'active' and removed_at is null) then
      raise exception 'That truck is not available' using errcode = 'P0001'; end if;
    if not job_can_access_pool(job_truck_pool(p_to_truck), false) then raise exception 'You can’t use that truck' using errcode = '42501'; end if;
    if exists (select 1 from job_trips t where t.trip_date = p_date and t.truck_id = p_to_truck and t.trip_no = to_trip and t.load_locked_at is not null) then
      raise exception 'That truck’s load for trip % is already locked — pick another trip', to_trip using errcode = 'P0001'; end if;
    if job_trip_gone(p_date, p_to_truck, to_trip) then raise exception 'That truck has already left on trip %', to_trip using errcode = 'P0001'; end if;
    select coalesce(sum(estimated_weight_kg), 0) into kg_move from jobs where truck_id = p_truck and scheduled_date = p_date and coalesce(trip_no, 1) = p_trip and status = 'scheduled';
    select coalesce(sum(estimated_weight_kg), 0) into kg_there from jobs where truck_id = p_to_truck and scheduled_date = p_date and coalesce(trip_no, 1) = to_trip and status = 'scheduled';
    select max_weight_kg into max_kg from trucks where id = p_to_truck;
    lbl2 := job_trip_label(p_date, p_to_truck, to_trip);
  end if;
  select coalesce(nullif(btrim(name), ''), email) into v_name from job_staff where id = auth.uid();
  insert into job_load_requests (kind, trip_date, truck_id, trip_no, to_truck, to_trip, reason, companies, info, requested_by, requested_by_name)
  values (p_kind, p_date, p_truck, p_trip, case when p_kind = 'move' then p_to_truck end, case when p_kind = 'move' then to_trip end, reason, cos,
          case when p_kind = 'move' then jsonb_build_object('kg_move', kg_move, 'kg_there', kg_there, 'max_kg', max_kg, 'to_label', lbl2) end,
          auth.uid(), v_name)
  returning id into rid;
  if job_load_can_approve(cos) then
    res := job_load_decide(rid, true, null);
    return res || jsonb_build_object('id', rid, 'self', true);
  end if;
  -- the Logistics Manager(s) and anyone covering for them; admins only when nobody else can approve
  select coalesce(array_agg(s.id), '{}') into appr from job_staff s
   where s.id <> auth.uid() and job_load_approver_of(s, cos)
     and (s.role <> 'admin' or coalesce(s.positions, '[]') @> '[{"p":"log_manager"}]');
  if cardinality(appr) = 0 then
    select coalesce(array_agg(s.id), '{}') into appr from job_staff s where s.id <> auth.uid() and s.active and s.role = 'admin';
  end if;
  insert into job_notifications (user_id, kind, title, body, ref_type, ref_date)
  select s.id, 'load_request', case p_kind when 'move' then '🚚 Approve moving a load — ' else '🔓 Approve unlocking a load — ' end || lbl,
         v_name || ' asks' || case p_kind when 'move' then ' to move it to ' || lbl2 else ' to unlock it' end || ': ' || reason || '. Open Trips to approve or decline.',
         'trip', p_date
    from job_staff s where s.id = any(appr);
  return jsonb_build_object('ok', true, 'status', 'pending', 'id', rid,
    'approvers', (select coalesce(jsonb_agg(coalesce(nullif(btrim(s.name), ''), s.email) order by s.name), '[]') from job_staff s where s.id = any(appr)));
end $$;

create or replace function public.job_load_cancel(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r job_load_requests;
begin
  select * into r from job_load_requests where id = p_id for update;
  if r.id is null or r.status <> 'pending' then return; end if;
  if r.requested_by is distinct from auth.uid() and not job_load_can_approve(r.companies) then
    raise exception 'Only the person who asked can cancel it' using errcode = '42501'; end if;
  update job_load_requests set status = 'cancelled', decided_by = auth.uid(), decided_at = now(),
         decided_by_name = (select coalesce(nullif(btrim(name), ''), email) from job_staff where id = auth.uid()) where id = r.id;
end $$;

-- the direct unlock now follows the same rule (no longer the supervisor's Review step on its own)
create or replace function public.job_trip_unlock(p_date date, p_truck uuid, p_trip integer, p_reason text)
returns job_trips language plpgsql security definer set search_path = public as $$
declare r job_trips; v_name text; reason text := nullif(btrim(p_reason), '');
begin
  if not job_load_can_approve(job_trip_companies(p_date, p_truck, p_trip)) or not job_can_access_pool(job_truck_pool(p_truck), false) then
    raise exception 'Only the Logistics Manager (or someone covering for them) or an admin can unlock a locked load — ask for approval' using errcode = '42501'; end if;
  if reason is null then raise exception 'Give the reason for unlocking' using errcode = 'P0001'; end if;
  select coalesce(nullif(btrim(name), ''), email) into v_name from job_staff where id = auth.uid();
  select * into r from job_trips where trip_date = p_date and truck_id = p_truck and trip_no = p_trip;
  if r.id is null or r.load_locked_at is null then return r; end if;
  return job_trip_unlock_do(r, reason, v_name);
end $$;

revoke all on function public.job_load_request(date, uuid, int, text, text, uuid, int) from public, anon;
revoke all on function public.job_load_decide(uuid, boolean, text) from public, anon;
revoke all on function public.job_load_cancel(uuid) from public, anon;
revoke all on function public.job_load_can_approve(text[]) from public, anon;
revoke all on function public.job_load_approver_of(public.job_staff, text[]) from public, anon, authenticated;
grant execute on function public.job_load_request(date, uuid, int, text, text, uuid, int) to authenticated;
grant execute on function public.job_load_decide(uuid, boolean, text) to authenticated;
grant execute on function public.job_load_cancel(uuid) to authenticated;
grant execute on function public.job_load_can_approve(text[]) to authenticated;
