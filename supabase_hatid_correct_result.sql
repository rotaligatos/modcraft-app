-- HATID: correct a completed delivery's result with approval (Rommel 2026-12-17)
-- Project: Social-Content-Manager (nssviuuagtlvxjvvvagt). Migration name: hatid_correct_result.
--
-- Why: S81015 was marked "Delivered — all received" by the driver, but 1 pc came back (blister). The existing undo
-- (ticket_undo_request) sends a completed delivery back to "On site", clears the result, reopens the trip and sends
-- correction messages, so someone has to redo the whole result. This adds a lighter "Correct the delivery result":
--   * dispatch / manager / admin asks with the corrected quantities per line (+ why each short line came back) and a reason;
--   * the same people who approve undos (warehouse manager / their delegate / the person it was passed to / admin) approve;
--   * on approval ONLY delivery_outcome, received (and received_by_name if given) change. Status stays Delivered, the trip,
--     photos, GPS and times stay, and NO message goes out (no client / agent / Chat / QA) — a note goes on the job's history.
-- Rides on ticket_undo_requests: kind 'delivery', from_status = back_to = 'completed', lines = the corrected result
-- {outcome, received, received_by, before:{outcome, received}}, lines_text = readable summary.
-- Same 7-day rule as undo (older: admin only). Blocked while a redelivery / balance job from this delivery exists.

-- The lines a delivery result is counted on — mirrors outcomeLines()/boardRemainder() in hatid.html. Change both together.
create or replace function public.job_outcome_lines(p_job uuid)
returns table(k text, idx int, gauge text, label text, qty numeric)
language sql stable security definer set search_path to 'public' as $$
  with j as (select * from jobs where id = p_job),
  cov as (select (it->>'g')::numeric g, sum(coalesce((it->>'qty')::numeric, 0)) n
            from j, jsonb_array_elements(coalesce(j.items, '[]')) it where it->>'g' is not null group by 1),
  b as (select bp.key g, bp.value::numeric - coalesce((select n from cov where cov.g = bp.key::numeric), 0) n
          from j, jsonb_each_text(coalesce(j.board_pcs, '{}')) bp)
  select 'b' || g, null::int, g, g || 'mm boards', n from b where n > 0
  union all
  select 'i' || (o - 1), (o - 1)::int, null, (it->>'desc') || coalesce(' (' || nullif(it->>'unit', '') || ')', ''), coalesce((it->>'qty')::numeric, 0)
    from j, jsonb_array_elements(coalesce(j.items, '[]')) with ordinality as t(it, o);
$$;
revoke all on function public.job_outcome_lines(uuid) from public, anon;

create or replace function public.job_ret_reason_label(p text) returns text language sql immutable as $$
  select case p when 'damaged' then 'Damaged' when 'wrong_item' then 'Wrong item / color / size' when 'short_loaded' then 'Short-loaded'
                when 'refused' then 'Client refused' when 'site_not_ready' then 'Site not ready / no one to receive' when 'other' then 'Other' else p end;
$$;

create or replace function public.job_outcome_label(p text) returns text language sql immutable as $$
  select case coalesce(p, 'full') when 'full' then 'Delivered — all received' when 'partial' then 'Partial — some returned'
                                  when 'returned' then 'Refused — all returned (backload)' else p end;
$$;

-- Readable "what came back" for a result: "1 × Triplestar … (pc) — Damaged"
create or replace function public.job_outcome_text(p_job uuid, p_outcome text, p_received jsonb) returns text
language sql stable security definer set search_path to 'public' as $$
  select job_outcome_label(p_outcome) || coalesce(' · coming back: ' || string_agg(
           trim(to_char(l.qty - got.q, 'FM999999990.##')) || ' × ' || l.label
           || coalesce(' — ' || job_ret_reason_label(coalesce(p_received->'reasons'->>l.k, p_received->'reasons'->>'all')), ''), ', ' order by l.k), '')
    from job_outcome_lines(p_job) l
    cross join lateral (select case when p_outcome = 'returned' then 0
                                    when l.idx is not null then coalesce((p_received->'items'->>l.idx)::numeric, l.qty)
                                    else coalesce((p_received->'boards'->>l.gauge)::numeric, l.qty) end q) got
   where coalesce(p_outcome, 'full') <> 'full' and l.qty - got.q > 0;
