-- HATID Pick-up — slab / solid surface only: Logistics prepares the pick-up documents (Rommel 2026-12-22)
-- The warehouse has nothing to bring out for these SOs, so the "prepared" tick (and the client's "ready" message it sends) moves to
-- Logistics, worded as documents. Everything else keeps the warehouse tick. Same rule as pkDocs / pkDirect in hatid.html.

create or replace function public.pk_order_docs(p_order uuid) returns boolean
 language sql stable security definer set search_path to 'public' as $$
  select coalesce(not o.mssi_qt, true) and coalesce((
    select bool_and(pk_st_line(l->>'desc') or pk_charge_line(l->>'desc')) and bool_or(pk_st_line(l->>'desc') or l->>'desc' ~* '\m(solid\s+surface|quartz)\M')
      from jsonb_array_elements(o.lines) l
     where coalesce((l->>'want')::boolean, false)
       and (l->>'qty')::numeric - coalesce((l->>'taken')::numeric, 0) - coalesce((l->>'hold')::numeric, 0) > 0), false)
    from pk_orders o where o.id = p_order $$;
revoke all on function public.pk_order_docs(uuid) from public, anon, authenticated;

create or replace function pg_temp.patch(p_fn regprocedure, p_from text, p_to text, p_times int default 1) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn); n int;
begin
  n := (length(d) - length(replace(d, p_from, ''))) / length(p_from);
  if n <> p_times then raise exception 'patch %: found % times: %', p_fn, n, left(p_from, 80); end if;
  execute replace(d, p_from, p_to);
end $$;

select pg_temp.patch('pk_set_lines(uuid,text,jsonb)', $a$else array['warehouse'] end) then$a$,
  $b$when pk_order_docs(p_order) then array['logistics'] else array['warehouse'] end) then$b$);
select pg_temp.patch('pk_set_lines(uuid,text,jsonb)', $a$else 'Only the warehouse can tick lines as prepared.' end;$a$,
  $b$when pk_order_docs(p_order) then 'Slab / solid surface only — Logistics prepares the documents for this SO.' else 'Only the warehouse can tick lines as prepared.' end;$b$);
-- a delivery changed to pick-up: tell whoever prepares it
select pg_temp.patch('pk_from_delivery(uuid,text,text,date,boolean)', $a$perform pk_notify(p_site, j.company, array['sales_support','warehouse'], 'pickup_site',$a$,
  $b$perform pk_notify(p_site, j.company, array['sales_support', case when pk_order_docs(v_id) then 'logistics' else 'warehouse' end], 'pickup_site',$b$);
select pg_temp.patch('pk_from_delivery(uuid,text,text,date,boolean)', $a$|| '. Warehouse: prepare it. Reason: '$a$,
  $b$|| case when pk_order_docs(v_id) then '. Logistics: prepare the documents (slab / solid surface only). Reason: ' else '. Warehouse: prepare it. Reason: ' end$b$);
