-- CWLI Wufoo form ("CWLI FULL PACKAGE RFQ") on the same link as the WCLI form.
-- 1. insert_pending_order takes the extra answers the CWLI form has columns for.
-- 2. The "other answers" list is per form: Field4 / Field6 mean different things on each.
create or replace function public.insert_pending_order(payload jsonb)
returns void language plpgsql security definer set search_path to 'public' as $function$
begin
  insert into pending_orders (
    id, received_at, client_name, company_name, contact_number,
    customer_email, salesman_email, request_type, type_of_service, floor,
    board_substrate, haspe_flow, edging, boring, cutting, lipping,
    hg_included, hg_groove, hg_installation, hg_by, agent_name,
    attachment_1, attachment_2, attachments, status, quotation_serial, sent_at,
    source_company, raw, project_name, address, target_date, notes, wufoo_extra
  )
  values (
    payload->>'id', (payload->>'received_at')::timestamptz, payload->>'client_name', payload->>'company_name', payload->>'contact_number',
    payload->>'customer_email', payload->>'salesman_email', payload->>'request_type', payload->>'type_of_service', payload->>'floor',
    payload->>'board_substrate', payload->>'haspe_flow', payload->>'edging', payload->>'boring', payload->>'cutting', payload->>'lipping',
    payload->>'hg_included', payload->>'hg_groove', payload->>'hg_installation', payload->>'hg_by', payload->>'agent_name',
    payload->>'attachment_1', payload->>'attachment_2',
    coalesce(payload->'attachments', '[]'::jsonb),
    coalesce(payload->>'status','Pending'), payload->>'quotation_serial', (payload->>'sent_at')::timestamptz,
    payload->>'source_company', payload->'raw',
    nullif(payload->>'project_name',''), nullif(payload->>'address',''),
    nullif(payload->>'target_date',''), nullif(payload->>'notes',''), payload->'wufoo_extra'
  )
  on conflict (id) do update set
    received_at = excluded.received_at,
    client_name = excluded.client_name,
    -- A repeat from Wufoo carries no files: keep the list already there. Tested on the payload,
    -- because the insert trigger has already put the Wufoo links into excluded.attachments.
    attachments = case when jsonb_array_length(coalesce(payload->'attachments','[]'::jsonb)) > 0
                       then excluded.attachments else pending_orders.attachments end,
    updated_at = now();
end;
$function$;

do $do$
declare d text; n text;
begin
  select pg_get_functiondef('public.wufoo_extra_from_raw(jsonb)'::regprocedure) into d;
  n := replace(d, 'if r is null then return null; end if;',
$x$if r is null then return null; end if;
  -- CWLI form: its own columns. Project Scope stays listed, so what was ticked is visible.
  begin
    if (case jsonb_typeof(r->'FormStructure') when 'string' then (r->>'FormStructure')::jsonb
          else r->'FormStructure' end)->>'Url' = 'cwli-full-package-rfq' then
      mapped := array['Field4','Field1','Field3','Field6','Field111','Field520','Field110','Field10','Field522'];
    end if;
  exception when others then null; end;$x$);
  if n = d then raise exception 'wufoo_extra_from_raw: anchor not found'; end if;
  execute n;
  select pg_get_functiondef('public.pending_orders_wufoo_extra()'::regprocedure) into d;
  n := replace(d, 'new.wufoo_extra := wufoo_extra_from_raw(new.raw);',
                  'new.wufoo_extra := coalesce(wufoo_extra_from_raw(new.raw), new.wufoo_extra);');
  if n = d then raise exception 'pending_orders_wufoo_extra: anchor not found'; end if;
  execute n;
end $do$;

-- 3. The mapping also lives here, so a CWLI order is right even if the Apps Script link still runs the
-- old script (it was, on the day the form was connected). Same rules as _mapOrder in the script: change both.
create or replace function public.pending_orders_cwli_form() returns trigger
language plpgsql set search_path to 'public' as $function$
declare r jsonb := new.raw; url text; scope text;
begin
  if r is null or coalesce(new.id,'') = '' or new.id like 'C-%' then return new; end if;
  begin
    url := (case jsonb_typeof(r->'FormStructure') when 'string' then (r->>'FormStructure')::jsonb
              else r->'FormStructure' end)->>'Url';
  exception when others then url := null; end;
  if coalesce(url, case when r ? 'Field520' and r ? 'Field523' then 'cwli-full-package-rfq' end, '') <> 'cwli-full-package-rfq'
    then return new; end if;
  scope := concat_ws(', ', nullif(r->>'Field220',''), nullif(r->>'Field221',''), nullif(r->>'Field222',''));
  new.id := 'C-' || new.id;
  new.client_name := r->>'Field3';
  new.company_name := '';
  new.contact_number := r->>'Field6';
  new.customer_email := r->>'Field111';
  new.salesman_email := r->>'Field4';
  new.request_type := 'New';
  new.type_of_service := case when scope ~* 'install|both' then 'Fabrication with Installation'
                              when scope ~* 'fabricat' then 'Fabrication only' else '' end;
  new.board_substrate := concat_ws(', ', nullif(r->>'Field10',''), nullif(r->>'Field11',''), nullif(r->>'Field12',''), nullif(r->>'Field13',''));
  new.project_name := nullif(r->>'Field1','');
  new.address := nullif(r->>'Field520','');
  new.target_date := nullif(r->>'Field110','');
  new.notes := nullif(r->>'Field522','');
  new.source_company := 'Cebu World Laminate, Inc.';
  return new;
end $function$;
create trigger pending_orders_a_cwli_form before insert on public.pending_orders
  for each row execute function public.pending_orders_cwli_form();