$$;
revoke all on function public.job_outcome_text(uuid, text, jsonb) from public, anon;

/* Ask to correct a completed delivery's result.
   p_received = {items:[49,1], boards:{"18":0}, reasons:{"i0":"damaged"}} — same shape as jobs.received: items[] by item index,
   boards by gauge (missing = all of that line delivered), reasons for every short line. With no item lines on the job, pass p_outcome and
   reasons.all instead. */
create or replace function public.ticket_undo_request_result(p_id uuid, p_reason text, p_received jsonb, p_outcome text default null, p_received_by text default null)
returns ticket_undo_requests language plpgsql security definer set search_path to 'public' as $$
declare me job_staff; pl record; r ticket_undo_requests; j jobs; l record; q numeric; rs text;
  v_items jsonb := '[]'; v_boards jsonb := '{}'; v_reasons jsonb := '{}'; n_lines int := 0; n_short int := 0; n_zero int := 0;
  v_out text; v_rec jsonb; v_txt text; v_same boolean;
  ok_reasons text[] := array['damaged','wrong_item','short_loaded','refused','site_not_ready','other'];
begin
  select * into me from job_staff where id = auth.uid() and active;
  if me.id is null then raise exception 'Sign in first.'; end if;
  if me.role not in ('admin','manager','dispatcher') then raise exception 'Only dispatch, a manager or an admin can ask to correct a delivery result.'; end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'Say why the result is being corrected.'; end if;
  select * into pl from ticket_undo_plan('delivery', p_id);
  if pl.blocked is not null then raise exception '%', pl.blocked; end if;
  if pl.from_status <> 'completed' then raise exception 'Only a delivered (completed) delivery can have its result corrected.'; end if;
  if not (me.companies is null or pl.company = any(me.companies)) then raise exception 'This delivery is not in your company.'; end if;
  if exists (select 1 from ticket_undo_requests x where x.status = 'pending' and x.job_id = p_id) then
    raise exception 'An undo or correction is already waiting for approval on this delivery.'; end if;
  select * into j from jobs where id = p_id;

  for l in select * from job_outcome_lines(p_id) order by idx nulls first, gauge loop
    n_lines := n_lines + 1;
    q := case when l.idx is not null then (p_received->'items'->>l.idx)::numeric else (p_received->'boards'->>l.gauge)::numeric end;
    q := coalesce(q, l.qty);
    if q < 0 or q > l.qty or q <> trunc(q) then raise exception 'Enter a whole number from 0 to % for “%”.', trim(to_char(l.qty, 'FM999999990.##')), l.label; end if;
    if l.idx is not null then v_items := v_items || to_jsonb(q); else v_boards := v_boards || jsonb_build_object(l.gauge, q); end if;
    if q < l.qty then
      n_short := n_short + 1; if q = 0 then n_zero := n_zero + 1; end if;
      rs := p_received->'reasons'->>l.k;
      if rs is null or not rs = any(ok_reasons) then raise exception 'Pick why not all of “%” was delivered.', l.label; end if;
      v_reasons := v_reasons || jsonb_build_object(l.k, rs);
    end if;
  end loop;

  if n_lines > 0 then
    v_out := case when n_short = 0 then 'full' when n_zero = n_lines then 'returned' else 'partial' end;
  else
    v_out := p_outcome;
    if v_out is null or v_out not in ('full','partial','returned') then raise exception 'Choose the delivery result: all received, partial, or refused.'; end if;
    if v_out <> 'full' then
      rs := p_received->'reasons'->>'all';
      if rs is null or not rs = any(ok_reasons) then raise exception 'Pick why not everything was delivered.'; end if;
      v_reasons := jsonb_build_object('all', rs);
    end if;
  end if;
  v_rec := jsonb_build_object('items', v_items, 'boards', v_boards, 'reasons', v_reasons);

  -- nothing actually changes?
  v_same := v_out = coalesce(j.delivery_outcome, 'full')
    and nullif(btrim(coalesce(p_received_by, '')), '') is null
    and coalesce(job_outcome_text(p_id, v_out, v_rec), '') = coalesce(job_outcome_text(p_id, coalesce(j.delivery_outcome, 'full'), coalesce(j.received, '{}')), '');
  if v_same then raise exception 'That is the same result as now — change a quantity or the result first.'; end if;

  v_txt := coalesce(job_outcome_text(p_id, v_out, v_rec), job_outcome_label(v_out))
        || ' (was: ' || coalesce(job_outcome_text(p_id, coalesce(j.delivery_outcome, 'full'), coalesce(j.received, '{}')), job_outcome_label(j.delivery_outcome)) || ')';

  insert into ticket_undo_requests (kind, job_id, company, label, from_status, back_to, step_at, reason, requested_by, requested_name, lines, lines_text)
  values ('delivery', p_id, pl.company, pl.label, 'completed', 'completed', pl.step_at, btrim(p_reason), me.id, coalesce(nullif(btrim(me.name), ''), me.email),
          jsonb_build_object('fix', 'result', 'outcome', v_out, 'received', v_rec, 'received_by', nullif(btrim(coalesce(p_received_by, '')), ''),
                             'before', jsonb_build_object('outcome', j.delivery_outcome, 'received', j.received, 'received_by', j.received_by_name)),
          left(v_txt, 1000))
  returning * into r;
  insert into job_events (job_id, event_type, notes) values (p_id, 'note', '✎ Correction of the delivery result asked: ' || r.lines_text || '. Reason: ' || btrim(p_reason));
  perform ticket_undo_notify(ticket_undo_approvers(pl.company), 'undo_request', 'Correction asked — ' || coalesce(pl.label, ''),
    r.requested_name || ': ' || left(r.lines_text, 250) || ' · ' || left(btrim(p_reason), 200), r.id);
  return r;
