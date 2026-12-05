-- Stock transfer for MSSI Direct clients (Rommel, 2026-12-05). Modcraft/KEYSTONE project.
--
-- At release, an MSSI Direct quotation's warehouse material request does NOT go straight to the
-- warehouse. It waits as an ORDER FORM (FO-ADMN-06) for Sales Support (in HATID) to enter the Odoo SO
-- number. Entering the SO turns it into a STOCK TRANSFER SLIP: it gets an STS number and goes to the
-- warehouse (who records what it transferred, partial allowed) and the PMES material receiver.
-- The STS is the existing material request with an STS number, so the warehouse issue and the PMES
-- per-item receiving check work exactly as before. Other companies are untouched.
-- STS numbers are placeholders (STS-TMP-0001...) until Rommel confirms the paper booklet's last number.

alter table public.adm_material_requests drop constraint if exists adm_material_requests_status_check;
alter table public.adm_material_requests add constraint adm_material_requests_status_check
  check (status = any (array['draft','awaiting_so','authorized','partially_issued','issued',
                              'partially_received','received','closed','cancelled']));

alter table public.adm_material_requests
  add column if not exists transfer_flow text,          -- 'order_form' = waits for Sales Support's SO
  add column if not exists order_form_no text,
  add column if not exists so_number text,
  add column if not exists so_entered_by text,
  add column if not exists so_entered_at timestamptz,
  add column if not exists sts_no text;

create sequence if not exists public.adm_order_form_seq;
create sequence if not exists public.adm_sts_seq;

-- MSSI quotation for a Direct client.
create or replace function public.adm_needs_order_form(p_serial text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select public.app_normalize_company(q.company) = 'mssi'
       and coalesce(s.state->'client'->>'type','Direct') = 'Direct'
    from public.quotations q left join public.quotation_states s on s.serial = q.serial
    where q.serial = p_serial), false);
$$;

-- Release sets draft -> authorized; for MSSI Direct warehouse requests it becomes an Order Form instead.
create or replace function public.adm_mr_order_form_hold() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'draft' and new.status = 'authorized' and new.stream = 'warehouse'
     and public.adm_needs_order_form(new.quotation_serial) then
    new.status := 'awaiting_so';
    new.transfer_flow := 'order_form';
    new.order_form_no := coalesce(new.order_form_no, 'OF-' || lpad(nextval('public.adm_order_form_seq')::text, 5, '0'));
  end if;
  return new;
end $$;
drop trigger if exists adm_mr_order_form_hold on public.adm_material_requests;
create trigger adm_mr_order_form_hold before update on public.adm_material_requests
  for each row execute function public.adm_mr_order_form_hold();

-- Warehouse issue and PMES receive must not act on an Order Form that has no SO yet.
do $$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where proname = 'adm_mr_process';
  if position('awaiting_so' in d) = 0 then
    d := replace(d, $q$m.status in ('draft','cancelled','closed')$q$, $q$m.status in ('draft','awaiting_so','cancelled','closed')$q$);
    if position('awaiting_so' in d) = 0 then raise exception 'adm_mr_process: pattern not found'; end if;
    execute d;
  end if;
  select pg_get_functiondef(p.oid) into d from pg_proc p where proname = 'pmes_mr_receive';
  if position('awaiting_so' in d) = 0 then
    d := replace(d, $q$m.status in ('draft','authorized','cancelled','closed')$q$, $q$m.status in ('draft','awaiting_so','authorized','cancelled','closed')$q$);
    if position('awaiting_so' in d) = 0 then raise exception 'pmes_mr_receive: pattern not found'; end if;
    execute d;
  end if;
end $$;

-- ── Functions for the HATID bridge (edge function hatid-transfer, service role only) ──────────────
-- p_cos: HATID company codes the person sees (null = all).
create or replace function public.adm_xfer_co_ok(p_company text, p_cos text[]) returns boolean
language sql immutable as $$
  select p_cos is null or (case public.app_normalize_company(p_company)
      when 'mssi' then 'MSSI' when 'wcl' then 'WCLI' when 'cwl' then 'CWLI' end) = any(p_cos);
$$;

create or replace function public.adm_xfer_list(p_cos text[]) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'sort' desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'id', m.id, 'mr_no', m.mr_no, 'order_form_no', m.order_form_no, 'sts_no', m.sts_no,
      'status', m.status, 'so_number', m.so_number, 'so_entered_by', m.so_entered_by, 'so_entered_at', m.so_entered_at,
      'serial', m.quotation_serial, 'company', m.company, 'job_code', m.pmes_job_code,
      'authorized_at', m.authorized_at, 'processed_by', m.processed_by, 'processed_at', m.processed_at,
      'received_by', m.received_by, 'received_at', m.received_at,
      'client', q.client_name, 'project', q.project_name, 'prepared_by', q.prepared_by, 'agent', q.agent,
      'sort', coalesce(m.so_entered_at, m.authorized_at, m.created_at),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'no', l.line_no, 'item', l.item_name,
                  'unit', l.unit, 'qty', l.qty, 'issued', coalesce(l.qty_issued,0), 'received', coalesce(l.qty_received,0),
                  'area', l.area, 'condition', l.receive_condition) order by l.line_no), '[]'::jsonb)
                from public.adm_mr_lines l where l.mr_id = m.id)) x
    from public.adm_material_requests m left join public.quotations q on q.serial = m.quotation_serial
    where m.transfer_flow = 'order_form' and m.status <> 'cancelled'
      and public.adm_xfer_co_ok(m.company, p_cos)
      and (m.status not in ('received','closed') or coalesce(m.received_at, m.updated_at) > now() - interval '30 days')
  ) t;
