-- Stock transfer for WCLI jobs (Rommel, 2026-12-05). Modcraft/KEYSTONE project.
-- The transfer is triggered in Odoo by the sales agent. After KEYSTONE verifies payment (and the SO is on the
-- gate), the job's warehouse material request waits for Sales Support (HATID) to load the exported Odoo
-- ticket. The ticket's items REPLACE the quotation's list (the official list is Odoo's), with the SO and the
-- SI number as references (the SI itself stays in Odoo and travels on paper). It then goes to the warehouse
-- and the PMES material receiver exactly like an MSSI Stock Transfer Slip.

alter table public.adm_material_requests
  add column if not exists si_number text,
  add column if not exists ticket_ref text;

-- Which transfer path a quotation follows: MSSI Direct = Order Form; WCLI = Odoo ticket; others = none.
create or replace function public.adm_transfer_flow(p_serial text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when public.app_normalize_company(q.company) = 'mssi' and coalesce(s.state->'client'->>'type','Direct') = 'Direct' then 'order_form'
    when public.app_normalize_company(q.company) = 'wcl' then 'odoo_ticket'
  end
  from public.quotations q left join public.quotation_states s on s.serial = q.serial
  where q.serial = p_serial;
$$;

create or replace function public.adm_mr_order_form_hold() returns trigger
language plpgsql security definer set search_path = public as $$
declare f text;
begin
  if old.status = 'draft' and new.status = 'authorized' and new.stream = 'warehouse' then
    f := public.adm_transfer_flow(new.quotation_serial);
    if f is not null then
      new.status := 'awaiting_so';
      new.transfer_flow := f;
      if f = 'order_form' then
        new.order_form_no := coalesce(new.order_form_no, 'OF-' || lpad(nextval('public.adm_order_form_seq')::text, 5, '0'));
      end if;
    end if;
  end if;
  return new;
end $$;

-- The HATID list shows both kinds now.
do $$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where proname = 'adm_xfer_list';
  if position('odoo_ticket' in d) = 0 then
    d := replace(d, $q$where m.transfer_flow = 'order_form' and$q$, $q$where m.transfer_flow in ('order_form','odoo_ticket') and$q$);
    d := replace(d, $q$'status', m.status, 'so_number'$q$, $q$'flow', m.transfer_flow, 'si_number', m.si_number, 'ticket_ref', m.ticket_ref,
      'gate_so', (select g.odoo_so from public.adm_release_gates g where g.id = m.gate_id), 'status', m.status, 'so_number'$q$);
    if position('odoo_ticket' in d) = 0 or position('gate_so' in d) = 0 then raise exception 'adm_xfer_list: pattern not found'; end if;
    execute d;
  end if;
  select pg_get_functiondef(p.oid) into d from pg_proc p where proname = 'adm_xfer_transferred';
  if position('odoo_ticket' in d) = 0 then
    d := replace(d, $q$m.transfer_flow is distinct from 'order_form'$q$, $q$m.transfer_flow not in ('order_form','odoo_ticket')$q$);
    if position('odoo_ticket' in d) = 0 then raise exception 'adm_xfer_transferred: pattern not found'; end if;
    execute d;
  end if;
end $$;

-- Sales Support loads the exported Odoo ticket: its items become the list; SO + SI kept as references.
create or replace function public.adm_xfer_load_ticket(p_mr uuid, p_so text, p_si text, p_ticket text, p_lines jsonb, p_actor text, p_cos text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.adm_material_requests%rowtype; gso text; so text := nullif(upper(btrim(coalesce(p_so,''))),'');
        si text := nullif(upper(btrim(coalesce(p_si,''))),''); r jsonb; i int := 0; q numeric; nm text; lid uuid; sts text;
begin
  select * into m from public.adm_material_requests where id = p_mr for update;
  if not found or m.transfer_flow is distinct from 'odoo_ticket' then raise exception 'WCLI transfer not found.'; end if;
  if not public.adm_xfer_co_ok(m.company, p_cos) then raise exception 'That transfer belongs to another company.'; end if;
  if m.status <> 'awaiting_so' then raise exception 'The Odoo ticket was already loaded for this job.'; end if;
  if si is null then raise exception 'Enter the SI number.'; end if;
  select upper(btrim(g.odoo_so)) into gso from public.adm_release_gates g where g.id = m.gate_id;
  if so is null then so := gso; end if;
  if so is null then raise exception 'The ticket has no SO number.'; end if;
  if gso is not null and gso <> so then raise exception 'This ticket is for SO %, but KEYSTONE recorded SO % for this job. Load the right ticket.', so, gso; end if;
  if jsonb_array_length(coalesce(p_lines,'[]'::jsonb)) = 0 then raise exception 'The ticket has no items.'; end if;
  delete from public.pmes_job_materials where mr_line_id in (select id from public.adm_mr_lines where mr_id = p_mr);
  delete from public.adm_mr_lines where mr_id = p_mr;
  for r in select * from jsonb_array_elements(p_lines) loop
    nm := nullif(btrim(coalesce(r->>'item','')),''); q := nullif(r->>'qty','')::numeric;
    if nm is null or q is null or q <= 0 then continue; end if;
    i := i + 1;
    insert into public.adm_mr_lines(mr_id, line_no, item_name, unit, qty, sourcing, notes)
    values (p_mr, i, nm, nullif(btrim(coalesce(r->>'unit','')),''), q, 'stock', 'From Odoo ticket') returning id into lid;
    if m.pmes_job_id is not null then
      insert into public.pmes_job_materials(job_id, material, unit, qty_required, sourcing, notes, mr_line_id)
      values (m.pmes_job_id, nm, public.pmes_norm_unit(r->>'unit'), q, 'buy_stock',
              nullif(concat_ws(' | ', 'Odoo ticket', case when public.pmes_norm_unit(r->>'unit') = 'other' and coalesce(btrim(r->>'unit'),'') <> '' then 'unit: ' || (r->>'unit') end), ''), lid);
    end if;
  end loop;
  if i = 0 then raise exception 'None of the ticket lines has an item and a quantity.'; end if;
  sts := 'STS-TMP-' || lpad(nextval('public.adm_sts_seq')::text, 4, '0');
  update public.adm_material_requests set so_number = so, si_number = si, ticket_ref = nullif(btrim(coalesce(p_ticket,'')),''),
         so_entered_by = p_actor, so_entered_at = now(), sts_no = sts, status = 'authorized' where id = p_mr;
  insert into public.adm_audit_log(actor, action, entity, entity_id, serial, detail)
  values (p_actor, 'mr.odoo_ticket', 'adm_material_requests', p_mr::text, m.quotation_serial,
          jsonb_build_object('so', so, 'si', si, 'ticket', p_ticket, 'lines', i, 'sts_no', sts));
  return jsonb_build_object('ok', true, 'lines', i, 'sts_no', sts);
end $$;
revoke all on function public.adm_xfer_load_ticket(uuid, text, text, text, jsonb, text, text[]) from public, anon, authenticated;
grant execute on function public.adm_xfer_load_ticket(uuid, text, text, text, jsonb, text, text[]) to service_role;