end $$;
revoke all on function public.ticket_undo_request_result(uuid, text, jsonb, text, text) from public, anon;
grant execute on function public.ticket_undo_request_result(uuid, text, jsonb, text, text) to authenticated;

-- Apply an approved result correction. Only the result changes — no status/trip change, no messages (no 'completed' event,
-- so job_event_fanout sends nothing).
create or replace function public.ticket_undo_apply_result(r ticket_undo_requests)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare j jobs;
begin
  select * into j from jobs where id = r.job_id for update;
  update jobs set delivery_outcome = r.lines->>'outcome', received = r.lines->'received',
                  received_by_name = coalesce(r.lines->>'received_by', received_by_name)
   where id = j.id;
  insert into job_events (job_id, event_type, notes) values (j.id, 'note',
    '✎ Delivery result corrected: ' || coalesce(r.lines_text, '—') || '. Asked by ' || coalesce(r.requested_name, '—') || ': ' || r.reason
    || '. Approved by ' || coalesce((select coalesce(nullif(btrim(name), ''), email) from job_staff where id = auth.uid()), '—') || '. No messages sent.');
  return jsonb_build_object('corrected', true, 'outcome', r.lines->>'outcome', 'corrections', 0);
end $$;
revoke all on function public.ticket_undo_apply_result(ticket_undo_requests) from public, anon, authenticated;

