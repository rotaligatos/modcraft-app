-- HATID: the Load Checker must take 3 to 5 photos of the loaded truck before locking (Rommel 2026-12-02,
-- same rule as pick-up release). Photos live in job-media under loads/<truck>/<date>-t<trip>/; the paths are kept on
-- job_trips.load_photos. Unlocking clears them (files stay in storage; paths go to the unlock event) so the re-check
-- needs fresh photos. Also: the old 'unlock' patch path now follows the approval rule (job_load_can_approve).

alter table public.job_trips add column if not exists load_photos text[];

create or replace function public.job_trip_update(p_date date, p_truck uuid, p_trip integer, p_patch jsonb DEFAULT '{}'::jsonb)
 returns job_trips
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare r job_trips; v_role text; v_name text; t record; n_open int; reason text; ph text[]; n_ph int;
begin
  select role, coalesce(nullif(btrim(name), ''), email) into v_role, v_name from job_staff where id = auth.uid() and active;
  if v_role is null or v_role = 'viewer' or not job_can_access_pool(job_truck_pool(p_truck), false) then raise exception 'Not allowed'; end if;
  r := job_trip_row(p_date, p_truck, p_trip);
  if job_truck_tracked(p_truck, p_date) and not r.tracked then update job_trips set tracked = true where id = r.id; end if;
  if p_patch ? 'target_time' then
    if v_role = 'field' then raise exception 'Only the office sets target times'; end if;
    update job_trips set target_time = nullif(p_patch->>'target_time', '')::time, updated_at = now() where id = r.id;
  end if;
  if p_patch ? 'departed' and (p_patch->>'departed')::boolean then
    update job_trips set departed_at = coalesce(departed_at, now()), departed_by = coalesce(departed_by, auth.uid()), updated_at = now() where id = r.id;
    if r.load_locked_at is not null then perform job_trip_onway(p_date, p_truck, p_trip); end if;
  end if;
  if p_patch ? 'late_reason' then
    update job_trips set late_reason = nullif(p_patch->>'late_reason', ''), late_note = coalesce(nullif(p_patch->>'late_note', ''), late_note), updated_at = now() where id = r.id;
  end if;
  if coalesce((p_patch->>'lock')::boolean, false) and r.load_locked_at is null then
    if v_role not in ('admin','manager','dispatcher') then
      raise exception 'The dispatcher checks and locks the load' using errcode = 'P0001';
    end if;
    select tr.* into t from trucks tr where tr.id = p_truck;
    if not exists (select 1 from job_truck_drivers where day = p_date and truck_id = p_truck)
       and not (coalesce(t.fleet_type, '') <> 'company_owned' and exists (select 1 from truck_crews c where c.truck_id = p_truck and c.work_date = p_date and nullif(btrim(c.driver), '') is not null)) then
      raise exception 'Assign the driver first' using errcode = 'P0001';
    end if;
    select string_agg(coalesce(client_name, quotation_serial), ', ') into reason from jobs where truck_id = p_truck and scheduled_date = p_date and coalesce(trip_no, 1) = p_trip
      and status = 'scheduled' and load_issue is not null;
    if reason is not null then raise exception 'Back with the warehouse (problem at loading): % — lock when it is fixed', reason using errcode = 'P0001'; end if;
    reason := null;
    select string_agg(coalesce(client_name, quotation_serial), ', ') into reason from jobs where truck_id = p_truck and scheduled_date = p_date and coalesce(trip_no, 1) = p_trip
      and status = 'scheduled' and prepared_at is null;
    if reason is not null then raise exception 'Not prepared yet by the warehouse: % — it can''t be loaded until it is (or base gets it allowed without the missing items)', reason using errcode = 'P0001'; end if;
    select count(*) into n_open from jobs where truck_id = p_truck and scheduled_date = p_date and coalesce(trip_no, 1) = p_trip
      and status in ('scheduled','dispatched','in_progress','issue') and coalesce((load_check->>'all')::boolean, false) = false;
    if n_open > 0 then raise exception 'Check every item on every drop of this trip first (% drop(s) not fully checked)', n_open using errcode = 'P0001'; end if;
    -- photos of the load: 3 to 5, uploaded under loads/<truck>/ and really in storage
    select coalesce(array_agg(distinct x), '{}') into ph from jsonb_array_elements_text(coalesce(p_patch->'photos', '[]'::jsonb)) x
     where x like 'loads/' || p_truck::text || '/%';
    select count(*) into n_ph from storage.objects o where o.bucket_id = 'job-media' and o.name = any(ph);
    if n_ph < 3 then raise exception 'Take at least 3 photos of the load before locking' using errcode = 'P0001'; end if;
    if cardinality(ph) > 5 then raise exception '5 photos at most' using errcode = 'P0001'; end if;
    reason := null;
    update job_trips set load_locked_at = now(), load_locked_by = auth.uid(), load_locked_name = v_name, load_photos = ph, updated_at = now() where id = r.id;
    insert into job_events (job_id, event_type, notes, photo_urls)
    select id, 'load_confirmed', 'Load checked and locked by ' || v_name || ' (items, quantity and quality; ' || cardinality(ph) || ' photos)', ph from jobs
     where truck_id = p_truck and scheduled_date = p_date and coalesce(trip_no, 1) = p_trip and status in ('scheduled','dispatched','in_progress','issue');
    insert into job_notifications (user_id, kind, title, body, ref_type, ref_date)
    select d, 'load_locked', '🔒 Load checked — ' || job_trip_label(p_date, p_truck, p_trip),
      v_name || ' checked and locked the load. Do the truck checklist, then tap Load received.', 'trip', p_date
      from job_trip_drivers(p_date, p_truck) d;
    select * into r from job_trips where id = r.id;
  end if;
  if coalesce((p_patch->>'received')::boolean, false) and r.load_received_at is null then
    if r.load_locked_at is null then raise exception 'Wait for the dispatcher to check and lock the load first' using errcode = 'P0001'; end if;
    select tr.* into t from trucks tr where tr.id = p_truck;
    if t.fleet_type = 'company_owned' and not exists (select 1 from job_truck_checks where day = p_date and truck_id = p_truck) then
      raise exception 'Do the truck checklist first — it is needed before this truck''s first trip of the day' using errcode = 'P0001';
    end if;
    update job_trips set load_received_at = now(), load_received_by = auth.uid(), load_received_name = v_name, updated_at = now() where id = r.id;
    insert into job_events (job_id, event_type, notes)
    select id, 'load_received', 'Load received by ' || v_name || case when v_role <> 'field' then ' (marked by the office)' else '' end from jobs
     where truck_id = p_truck and scheduled_date = p_date and coalesce(trip_no, 1) = p_trip and status in ('scheduled','dispatched','in_progress','issue');
    perform job_trip_onway(p_date, p_truck, p_trip);
  end if;
  if coalesce((p_patch->>'unlock')::boolean, false) and r.load_locked_at is not null then
    if not job_load_can_approve(job_trip_companies(p_date, p_truck, p_trip)) then
      raise exception 'Only the Logistics Manager (or someone covering for them) or an admin can unlock a locked load — ask for approval' using errcode = '42501'; end if;
    reason := nullif(btrim(p_patch->>'reason'), '');
    if reason is null then raise exception 'Give the reason for unlocking' using errcode = 'P0001'; end if;
    r := job_trip_unlock_do(r, reason, v_name);
  end if;
  if coalesce((p_patch->>'back')::boolean, false) then
    update job_trips set back_at = coalesce(back_at, now()), back_by = coalesce(back_by, auth.uid()), updated_at = now() where id = r.id;
  end if;
  select * into r from job_trips where id = r.id;
  return r;
