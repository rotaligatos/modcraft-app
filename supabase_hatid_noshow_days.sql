-- HATID (Rommel 2026-12-10) — applied to nssviuuagtlvxjvvvagt as hatid_noshow_only_on_scheduled_days.
-- The 6:30 PM pick-up no-show report goes out only for a company that had scheduled / same-day pick-ups that day.
-- Weekends, holidays and other empty days send nothing. Missed pick-ups stay open and are listed in the next report.
do $mig$
declare src text;
 a1 text := $a$(o.pickup_date = d and o.kind in ('scheduled','same_day') and o.status <> 'cancelled')
               or (o.status in ('no_show','open') and o.missed_last is not null) loop$a$;
 a2 text := $a$and ag.active and ag.chat_webhook is not null
            group by$a$;
begin
  src := pg_get_functiondef('public.pk_noshow_tick()'::regprocedure);
  if position(a1 in src) = 0 or position(a2 in src) = 0 then raise exception 'pk_noshow_tick is not the expected version'; end if;
  src := replace(src, a1, $a$o.pickup_date = d and o.kind in ('scheduled','same_day') and o.status <> 'cancelled' loop$a$);
  src := replace(src, a2, $a$and ag.active and ag.chat_webhook is not null
              and exists (select 1 from pk_orders t where t.company = o.company and t.pickup_date = d and t.kind in ('scheduled','same_day') and t.status <> 'cancelled')
            group by$a$);
  execute src;
end $mig$;