-- decide: route result corrections to ticket_undo_apply_result; wording for them. Otherwise unchanged.
create or replace function public.ticket_undo_decide(p_req uuid, p_approve boolean, p_note text default null)
returns ticket_undo_requests language plpgsql security definer set search_path to 'public' as $$
declare me job_staff; r ticket_undo_requests; pl record; fx jsonb; nm text; v_for text; v_admin boolean; v_fix boolean;
begin
  select * into me from job_staff where id = auth.uid() and active;
  select * into r from ticket_undo_requests where id = p_req for update;
  if r.id is null then raise exception 'Request not found.'; end if;
  if r.status <> 'pending' then raise exception 'This request was already %.', r.status; end if;
  v_fix := r.kind = 'delivery' and r.lines is not null;
  v_for := ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name);
  if me.id is null or v_for is null then raise exception 'Only the warehouse manager (or someone they delegated) or an admin can approve an undo.'; end if;
  v_admin := me.role = 'admin';
  if r.requested_by = me.id and not v_admin then raise exception 'You can''t approve your own request — the warehouse manager or an admin has to.'; end if;
  nm := coalesce(nullif(btrim(me.name), ''), me.email) || case when v_for <> '' then ' for ' || v_for else '' end;
  if not p_approve then
    if nullif(btrim(coalesce(p_note, '')), '') is null then raise exception 'Say why the % is declined.', case when v_fix then 'correction' else 'undo' end; end if;
    update ticket_undo_requests set status = 'declined', decided_by = me.id, decided_name = nm, decided_for = nullif(v_for, ''), decided_at = now(), decide_note = btrim(p_note) where id = r.id returning * into r;
    if r.kind = 'delivery' then insert into job_events (job_id, event_type, notes) values (r.job_id, 'note', case when v_fix then '✎ Correction declined by ' else '↩ Undo declined by ' end || nm || ': ' || btrim(p_note));
    else perform pk_log(null, r.visit_id, 'undo_declined', nm || ': ' || btrim(p_note)); end if;
    perform ticket_undo_notify(array[r.requested_by], 'undo_declined', case when v_fix then 'Correction declined — ' else 'Undo declined — ' end || coalesce(r.label, ''), nm || ': ' || btrim(p_note), r.id);
    return r;
  end if;
  if not v_admin and r.step_at is not null and r.step_at < now() - interval '7 days' then
    raise exception 'This step is more than 7 days old — only an admin can %.', case when v_fix then 'correct it' else 'undo it' end; end if;
  select * into pl from ticket_undo_plan(r.kind, coalesce(r.job_id, r.visit_id));
  if pl.blocked is not null then raise exception '%', pl.blocked; end if;
  if pl.from_status is distinct from r.from_status then
    raise exception 'The ticket has moved on since the request (now %) — ask again.', ticket_undo_status_label(r.kind, pl.from_status); end if;
  fx := case when v_fix then ticket_undo_apply_result(r) else ticket_undo_apply(r) end;
  update ticket_undo_requests set status = 'approved', decided_by = me.id, decided_name = nm, decided_for = nullif(v_for, ''), decided_at = now(),
         decide_note = nullif(btrim(coalesce(p_note, '')), ''), effects = fx where id = r.id returning * into r;
  perform ticket_undo_notify(array[r.requested_by], 'undo_done', case when v_fix then 'Corrected — ' else 'Undone — ' end || coalesce(r.label, ''),
    case when v_fix then 'Delivery result now: ' || left(coalesce(r.lines_text, ''), 200)
         when r.lines is not null then 'Part of the release put back: ' || left(coalesce(r.lines_text, ''), 200)
         else ticket_undo_status_label(r.kind, r.from_status) || ' → ' || ticket_undo_status_label(r.kind, r.back_to) end || ' · approved by ' || nm, r.id);
  return r;
end $$;

-- for: adds can_correct (completed delivery, nothing pending, not blocked, dispatch/manager/admin)
create or replace function public.ticket_undo_for(p_kind text, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare me job_staff; r ticket_undo_requests; pl record; v_can text;
begin
  select * into me from job_staff where id = auth.uid() and active;
  if me.id is null then return null; end if;
  select * into r from ticket_undo_requests where status = 'pending' and (job_id = p_id or visit_id = p_id) order by created_at desc limit 1;
  select * into pl from ticket_undo_plan(p_kind, p_id);
  if pl.company is null or not (me.companies is null or pl.company = any(me.companies)) then return null; end if;
  v_can := case when r.id is not null then ticket_undo_can(r.company, r.assigned_to, r.forwarded_by_name) end;
  return jsonb_build_object(
    'request', case when r.id is not null then to_jsonb(r) end,
    'can_decide', r.id is not null and v_can is not null and (r.requested_by <> me.id or me.role = 'admin'),
    'decide_for', nullif(v_can, ''),
    'can_forward', r.id is not null and ticket_undo_is_approver(me.id, r.company),
    'can_withdraw', r.id is not null and (r.requested_by = me.id or me.role = 'admin'),
    'can_ask', r.id is null and pl.blocked is null and (
      (p_kind = 'delivery' and me.role in ('admin','manager','dispatcher','field')) or (p_kind = 'pickup' and (me.role in ('admin','manager') or me.pickup_role is not null))),
    'can_correct', r.id is null and pl.blocked is null and p_kind = 'delivery' and pl.from_status = 'completed' and me.role in ('admin','manager','dispatcher'),
    'from_status', pl.from_status, 'back_to', pl.back_to,
    'from_label', ticket_undo_status_label(p_kind, pl.from_status), 'back_label', ticket_undo_status_label(p_kind, pl.back_to),
    'blocked', pl.blocked, 'step_at', pl.step_at);
end $$;
