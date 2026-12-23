-- Price agreed, cutting list to follow (2026-12-23). An option on a client-approved quotation priced By BOM or
-- By furniture type: the price stays, the cutting list is linked later. state.priceAgreed =
--   {on, status waiting|pending|ok, linkedAt, list:{areas:[...], ...}, ...}
-- Nothing here changes a quotation that does not have it switched on.

create or replace function public.app_is_plant_head() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists(select 1 from public.adm_user_caps c join public.users u on lower(btrim(u.email))=lower(btrim(c.email))
    where c.is_plant_head and u.active and lower(btrim(c.email))=public.app_current_email() and public.app_current_email()<>'') $$;
-- Who is Head of Plant Operations (for Approval Routing). Staff only; emails of active Modcraft users.
create or replace function public.mc_plant_heads() returns text[]
language sql stable security definer set search_path to 'public' as $$
  select case when public.app_is_internal() then coalesce((select array_agg(lower(btrim(c.email))) from public.adm_user_caps c
    join public.users u on lower(btrim(u.email))=lower(btrim(c.email)) where c.is_plant_head and u.active),'{}') else '{}'::text[] end $$;
revoke all on function public.app_is_plant_head() from public, anon;
revoke all on function public.mc_plant_heads() from public, anon;
grant execute on function public.app_is_plant_head() to authenticated;
grant execute on function public.mc_plant_heads() to authenticated;

-- Stops KEYSTONE preparing materials or releasing before the cutting list is linked.
create or replace function public.adm_price_agreed_check(p_serial text) returns void
language plpgsql stable security definer set search_path to 'public' as $$
declare p jsonb;
begin
  select s.state->'priceAgreed' into p from public.quotation_states s where s.serial=p_serial;
  if coalesce(p->>'on','')='true' and coalesce(p->>'status','')<>'ok' then
    raise exception '% is marked "Price agreed, cutting list to follow". %', p_serial,
      case when p->>'status'='pending' then 'Its cutting list is waiting for approval in Modcraft.'
           else 'Link the cutting list in Modcraft first (Job Order window), so the materials come from it.' end;
  end if;
end $$;
revoke all on function public.adm_price_agreed_check(text) from public, anon, authenticated;

create or replace function pg_temp.patch(p_fn regprocedure, p_old text, p_new text) returns void language plpgsql as $$
declare d text; n int;
begin
  d := pg_get_functiondef(p_fn);
  n := (length(d)-length(replace(d,p_old,'')))/length(p_old);
  if n<>1 then raise exception 'patch %: pattern found % times: %', p_fn, n, left(p_old,60); end if;
  execute replace(d,p_old,p_new);
end $$;

select pg_temp.patch('public.approval_requests_guard()'::regprocedure,
  'or (coalesce(old.req_type,'''') <> ''signature'' and public.app_is_delegate_of(old.to_email));',
  'or (coalesce(old.req_type,'''') <> ''signature'' and public.app_is_delegate_of(old.to_email))
               or (old.req_type = ''pricelink'' and public.app_is_plant_head());');
alter policy "approval read" on public.approval_requests using (
  (select app_sees_all_companies()) or lower(btrim(from_email))=(select app_current_email()) or lower(btrim(to_email))=(select app_current_email())
  or app_is_delegate_of(to_email)
  or ((select app_current_role())='Manager' and (app_normalize_company(company) is null or (select app_sees_all_companies())
      or app_normalize_company(company)=any((select app_visible_companies())::text[])))
  or (req_type='pricelink' and (select app_is_plant_head())));
alter policy "approval update" on public.approval_requests using (
  (select app_sees_all_companies()) or lower(btrim(from_email))=(select app_current_email()) or lower(btrim(to_email))=(select app_current_email())
  or app_is_delegate_of(to_email)
  or ((select app_current_role())='Manager' and (app_normalize_company(company) is null
      or app_normalize_company(company)=any((select app_visible_companies())::text[])))
  or (req_type='pricelink' and (select app_is_plant_head())));

-- Materials come from the linked cutting list, not the BOM the price was made from.
select pg_temp.patch('public.adm_extract_materials(text)'::regprocedure,
  'if st is null then return; end if;',
  'if st is null then return; end if;
  if coalesce(st#>>''{priceAgreed,on}'','''')=''true'' and st#>>''{priceAgreed,status}''=''ok'' and jsonb_typeof(st#>''{priceAgreed,list,areas}'')=''array'' then
    st := st || jsonb_build_object(''fqScopeForked'',false,''fqLocked'',false,''fqClientApproved'',false,
                                   ''fabMode'',''services'',''areas'',st#>''{priceAgreed,list,areas}'');
  end if;');

select pg_temp.patch('public.adm_build_material_requests(uuid,boolean)'::regprocedure,
  'select count(*) filter (where kind not like ''outsource%'' and not mto),',
  'perform public.adm_price_agreed_check(g.quotation_serial);
  select count(*) filter (where kind not like ''outsource%'' and not mto),');
select pg_temp.patch('public.adm_release_gate(uuid,boolean,text)'::regprocedure,
  'if not p_confirm then
    return jsonb_build_object(''preview'',true,''action'',''release'',',
  'perform public.adm_price_agreed_check(g.quotation_serial);
  if exists(select 1 from public.quotation_states s where s.serial=g.quotation_serial and s.state#>>''{priceAgreed,on}''=''true'') then
    if v_jo.id is null then raise exception ''The cutting list of % is linked but its Job Order is not ready. Open Job Order on the quotation in Modcraft.'', g.quotation_serial; end if;
    if exists(select 1 from public.adm_material_requests m join public.quotation_states s on s.serial=g.quotation_serial
               where m.gate_id=p_gate_id and m.status=''draft'' and m.created_at < nullif(s.state#>>''{priceAgreed,linkedAt}'','''')::timestamptz) then
      raise exception ''The material request was prepared before the cutting list was linked. Prepare it again so the quantities follow the cutting list.''; end if;
  end if;

  if not p_confirm then
    return jsonb_build_object(''preview'',true,''action'',''release'',');
select pg_temp.patch('public.adm_generate_pr_from_quotation(text,boolean)'::regprocedure,
  'v_stage := ''FQ'';',
  'perform public.adm_price_agreed_check(p_serial);
  v_stage := ''FQ'';');
select pg_temp.patch('public.adm_pr_add_from_quotation(uuid,text,boolean)'::regprocedure,
  'select count(*), coalesce(round(sum(est_amount),2),0) into n, tot',
  'perform public.adm_price_agreed_check(p_serial);
  select count(*), coalesce(round(sum(est_amount),2),0) into n, tot');

-- KEYSTONE's queue shows the tag: '' (option not used) | waiting | pending | ok
do $$
declare d text := pg_get_viewdef('public.adm_v_release_queue'::regclass);
begin
  if d not like '%price_agreed%' then
    if position(E'g.odoo_so\n   FROM' in d)=0 then raise exception 'view text changed'; end if;
    execute 'create or replace view public.adm_v_release_queue as ' || replace(d, E'g.odoo_so\n   FROM',
      E'g.odoo_so,\n    CASE WHEN (s.state #>> ''{priceAgreed,on}'') = ''true'' THEN COALESCE(s.state #>> ''{priceAgreed,status}'', ''waiting'') ELSE '''' END AS price_agreed\n   FROM');
  end if;
end $$;