end $function$;

create or replace function public.job_trip_unlock_do(r job_trips, p_reason text, p_name text)
 returns job_trips
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare co text; old_ph text[] := r.load_photos;
begin
  perform set_config('hatid.unlock', '1', true);
  update jobs set load_check = null, loaded_at = null, loaded_by = null
   where truck_id = r.truck_id and scheduled_date = r.trip_date and coalesce(trip_no, 1) = r.trip_no and status in ('scheduled','dispatched','in_progress','issue');
  perform set_config('hatid.unlock', '', true);
  update job_trips set load_locked_at = null, load_locked_by = null, load_locked_name = null, load_photos = null,
         load_received_at = null, load_received_by = null, load_received_name = null, updated_at = now()
   where id = r.id returning * into r;
  insert into job_events (job_id, event_type, notes, photo_urls)
  select id, 'load_unlocked', 'Load check unlocked by ' || p_name || ': ' || p_reason || ' — the dispatcher must check and lock it again'
       || case when cardinality(old_ph) > 0 then ' (the earlier load photos are kept here)' else '' end, old_ph from jobs
   where truck_id = r.truck_id and scheduled_date = r.trip_date and coalesce(trip_no, 1) = r.trip_no and status in ('scheduled','dispatched','in_progress','issue');
  insert into job_notifications (user_id, kind, title, body, ref_type, ref_date)
  select d, 'load_unlocked', '🔓 Load check unlocked — ' || job_trip_label(r.trip_date, r.truck_id, r.trip_no), p_name || ': ' || p_reason || '. Wait for the dispatcher to check and lock it again.', 'trip', r.trip_date
    from job_trip_drivers(r.trip_date, r.truck_id) d;
  co := (select company from jobs where truck_id = r.truck_id and scheduled_date = r.trip_date and coalesce(trip_no, 1) = r.trip_no limit 1);
  perform job_notify_office(co, 'load_unlocked', '🔓 Load check unlocked — ' || job_trip_label(r.trip_date, r.truck_id, r.trip_no),
    p_name || ': ' || p_reason || '. Check and lock the load again.', 'truck', r.truck_id, r.trip_date, auth.uid());
  return r;
end $function$;
