-- HATID pick-up: "Already served" on a partial ticket keeps what the client did not take as a balance (S3778, 2026-12-23).
-- pk_served      = the client took what was planned; items left out (or the rest of a lower quantity) stay as a balance.
--                  Nothing left out, or a ticket that is already a balance: closes as before.
-- pk_served_all  = the client already has everything: closes the whole ticket.
create or replace function public.pk_served_all(p_order uuid, p_reason text) returns void
 language plpgsql security definer set search_path to 'public' as $f$
declare o pk_orders; r text := nullif(btrim(p_reason), '');
begin
  if not pk_can(array['sales_support', 'wh_manager']) then raise exception 'Only Sales Support or the Warehouse Manager can mark a ticket as already served.'; end if;
  if r is null then raise exception 'Say how it was served.'; end if;
  select * into o from pk_orders where id = p_order for update;
  if o.id is null or not pk_sees(o.company) then raise exception 'Ticket not found.'; end if;
  if o.status not in ('open', 'balance', 'no_show') then raise exception 'Only a ticket that isn''t in the queue can be marked as already served.'; end if;
  if pk_held_qty(o.lines) > 0 then raise exception 'SO % still has an item on hold. Logistics has to finish it first.', o.so_no; end if;
  if o.pickup_date > pk_today() then raise exception 'SO % is for a later date. Change the date first if it was already picked up.', o.so_no; end if;
  update pk_orders set status = 'done', served_note = left(r, 300), closed_at = now(), updated_at = now() where id = p_order;
  perform pk_log(p_order, null, 'already_served', left(r, 300));
end $f$;

-- Lines after an unrecorded pick-up of what was planned: planned quantity is taken, the rest waits (not prepared yet).
create or replace function public.pk_served_lines(p_lines jsonb) returns jsonb
 language sql immutable set search_path to 'public' as $f$
  select jsonb_agg((l - 'plan') || jsonb_build_object('taken', t.tk + x.q) || case when f.lf > x.q then jsonb_build_object('want', true, 'prep', false) else '{}'::jsonb end order by (l->>'i')::int)
    from jsonb_array_elements(coalesce(p_lines, '[]')) l
    cross join lateral (select coalesce((l->>'taken')::numeric, 0) tk) t
    cross join lateral (select greatest(0, (l->>'qty')::numeric - t.tk - coalesce((l->>'hold')::numeric, 0)) lf) f
    cross join lateral (select case when coalesce((l->>'want')::boolean, true) then least(f.lf, coalesce(nullif(l->>'plan', '')::numeric, f.lf)) else 0 end q) x $f$;

create or replace function public.pk_served(p_order uuid, p_reason text) returns void
 language plpgsql security definer set search_path to 'public' as $f$
declare o pk_orders; r text := nullif(btrim(p_reason), ''); nl jsonb; v_rest text; v_took boolean;
begin
  select * into o from pk_orders where id = p_order for update;
  if o.id is not null and pk_sees(o.company) and o.status in ('open', 'no_show') and pk_held_qty(o.lines) = 0 then
    nl := pk_served_lines(o.lines);
    select string_agg(trim(to_char((l->>'qty')::numeric - (l->>'taken')::numeric, 'FM999999990.##'), '.') || ' × ' || (l->>'desc'), '; ') filter (where (l->>'qty')::numeric > (l->>'taken')::numeric),
           bool_or((l->>'taken')::numeric > 0) into v_rest, v_took from jsonb_array_elements(coalesce(nl, '[]')) l;
  end if;
  if v_rest is null or not coalesce(v_took, false) then perform pk_served_all(p_order, p_reason); return; end if;
  if not pk_can(array['sales_support', 'wh_manager']) then raise exception 'Only Sales Support or the Warehouse Manager can mark a ticket as already served.'; end if;
  if r is null then raise exception 'Say how it was served.'; end if;
  if o.pickup_date > pk_today() then raise exception 'SO % is for a later date. Change the date first if it was already picked up.', o.so_no; end if;
  update pk_orders set lines = nl, status = 'balance', closed_at = null, prepared_at = null, prepared_name = null, updated_at = now() where id = p_order;
  perform pk_log(p_order, null, 'already_served', left(r, 300) || ' — balance left: ' || left(v_rest, 600));
end $f$;
revoke all on function public.pk_served_all(uuid, text), public.pk_served(uuid, text), public.pk_served_lines(jsonb) from public, anon;
grant execute on function public.pk_served_all(uuid, text), public.pk_served(uuid, text) to authenticated;
