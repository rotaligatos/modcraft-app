-- HATID: Sales Support could not lower a quantity on a delivery ticket (2026-12-04, S3617).
-- A lower quantity splits one line into two rows (on this delivery + balance), so the old
-- row-count check ("The item list changed") always refused it. The check now compares the
-- total quantity of each item (description + unit) before and after: still catches a list
-- someone else changed, but lets a line be split.
create or replace function public.job_ss_line_totals(p jsonb)
returns table(k text, q numeric)
language sql immutable
set search_path to 'public'
as $$
  select lower(regexp_replace(btrim(coalesce(x->>'desc','')), '\s+', ' ', 'g')) || '|' || lower(btrim(coalesce(x->>'unit',''))),
         sum(coalesce(nullif(x->>'qty','')::numeric, 0))
  from jsonb_array_elements(coalesce(p, '[]'::jsonb)) x
  group by 1
$$;

create or replace function public.job_ss_lines(p_job uuid, p_items jsonb, p_balance jsonb, p_boards jsonb, p_weight numeric)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare j jobs; me job_staff; n_diff int;
begin
  if not job_ss_can() then raise exception 'Only Sales Support or dispatch can change delivery tickets.' using errcode = 'P0001'; end if;
  select * into me from job_staff where id = auth.uid();
  select * into j from jobs where id = p_job for update;
  if j.id is null or not (me.companies is null or j.company = any(me.companies)) then raise exception 'Ticket not found.' using errcode = 'P0001'; end if;
  if j.status <> 'proposed' then raise exception 'Dispatch has already scheduled this delivery — ask dispatch to change it.' using errcode = 'P0001'; end if;
  if jsonb_array_length(coalesce(p_items, '[]')) = 0 then raise exception 'Keep at least one item on this delivery (or cancel the ticket).' using errcode = 'P0001'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_items,'[]') || coalesce(p_balance,'[]')) x
             where coalesce(nullif(x->>'qty','')::numeric, 0) < 0) then
    raise exception 'A quantity cannot be below zero.' using errcode = 'P0001'; end if;
  -- same items, same total quantity per item (a line may be split between this delivery and the balance)
  select count(*) into n_diff
  from job_ss_line_totals(coalesce(j.items,'[]') || coalesce(j.balance_items,'[]')) a
  full join job_ss_line_totals(coalesce(p_items,'[]') || coalesce(p_balance,'[]')) b on a.k = b.k
  where a.k is null or b.k is null or abs(a.q - b.q) > 0.0001;
  if n_diff > 0 then
    raise exception 'The item list changed — reload and try again.' using errcode = 'P0001'; end if;
  update jobs set items = p_items, balance_items = coalesce(p_balance, '[]'), board_pcs = coalesce(p_boards, '{}'), estimated_weight_kg = p_weight, prep = '{}'::jsonb where id = p_job;
  insert into job_events (job_id, event_type, notes) values (p_job, 'note', 'Items on this delivery changed by ' || coalesce(nullif(btrim(me.name), ''), me.email) || ': '
    || jsonb_array_length(p_items) || ' on this delivery' || case when jsonb_array_length(coalesce(p_balance, '[]')) > 0 then ', ' || jsonb_array_length(p_balance) || ' left for a later delivery' else '' end);
end $function$;

revoke all on function public.job_ss_line_totals(jsonb) from public, anon;
