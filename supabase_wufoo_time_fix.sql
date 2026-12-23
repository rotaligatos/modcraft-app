-- Wufoo stamps DateCreated in US Pacific time. The link script always read it as UTC-7 (summer time), so from
-- 1 Nov 2026 every Wufoo order was recorded one hour early. The time is now worked out here, from the raw entry,
-- with the real time zone (summer and winter), whatever the script sends. A bad date keeps the script's own time.
create or replace function public.pending_orders_wufoo_time() returns trigger
language plpgsql set search_path to 'public' as $f$
begin
  if coalesce(new.order_kind,'Wufoo')='Wufoo' and coalesce(new.raw->>'DateCreated','')<>'' then
    begin
      new.received_at := (new.raw->>'DateCreated')::timestamp at time zone 'America/Los_Angeles';
    exception when others then null;
    end;
  end if;
  return new;
end $f$;
create or replace trigger pending_orders_wufoo_time before insert on public.pending_orders
  for each row execute function public.pending_orders_wufoo_time();

-- the 90 orders recorded one hour early (#9055 to #9150)
update public.pending_orders
   set received_at = (raw->>'DateCreated')::timestamp at time zone 'America/Los_Angeles'
 where order_kind='Wufoo' and received_at >= '2026-11-01'
   and coalesce(raw->>'DateCreated','')<>''
   and (raw->>'DateCreated')::timestamp at time zone 'America/Los_Angeles' - received_at = interval '1 hour';