$$;

create or replace function public.adm_xfer_set_so(p_mr uuid, p_so text, p_actor text, p_cos text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.adm_material_requests%rowtype; so text := nullif(upper(btrim(p_so)), ''); sts text;
begin
  if so is null then raise exception 'Enter the Odoo SO number.'; end if;
  if length(so) > 40 then raise exception 'That SO number is too long.'; end if;
  select * into m from public.adm_material_requests where id = p_mr for update;
  if not found or m.transfer_flow is distinct from 'order_form' then raise exception 'Order Form not found.'; end if;
  if not public.adm_xfer_co_ok(m.company, p_cos) then raise exception 'That Order Form belongs to another company.'; end if;
  if m.status <> 'awaiting_so' then raise exception 'This Order Form already has SO % (Stock Transfer Slip %).', m.so_number, m.sts_no; end if;
  sts := 'STS-TMP-' || lpad(nextval('public.adm_sts_seq')::text, 4, '0');
  update public.adm_material_requests set so_number = so, so_entered_by = p_actor, so_entered_at = now(),
         sts_no = sts, status = 'authorized' where id = p_mr;
  insert into public.adm_audit_log(actor, action, entity, entity_id, serial, detail)
  values (p_actor, 'mr.order_form_so', 'adm_material_requests', p_mr::text, m.quotation_serial,
          jsonb_build_object('order_form_no', m.order_form_no, 'so', so, 'sts_no', sts));
  return jsonb_build_object('ok', true, 'sts_no', sts, 'so', so);
end $$;

-- Warehouse records what it transferred (partial allowed). Same rules as adm_mr_process.
create or replace function public.adm_xfer_transferred(p_mr uuid, p_lines jsonb, p_actor text, p_cos text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.adm_material_requests%rowtype; r jsonb; l public.adm_mr_lines%rowtype; v numeric; tot numeric; iss numeric; st text;
begin
  select * into m from public.adm_material_requests where id = p_mr for update;
  if not found or m.transfer_flow is distinct from 'order_form' then raise exception 'Stock Transfer Slip not found.'; end if;
  if not public.adm_xfer_co_ok(m.company, p_cos) then raise exception 'That Stock Transfer Slip belongs to another company.'; end if;
  if m.status in ('awaiting_so','draft','cancelled','closed') then raise exception 'Nothing to transfer: this slip is %.', m.status; end if;
  for r in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    select * into l from public.adm_mr_lines where id = (r->>'id')::uuid and mr_id = p_mr;
    if not found then raise exception 'A line does not belong to this slip.'; end if;
    v := (r->>'qty')::numeric;
    if v is null or v < 0 then raise exception 'Transferred quantity must be 0 or more (line %).', l.line_no; end if;
    if v > l.qty then raise exception 'Line % (%): % transferred is more than the % on the slip.', l.line_no, l.item_name, v, l.qty; end if;
    if v < coalesce(l.qty_received,0) then raise exception 'Line %: PMES already received %; cannot record less than that.', l.line_no, l.qty_received; end if;
    update public.adm_mr_lines set qty_issued = v where id = l.id;
  end loop;
  select sum(qty), sum(coalesce(qty_issued,0)) into tot, iss from public.adm_mr_lines where mr_id = p_mr;
  st := case when iss <= 0 then 'authorized' when iss >= tot then 'issued' else 'partially_issued' end;
  if m.status in ('partially_received','received') then st := m.status; end if;
  update public.adm_material_requests set status = st,
    processed_by = case when iss > 0 then p_actor else null end, processed_at = case when iss > 0 then now() else null end
  where id = p_mr;
  insert into public.adm_audit_log(actor, action, entity, entity_id, serial, detail)
  values (p_actor, 'mr.transfer', 'adm_material_requests', p_mr::text, m.quotation_serial,
          jsonb_build_object('sts_no', m.sts_no, 'status', st, 'transferred', iss, 'requested', tot, 'lines', p_lines));
  return jsonb_build_object('ok', true, 'status', st, 'transferred', iss, 'requested', tot);
end $$;

revoke all on function public.adm_xfer_list(text[]) from public, anon, authenticated;
revoke all on function public.adm_xfer_set_so(uuid, text, text, text[]) from public, anon, authenticated;
revoke all on function public.adm_xfer_transferred(uuid, jsonb, text, text[]) from public, anon, authenticated;
grant execute on function public.adm_xfer_list(text[]) to service_role;
grant execute on function public.adm_xfer_set_so(uuid, text, text, text[]) to service_role;
grant execute on function public.adm_xfer_transferred(uuid, jsonb, text, text[]) to service_role;
