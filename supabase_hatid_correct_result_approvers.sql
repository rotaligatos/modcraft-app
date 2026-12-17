-- HATID: "Correct delivery result" is approved by the Supply Chain Manager or the Logistics Manager
-- (own position, or handed over in My delegations), or an admin. 2026-12-17, Rommel:
-- "As long as the supervisor can access it and for approval of the supply chain manager or logistics manager."
-- The supervisor (role dispatcher, position supervisor) can already ask (ticket_undo_request_result allows
-- admin/manager/dispatcher). Undo requests keep the warehouse-manager approvers; only corrections change.
-- A correction request = ticket_undo_requests.kind = 'delivery' and lines is not null.

-- '' = may approve in own right (or admin); a name = may approve for that person (delegation); null = may not.
create or replace function job_result_can(p_company text) returns text
language plpgsql stable security definer set search_path = public as $$
declare me job_staff; nm text;
begin
  select * into me from job_staff where id = auth.uid() and active;
  if me.id is null then return null; end if;
  if me.role = 'admin' then return ''; end if;
  if me.positions is null then return case when me.role = 'manager' and (me.companies is null or p_company = any(me.companies)) then '' end; end if;
  if exists (select 1 from jsonb_array_elements(me.positions) e where e->>'p' in ('scm','log_manager')
              and (jsonb_typeof(e->'co') <> 'array' or jsonb_array_length(e->'co') = 0 or (e->'co') ? p_company)) then return ''; end if;
  select coalesce(nullif(btrim(f.name), ''), f.email) into nm from job_delegations g join job_staff f on f.id = g.from_id
   where g.to_id = me.id and g.active and (g.until is null or g.until > now()) and g.position in ('scm','log_manager')
     and (g.companies is null or cardinality(g.companies) = 0 or p_company = any(g.companies)) limit 1;
  return nm;
end $$;

-- Who is told a correction is waiting: SCM / Logistics Manager holders and their delegates; admins only if none.
create or replace function job_result_approvers(p_company text) returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare v uuid[];
begin
  select coalesce(array_agg(distinct u), '{}') into v from (
    select s.id u from job_staff s where s.active and exists (select 1 from jsonb_array_elements(coalesce(s.positions, '[]')) e
      where e->>'p' in ('scm','log_manager') and (jsonb_typeof(e->'co') <> 'array' or jsonb_array_length(e->'co') = 0 or (e->'co') ? p_company))
    union
    select g.to_id from job_delegations g join job_staff t on t.id = g.to_id and t.active
     where g.active and (g.until is null or g.until > now()) and g.position in ('scm','log_manager')
       and (g.companies is null or cardinality(g.companies) = 0 or p_company = any(g.companies))) x;
  if cardinality(v) = 0 then
    select coalesce(array_agg(id), '{}') into v from job_staff where active and role = 'admin';
  end if;
  return v;
end $$;

revoke all on function job_result_can(text) from public, anon;
revoke all on function job_result_approvers(text) from public, anon, authenticated;
grant execute on function job_result_can(text) to authenticated;

-- Patch the existing functions in place (each pattern must match exactly once).
create or replace function pg_temp.patch(fn regprocedure, a text, b text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn); n int;
begin
  n := (length(d) - length(replace(d, a, ''))) / greatest(length(a), 1);
  if n <> 1 then raise exception 'patch % : pattern found % times: %', fn, n, left(a, 80); end if;
  execute replace(d, a, b);
end $$;

select pg_temp.patch('ticket_undo_request_result(uuid,text,jsonb,text,text)'::regprocedure,
  $a$perform ticket_undo_notify(ticket_undo_approvers(pl.company), 'undo_request', 'Correction asked$a$,
  $b$perform ticket_undo_notify(job_result_approvers(pl.company), 'undo_request', 'Correction asked$b$);

select pg_temp.patch('ticket_undo_decide(uuid,boolean,text)'::regprocedure,
  $a$v_for := ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name);$a$,
  $b$v_for := case when v_fix then job_result_can(r.company) else ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name) end;
  if v_fix and (me.id is null or v_for is null) then raise exception 'Only the Supply Chain Manager or the Logistics Manager (or someone they handed the job to) can approve a correction.'; end if;
  if v_fix and r.requested_by = me.id and me.role <> 'admin' then raise exception 'You can''t approve your own correction — the Supply Chain Manager or the Logistics Manager has to.'; end if;$b$);

select pg_temp.patch('ticket_undo_for(text,uuid)'::regprocedure,
  $a$v_can := case when r.id is not null then ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name) end;$a$,
  $b$v_can := case when r.id is not null then case when r.kind = 'delivery' and r.lines is not null then job_result_can(r.company) else ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name) end end;$b$);
select pg_temp.patch('ticket_undo_for(text,uuid)'::regprocedure,
  $a$'can_forward', r.id is not null and ticket_undo_is_approver(me.id, r.company),$a$,
  $b$'can_forward', r.id is not null and not (r.kind = 'delivery' and r.lines is not null) and ticket_undo_is_approver(me.id, r.company),$b$);

select pg_temp.patch('ticket_undo_mine()'::regprocedure,
  $a$ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name) can from$a$,
  $b$case when r.kind = 'delivery' and r.lines is not null then job_result_can(r.company) else ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name) end can from$b$);
select pg_temp.patch('ticket_undo_mine()'::regprocedure,
  $a$'can_forward', x.status = 'pending' and (ticket_undo_is_approver$a$,
  $b$'can_forward', x.status = 'pending' and not (x.kind = 'delivery' and x.lines is not null) and (ticket_undo_is_approver$b$);

select pg_temp.patch('ticket_undo_forward(uuid,uuid)'::regprocedure,
  $a$if r.id is null or r.status <> 'pending' then raise exception 'This request is no longer waiting.'; end if;$a$,
  $b$if r.id is null or r.status <> 'pending' then raise exception 'This request is no longer waiting.'; end if;
  if r.kind = 'delivery' and r.lines is not null then raise exception 'A correction goes to the Supply Chain or Logistics Manager — it can''t be passed on.'; end if;$b$);

-- Part 2 (same day): the Logistics Supervisor may ask even if their role is not dispatcher.
create or replace function job_result_can_ask(s job_staff) returns boolean
language sql stable security definer set search_path = public as $$
  select s.id is not null and s.active and (s.role in ('admin','manager','dispatcher')
    or exists (select 1 from jsonb_array_elements(coalesce(s.positions, '[]')) e where e->>'p' in ('supervisor','log_manager','scm')));
$$;
revoke all on function job_result_can_ask(job_staff) from public, anon, authenticated;

select pg_temp.patch('ticket_undo_request_result(uuid,text,jsonb,text,text)'::regprocedure,
  $a$if me.role not in ('admin','manager','dispatcher') then raise exception 'Only dispatch, a manager or an admin can ask to correct a delivery result.'; end if;$a$,
  $b$if not job_result_can_ask(me) then raise exception 'Only the logistics supervisor, dispatch, a manager or an admin can ask to correct a delivery result.'; end if;$b$);
select pg_temp.patch('ticket_undo_for(text,uuid)'::regprocedure,
  $a$pl.from_status = 'completed' and me.role in ('admin','manager','dispatcher'),$a$,
  $b$pl.from_status = 'completed' and job_result_can_ask(me),$b$);
