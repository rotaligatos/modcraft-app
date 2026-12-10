-- HATID (Rommel 2026-12-10): close a pick-up that was really served but never went through the HATID queue.
-- Applied to nssviuuagtlvxjvvvagt as hatid_pk_already_served. No queue number, so nothing is added to promptness; no messages are sent.
alter table public.pk_orders add column if not exists served_note text;
comment on column public.pk_orders.served_note is 'Set when the SO was served outside HATID and closed with Already served: the reason. Null = released normally.';

create or replace function public.pk_served(p_order uuid, p_reason text) returns void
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
revoke all on function public.pk_served(uuid, text) from public, anon;
grant execute on function public.pk_served(uuid, text) to authenticated;
