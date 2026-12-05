-- Tool Room on purchase requests (Rommel, 2026-12-05). Modcraft/KEYSTONE project.
-- The PRF stays a general form (anyone with can_request; charged to a project, operations or capital).
-- The Tool Room uses the approved PRF as the reference to make the PO in Odoo, may record the Odoo PO
-- number (record only), receives the goods (partial allowed) and the PRF completes itself when every
-- line has fully arrived. Project PRFs (with a quotation number) are shown to PMES for reference.

alter table public.adm_user_caps add column if not exists can_tool_room boolean not null default false;
alter table public.adm_pr_lines
  add column if not exists qty_received numeric not null default 0,
  add column if not exists received_by text,
  add column if not exists received_at timestamptz;
alter table public.adm_purchase_requests
  add column if not exists completed_by text,
  add column if not exists completed_at timestamptz;

-- The Tool Room may also record the Odoo PO number (purchasing still can).
do $$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where proname = 'adm_pr_record_odoo_po';
  if position('can_tool_room' in d) = 0 then
    d := replace(d, $q$if not public.adm_has_cap('can_source') then raise exception 'Only purchasing can record the Odoo PO.'; end if;$q$,
                    $q$if not (public.adm_has_cap('can_source') or public.adm_has_cap('can_tool_room')) then raise exception 'Only purchasing or the Tool Room can record the Odoo PO.'; end if;$q$);
    if position('can_tool_room' in d) = 0 then raise exception 'adm_pr_record_odoo_po: pattern not found'; end if;
    execute d;
  end if;
end $$;

-- Goods received against an approved / ordered PRF. Quantities are the TOTAL received so far per line.
create or replace function public.adm_pr_receive(p_pr uuid, p_lines jsonb, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me text := public.app_current_email(); p public.adm_purchase_requests%rowtype; r jsonb; l public.adm_pr_lines%rowtype;
        v numeric; tot numeric; rec numeric; done boolean;
begin
  if me is null or me = '' then raise exception 'Not signed in.'; end if;
  if not (public.adm_has_cap('can_tool_room') or public.adm_has_cap('can_source')) then raise exception 'Only the Tool Room or purchasing records goods received.'; end if;
  select * into p from public.adm_purchase_requests where id = p_pr for update;
  if not found then raise exception 'Purchase request not found.'; end if;
  if not public.ks_company_visible(p.company) then raise exception 'That request belongs to another company.'; end if;
  if p.status not in ('approved','ordered') then raise exception 'Goods can only be received on an approved request (this one is "%").', p.status; end if;
  for r in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    select * into l from public.adm_pr_lines where id = (r->>'id')::uuid and pr_id = p_pr;
    if not found then raise exception 'A line does not belong to this request.'; end if;
    v := (r->>'qty')::numeric;
    if v is null or v < 0 then raise exception 'Received quantity must be 0 or more (line %).', l.line_no; end if;
    if v > l.qty then raise exception 'Line % (%): % received is more than the % requested.', l.line_no, l.item_name, v, l.qty; end if;
    if v <> l.qty_received then
      update public.adm_pr_lines set qty_received = v, received_by = me, received_at = now() where id = l.id;
    end if;
  end loop;
  select sum(qty), sum(qty_received) into tot, rec from public.adm_pr_lines where pr_id = p_pr;
  done := rec >= tot and tot > 0;
  if done then
    update public.adm_purchase_requests set status = 'closed', completed_by = me, completed_at = now() where id = p_pr;
  end if;
  insert into public.adm_audit_log(actor, action, entity, entity_id, serial, detail)
  values (me, case when done then 'pr.completed' else 'pr.receive' end, 'adm_purchase_requests', p_pr::text, p.quotation_serial,
          jsonb_build_object('pr_no', p.pr_no, 'received', rec, 'requested', tot, 'lines', p_lines, 'note', nullif(btrim(p_note), '')));
  return jsonb_build_object('ok', true, 'received', rec, 'requested', tot, 'completed', done);
end $$;
revoke all on function public.adm_pr_receive(uuid, jsonb, text) from public, anon;
grant execute on function public.adm_pr_receive(uuid, jsonb, text) to authenticated;

-- PMES: the purchase requests raised for a job's quotation, for reference (what to withdraw from the
-- Tool Room). No prices or suppliers.
create or replace function public.pmes_job_purchases(p_job uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.pmes_role() is null then null else coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'pr_no', p.pr_no, 'status', p.status, 'title', p.title,
        'needed_by', p.needed_by, 'approved_at', coalesce(p.approved_at, p.hpo_approved_at), 'completed_at', p.completed_at,
        'odoo_po', (select string_agg(distinct x.odoo_po_no, ', ') from public.adm_pr_odoo_pos x where x.pr_id = p.id),
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('item', l.item_name, 'unit', l.unit, 'qty', l.qty,
                   'received', l.qty_received) order by l.line_no), '[]'::jsonb) from public.adm_pr_lines l where l.pr_id = p.id))
      order by p.created_at)
    from public.adm_purchase_requests p, public.pmes_production_jobs j
    where j.id = p_job and (p.quotation_serial = j.quotation_serial or exists (select 1 from public.adm_pr_lines l2 where l2.pr_id = p.id
            and j.quotation_serial = any(coalesce(l2.src_refs, string_to_array(l2.src_ref, ','))))) and p.status not in ('draft','cancelled','rejected')), '[]'::jsonb) end;
$$;
revoke all on function public.pmes_job_purchases(uuid) from public, anon;
grant execute on function public.pmes_job_purchases(uuid) to authenticated;
