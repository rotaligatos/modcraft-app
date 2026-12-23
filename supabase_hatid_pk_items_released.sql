-- HATID project (nssviuuagtlvxjvvvagt). Items released: this week (from Monday), this month, this year, by the day the order was released
-- (same rule as pk_sales_daily). Quantities only, no amounts, so any active HATID user may read their own companies. Grouping by kind is in hatid.html (pkItemKind).
create or replace function public.pk_items_released(p_day date, p_site text default null, p_company text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare me job_staff := pk_me(); v_cos text[]; r jsonb; w0 date := date_trunc('week', p_day)::date; m0 date := date_trunc('month', p_day)::date; y0 date := date_trunc('year', p_day)::date;
begin
  if me.id is null then raise exception 'Sign in to HATID first.'; end if;
  if p_company is not null and me.companies is not null and not (p_company = any(me.companies)) then return '[]'::jsonb; end if;
  v_cos := case when p_company is not null then array[p_company] else me.companies end;
  select coalesce(jsonb_agg(jsonb_build_object('desc', dsc, 'unit', unit, 'w', w, 'm', m, 'y', y)), '[]'::jsonb) into r from (
    select trim(ln.x->>'desc') dsc, coalesce(ln.x->>'unit', '') unit,
           coalesce(sum(t.q) filter (where v.d >= w0), 0) w, coalesce(sum(t.q) filter (where v.d >= m0), 0) m, coalesce(sum(t.q) filter (where v.d >= y0), 0) y
      from (select v.*, (v.loaded_at at time zone 'Asia/Manila')::date d from pk_visits v) v
      join pk_visit_orders vo on vo.visit_id = v.id
      join pk_orders o on o.id = vo.order_id
      cross join lateral (select (e->>'i')::int i, (e->>'qty')::numeric q from jsonb_array_elements(coalesce(vo.taken, '[]'::jsonb)) e) t
      join lateral (select a.x from jsonb_array_elements(o.lines) with ordinality a(x, n) where coalesce((a.x->>'i')::int, a.n::int - 1) = t.i order by a.n limit 1) ln on true
     where not v.is_test and v.status = 'done' and t.q > 0 and v.d between least(w0, y0) and p_day
       and (p_site is null or v.site = p_site) and (v_cos is null or v.company = any(v_cos))
     group by 1, 2) g;
  return r;
end $function$;
revoke all on function public.pk_items_released(date, text, text) from public, anon;
grant execute on function public.pk_items_released(date, text, text) to authenticated, service_role;
