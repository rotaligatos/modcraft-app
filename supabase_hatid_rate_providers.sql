-- HATID: one rate card per trucker (Rommel 2026-12-01)
-- CWLI uses two outside truckers (Pinay Transport Services, FM Global Trucking), each with its own rates.
-- A truck belongs to a trucker; its trips are costed from THAT trucker's rates only. A pool can still keep one
-- shared rate card (provider_id null) — MSSI-WCLI does: its truckers all charge the same.
-- Drop / backload fees: the trucker's own when set, else the pool's.
-- SCM project nssviuuagtlvxjvvvagt.

create table if not exists public.rate_providers (
  id uuid primary key default gen_random_uuid(),
  pool_id uuid not null references public.logistics_pools(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  active boolean not null default true,
  notes text,
  second_drop_fee numeric check (second_drop_fee >= 0),
  third_drop_fee numeric check (third_drop_fee >= 0),
  succeeding_drop_fee numeric check (succeeding_drop_fee >= 0),
  backload_fee numeric check (backload_fee >= 0),
  created_at timestamptz not null default now()
);
create unique index if not exists rate_providers_pool_name on public.rate_providers (pool_id, lower(btrim(name)));
alter table public.rate_providers enable row level security;
drop policy if exists rate_providers_read on public.rate_providers;
create policy rate_providers_read on public.rate_providers for select to authenticated using (job_can_access_pool(pool_id, false));
drop policy if exists rate_providers_write on public.rate_providers;
create policy rate_providers_write on public.rate_providers for all to authenticated
  using (job_can_access_pool(pool_id, true)) with check (job_can_access_pool(pool_id, true));
grant select, insert, update, delete on public.rate_providers to authenticated;

alter table public.trucks add column if not exists provider_id uuid references public.rate_providers(id) on delete set null;
alter table public.trip_rates add column if not exists provider_id uuid references public.rate_providers(id) on delete cascade;
create index if not exists trip_rates_provider on public.trip_rates (provider_id);

alter table public.trip_rates drop constraint if exists trip_rates_destination_id_truck_class_effective_from_key;
alter table public.trip_rates drop constraint if exists trip_rates_card_key;
alter table public.trip_rates add constraint trip_rates_card_key
  unique nulls not distinct (destination_id, truck_class, effective_from, provider_id);

-- A trucker's rates and trucks must be in the trucker's own pool
create or replace function public.rate_provider_pool_guard() returns trigger language plpgsql set search_path = public as $$
declare v_pool uuid;
begin
  if new.provider_id is null then return new; end if;
  select pool_id into v_pool from rate_providers where id = new.provider_id;
  if tg_table_name = 'trip_rates' then
    if v_pool is distinct from job_dest_pool(new.destination_id) then raise exception 'This trucker serves another pool than the destination'; end if;
  elsif v_pool is distinct from new.pool_id then
    raise exception 'This trucker belongs to another pool than the truck';
  end if;
  return new;
end $$;
drop trigger if exists trip_rates_provider_guard on public.trip_rates;
create trigger trip_rates_provider_guard before insert or update of provider_id, destination_id on public.trip_rates
  for each row execute function public.rate_provider_pool_guard();
drop trigger if exists trucks_provider_guard on public.trucks;
create trigger trucks_provider_guard before insert or update of provider_id, pool_id on public.trucks
  for each row execute function public.rate_provider_pool_guard();

-- Trip base rate: the truck's own trucker's card (or the shared card when the truck has no trucker)
create or replace function public.job_set_derived()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare v_class text; v_uses boolean; v_pool uuid; v_prov uuid;
begin
  if new.destination_id is not null then
    select zone_id into new.zone_id from delivery_destinations where id = new.destination_id;
  end if;
  -- Special trip: weekend or holiday (regular deliveries are Mon–Fri)
  select z.pool_id into v_pool from delivery_zones z where z.id = new.zone_id;
  new.special_trip := new.scheduled_date is not null and (
      extract(isodow from new.scheduled_date) in (6, 7)
      or exists (select 1 from job_calendar c where c.kind = 'holiday' and c.day = new.scheduled_date and (c.pool_id is null or c.pool_id = v_pool)));
  if new.truck_id is null or new.destination_id is null or new.scheduled_date is null then
    new.trip_base_rate := null;
  else
    select truck_class, uses_trip_rates, provider_id into v_class, v_uses, v_prov from trucks where id = new.truck_id;
    if not coalesce(v_uses, false) then
      new.trip_base_rate := null;
    elsif tg_op = 'INSERT' or new.truck_id is distinct from old.truck_id or new.destination_id is distinct from old.destination_id
          or new.scheduled_date is distinct from old.scheduled_date or old.trip_base_rate is null then
      select rate into new.trip_base_rate from trip_rates
       where destination_id = new.destination_id and truck_class = v_class and provider_id is not distinct from v_prov
         and effective_from <= new.scheduled_date
       order by effective_from desc limit 1;
    end if;
  end if;
  return new;
end $function$;

-- Drop / backload fees: the trucker's own when set, else the pool's
create or replace function public.job_trip_costs()
 returns table(job_id uuid, drop_no integer, trip_drops integer, std_cost numeric, trip_total numeric)
 language sql stable security definer set search_path to 'public'
as $function$
  with base as (
    select j.id, j.company, j.truck_id, j.scheduled_date, j.trip_no, j.job_type, j.trip_base_rate, j.created_at, j.drop_seq, j.delivery_outcome,
           t.uses_trip_rates,
           coalesce(rp.second_drop_fee, p.second_drop_fee) as second_drop_fee, coalesce(rp.third_drop_fee, p.third_drop_fee) as third_drop_fee,
           coalesce(rp.succeeding_drop_fee, p.succeeding_drop_fee) as succeeding_drop_fee, coalesce(rp.backload_fee, p.backload_fee) as backload_fee,
           job_drop_key(j.id, j.client_name, j.address, j.drop_split) as skey
    from jobs j join trucks t on t.id = j.truck_id join logistics_pools p on p.id = t.pool_id
    left join rate_providers rp on rp.id = t.provider_id
    where j.trip_no is not null and j.scheduled_date is not null
      and j.status in ('scheduled','dispatched','in_progress','completed','issue')
  ), stops as (   -- one row per stop (drop) on each trip
    select b.truck_id, b.scheduled_date, b.trip_no, b.skey,
           max(b.trip_base_rate) as rate, min(b.created_at) as c0, min(b.id::text) as i0
    from base b where b.job_type is distinct from 'backload'
    group by b.truck_id, b.scheduled_date, b.trip_no, b.skey
  ), stop_rank as (
    select s.*, row_number() over (partition by s.truck_id, s.scheduled_date, s.trip_no order by s.rate desc nulls last, s.c0, s.i0)::int as drop_no
    from stops s
  ), trip_n as (
    select truck_id, scheduled_date, trip_no, count(*)::int as n from stops group by 1, 2, 3
  ), ranked as (
    select b.*,
      case when b.job_type = 'backload' then null else sr.drop_no end as drop_no,
      coalesce(tn.n, 0) as trip_drops,
      -- the job that carries the stop's charge: highest rate, then the earliest
      case when b.job_type = 'backload' then 1 else
        row_number() over (partition by b.truck_id, b.scheduled_date, b.trip_no, b.skey, (b.job_type = 'backload')
                           order by b.trip_base_rate desc nulls last, b.created_at, b.id) end as stop_pos,
      exists (select 1 from jobs x where x.truck_id = b.truck_id and x.scheduled_date = b.scheduled_date and x.trip_no = b.trip_no and x.job_type = 'backload'
                and x.status in ('scheduled','dispatched','in_progress','completed','issue')) as has_backload_job
    from base b
    left join stop_rank sr on sr.truck_id = b.truck_id and sr.scheduled_date = b.scheduled_date and sr.trip_no = b.trip_no and sr.skey = b.skey
    left join trip_n tn on tn.truck_id = b.truck_id and tn.scheduled_date = b.scheduled_date and tn.trip_no = b.trip_no
  ), costed as (
    select r.*,
      case when not r.uses_trip_rates then null
           when r.job_type = 'backload' then r.backload_fee
           when r.stop_pos > 1 then 0                       -- same stop as another job on this trip: no extra drop
           when r.drop_no = 1 then r.trip_base_rate
           when r.drop_no = 2 then r.second_drop_fee
           when r.drop_no = 3 then r.third_drop_fee
           else r.succeeding_drop_fee end as base_cost,
      (r.delivery_outcome in ('partial','returned') and r.job_type is distinct from 'backload' and not r.has_backload_job) as returned
    from ranked r
  ), bl as (   -- items came back from the client: the outside trucker bills ONE backload for the trip, carried by the first costed drop with returns
    select c.*, case when c.returned then row_number() over (partition by c.truck_id, c.scheduled_date, c.trip_no, c.returned
                                                            order by (c.base_cost is null), c.drop_seq nulls last, c.created_at, c.id) end as ret_rank
    from costed c
  ), final as (
    select b.*, b.base_cost + case when b.ret_rank = 1 and b.uses_trip_rates then coalesce(b.backload_fee, 0) else 0 end as std from bl b
  ), totalled as (
    select f.*, sum(f.std) over (partition by f.truck_id, f.scheduled_date, f.trip_no) as trip_total from final f
  )
  select x.id, x.drop_no, x.trip_drops, x.std, x.trip_total
  from totalled x
  where exists (select 1 from job_staff s where s.id = auth.uid() and s.active
                and (s.companies is null or x.company = any(s.companies)));
$function$;

-- Upload: which card the file is for (null = the pool's shared card)
drop function if exists public.job_import_rates(uuid, date, jsonb, jsonb, boolean, text);
create or replace function public.job_import_rates(p_pool uuid, p_effective date, p_rows jsonb, p_fees jsonb default null,
  p_deactivate_missing boolean default false, p_source text default 'Excel upload', p_provider uuid default null)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  r jsonb; k text; v text; g_id uuid; z_id uuid; d_id uuid; cur numeric; n int;
  touched uuid[] := '{}';
  out jsonb := jsonb_build_object('groups_created',0,'areas_created',0,'destinations_created',0,'destinations_updated',0,
                                  'rates_changed',0,'rates_unchanged',0,'brackets_saved',0,'deactivated',0,'fees_updated',false);
  bump text;
begin
  if not job_can_access_pool(p_pool, true) then raise exception 'You can''t change rates for this pool'; end if;
  if p_effective is null then raise exception 'Effective date is required'; end if;
  if p_provider is not null and not exists (select 1 from rate_providers where id = p_provider and pool_id = p_pool) then
    raise exception 'That trucker is not in this pool';
  end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    if job_norm(r->>'destination') is null then continue; end if;
    -- group
    select id into g_id from delivery_groups where pool_id = p_pool and job_norm(name) = job_norm(coalesce(r->>'group', 'Other'));
    if g_id is null then
      insert into delivery_groups (pool_id, name, sort_order) values (p_pool, btrim(coalesce(nullif(r->>'group',''), 'Other')), 90) returning id into g_id;
      out := jsonb_set(out, '{groups_created}', to_jsonb((out->>'groups_created')::int + 1));
    end if;
    -- area (names are unique within a pool)
    select id into z_id from delivery_zones where pool_id = p_pool and job_norm(name) = job_norm(coalesce(nullif(r->>'area',''), r->>'group', 'Other'));
    if z_id is null then
      insert into delivery_zones (pool_id, group_id, name, sort_order) values (p_pool, g_id, btrim(coalesce(nullif(r->>'area',''), nullif(r->>'group',''), 'Other')), 90) returning id into z_id;
      out := jsonb_set(out, '{areas_created}', to_jsonb((out->>'areas_created')::int + 1));
    end if;
    -- destination: name + province; if the sheet has no province, a unique name match
    select d.id into d_id from delivery_destinations d join delivery_zones z on z.id = d.zone_id
     where z.pool_id = p_pool and job_norm(d.name) = job_norm(r->>'destination')
       and coalesce(job_norm(d.province), '') = coalesce(job_norm(r->>'province'), '') limit 1;
    if d_id is null and job_norm(r->>'province') is null then
      select min(d.id::text)::uuid, count(*) into d_id, n from delivery_destinations d join delivery_zones z on z.id = d.zone_id
       where z.pool_id = p_pool and job_norm(d.name) = job_norm(r->>'destination');
      if n <> 1 then d_id := null; end if;
    end if;
    if d_id is null then
      insert into delivery_destinations (zone_id, name, province, km_from_plant, notes, active)
      values (z_id, btrim(r->>'destination'), nullif(btrim(r->>'province'), ''), nullif(r->>'km','')::numeric, nullif(btrim(r->>'note'), ''), true)
      returning id into d_id;
      out := jsonb_set(out, '{destinations_created}', to_jsonb((out->>'destinations_created')::int + 1));
    else
      update delivery_destinations set zone_id = z_id, active = true,
             km_from_plant = coalesce(nullif(r->>'km','')::numeric, km_from_plant),
             notes = case when nullif(btrim(r->>'note'), '') is null then notes when btrim(r->>'note') = '-' then null else btrim(r->>'note') end
       where id = d_id;
      out := jsonb_set(out, '{destinations_updated}', to_jsonb((out->>'destinations_updated')::int + 1));
    end if;
    touched := touched || d_id;
    -- rates (a new effective-dated row only when the amount changed) — on this card only
    for k, v in select * from jsonb_each_text(coalesce(r->'rates', '{}')) loop
      if nullif(v, '') is null then continue; end if;
      select rate into cur from trip_rates where destination_id = d_id and truck_class = k and provider_id is not distinct from p_provider
         and effective_from <= p_effective order by effective_from desc limit 1;
      if cur is not null and cur = v::numeric then bump := 'rates_unchanged';
      else
        insert into trip_rates (destination_id, truck_class, rate, effective_from, source, provider_id) values (d_id, k, v::numeric, p_effective, p_source, p_provider)
        on conflict on constraint trip_rates_card_key do update set rate = excluded.rate, source = excluded.source;
        bump := 'rates_changed';
      end if;
      out := jsonb_set(out, array[bump], to_jsonb((out->>bump)::int + 1));
      cur := null;
    end loop;
    -- customer delivery-charge brackets (reference)
    if r ? 'brackets' and exists (select 1 from jsonb_each_text(r->'brackets') e where nullif(e.value, '') is not null) then
      insert into delivery_charge_brackets (destination_id, full_truckload, from_50k, from_30k, below_30k, effective_from)
      values (d_id, nullif(r->'brackets'->>'full_truckload','')::numeric, nullif(r->'brackets'->>'from_50k','')::numeric,
              nullif(r->'brackets'->>'from_30k','')::numeric, nullif(r->'brackets'->>'below_30k','')::numeric, p_effective)
      on conflict (destination_id) do update set full_truckload = excluded.full_truckload, from_50k = excluded.from_50k,
              from_30k = excluded.from_30k, below_30k = excluded.below_30k, effective_from = excluded.effective_from;
      out := jsonb_set(out, '{brackets_saved}', to_jsonb((out->>'brackets_saved')::int + 1));
    end if;
    g_id := null; z_id := null; d_id := null;
  end loop;

  -- one trucker's file never switches off destinations another trucker still serves
  if p_deactivate_missing and p_provider is null then
    update delivery_destinations d set active = false from delivery_zones z
     where z.id = d.zone_id and z.pool_id = p_pool and d.active and not (d.id = any(touched));
    get diagnostics n = row_count;
    out := jsonb_set(out, '{deactivated}', to_jsonb(n));
  end if;

  if p_fees is not null and exists (select 1 from jsonb_each_text(p_fees) e where nullif(e.value,'') is not null) then
    if p_provider is null then
      update logistics_pools set
        second_drop_fee = coalesce(nullif(p_fees->>'second_drop_fee','')::numeric, second_drop_fee),
        third_drop_fee = coalesce(nullif(p_fees->>'third_drop_fee','')::numeric, third_drop_fee),
        succeeding_drop_fee = coalesce(nullif(p_fees->>'succeeding_drop_fee','')::numeric, succeeding_drop_fee),
        backload_fee = coalesce(nullif(p_fees->>'backload_fee','')::numeric, backload_fee)
      where id = p_pool;
    else
      update rate_providers set
        second_drop_fee = coalesce(nullif(p_fees->>'second_drop_fee','')::numeric, second_drop_fee),
        third_drop_fee = coalesce(nullif(p_fees->>'third_drop_fee','')::numeric, third_drop_fee),
        succeeding_drop_fee = coalesce(nullif(p_fees->>'succeeding_drop_fee','')::numeric, succeeding_drop_fee),
        backload_fee = coalesce(nullif(p_fees->>'backload_fee','')::numeric, backload_fee)
      where id = p_provider;
    end if;
    get diagnostics n = row_count;
    out := jsonb_set(out, '{fees_updated}', to_jsonb(n > 0));
  end if;
  return out;
end $function$;
revoke all on function public.job_import_rates(uuid, date, jsonb, jsonb, boolean, text, uuid) from public, anon;
grant execute on function public.job_import_rates(uuid, date, jsonb, jsonb, boolean, text, uuid) to authenticated, service_role;

-- CWLI: the rates already in HATID are Pinay Transport Services'; FM Global Trucking added (its rates are uploaded separately)
do $$
declare v_pool uuid; v_pinay uuid;
begin
  select id into v_pool from logistics_pools where name = 'CWLI';
  if v_pool is null then return; end if;
  insert into rate_providers (pool_id, name) values (v_pool, 'Pinay Transport Services') on conflict do nothing;
  insert into rate_providers (pool_id, name) values (v_pool, 'FM Global Trucking') on conflict do nothing;
  select id into v_pinay from rate_providers where pool_id = v_pool and name = 'Pinay Transport Services';
  update trip_rates r set provider_id = v_pinay from delivery_destinations d join delivery_zones z on z.id = d.zone_id
   where d.id = r.destination_id and z.pool_id = v_pool and r.provider_id is null;
  update trucks set provider_id = v_pinay where pool_id = v_pool and provider_id is null and operator_name ilike 'pinay%';
end $$;

-- FM Global Trucking's CWLI rates (CWLI_FM_Global_Trucking_Rates.xlsx). The file has no effectivity date; Rommel:
-- "used just this year" → 2026-01-01. Destinations HATID doesn't have yet go to Metro Cebu. Trucks: a Bongo and an
-- Elf like Pinay's (same class, same load) so the planner can compare the two truckers; add a Forward when one is used.
do $$
declare v_pool uuid; v_fm uuid; v_zone uuid; x record; d_id uuid;
begin
  select id into v_pool from logistics_pools where name = 'CWLI';
  select id into v_fm from rate_providers where pool_id = v_pool and name = 'FM Global Trucking';
  select z.id into v_zone from delivery_zones z where z.pool_id = v_pool and z.name = 'Metro Cebu';
  if v_fm is null or v_zone is null then raise exception 'CWLI / FM Global / Metro Cebu not found'; end if;
  for x in select * from (values
    ('Cebu City','bongo',3100),
    ('Lapu-lapu','bongo',2900),
    ('Moalboal','bongo',5000),
    ('Naga','bongo',3700),
    ('Minglanilla','bongo',3600),
    ('Pardo','bongo',3200),
    ('Danao','bongo',4500),
    ('Busay','bongo',2900),
    ('Cordova','bongo',3200),
    ('Guadalupe','bongo',3200),
    ('Banawa','bongo',3200),
    ('Labangon','bongo',3200),
    ('Talisay','bongo',2900),
    ('Lahug','bongo',3200),
    ('Compostela','bongo',2600),
    ('Talamban','bongo',3200),
    ('Mabolo','bongo',3200),
    ('Mandaue','bongo',3200),
    ('Liloan','bongo',2600),
    ('Consolacion','bongo',2600),
    ('Tayud - Consolacion','bongo',2600),
    ('Cebu City','elf',3600),
    ('Lapu-lapu','elf',3800),
    ('Moalboal','elf',5500),
    ('Naga','elf',4200),
    ('Minglanilla','elf',4000),
    ('Pardo','elf',3600),
    ('Danao','elf',5000),
    ('Busay','elf',3800),
    ('Cordova','elf',3600),
    ('Guadalupe','elf',3600),
    ('Banawa','elf',3600),
    ('Labangon','elf',3800),
    ('Talisay','elf',3600),
    ('Lahug','elf',3600),
    ('Compostela','elf',2900),
    ('Talamban','elf',3800),
    ('Mabolo','elf',3800),
    ('Mandaue','elf',3800),
    ('Liloan','elf',2900),
    ('Consolacion','elf',2900),
    ('Tayud - Consolacion','elf',2900),
    ('Cebu City','forward',4500),
    ('Lapu-lapu','forward',4600),
    ('Moalboal','forward',6000),
    ('Naga','forward',5000),
    ('Minglanilla','forward',4800),
    ('Pardo','forward',4500),
    ('Danao','forward',5500),
    ('Busay','forward',4700),
    ('Cordova','forward',4700),
    ('Guadalupe','forward',4500),
    ('Banawa','forward',4500),
    ('Labangon','forward',4600),
    ('Talisay','forward',4500),
    ('Lahug','forward',4500),
    ('Compostela','forward',3700),
    ('Talamban','forward',4500),
    ('Mabolo','forward',4500),
    ('Mandaue','forward',4500),
    ('Liloan','forward',3900),
    ('Consolacion','forward',3800),
    ('Tayud - Consolacion','forward',3800)
  ) v(dest, cls, rate) loop
    select d.id into d_id from delivery_destinations d join delivery_zones z on z.id = d.zone_id
     where z.pool_id = v_pool and job_norm(d.name) = job_norm(x.dest) limit 1;
    if d_id is null then
      insert into delivery_destinations (zone_id, name, province, active) values (v_zone, x.dest, 'Cebu', true) returning id into d_id;
    end if;
    insert into trip_rates (destination_id, truck_class, rate, effective_from, source, provider_id)
    values (d_id, x.cls, x.rate, date '2026-01-01', 'CWLI_FM_Global_Trucking_Rates.xlsx — loaded 2026-12-01', v_fm)
    on conflict on constraint trip_rates_card_key do update set rate = excluded.rate, source = excluded.source;
    d_id := null;
  end loop;
  insert into trucks (pool_id, label, model, status, fleet_type, truck_class, max_weight_kg, max_pieces, trips_per_day, powertrain, operator_name, uses_trip_rates, provider_id)
  select v_pool, replace(label, 'Pinay Transport', 'FM Global'), model, status, fleet_type, truck_class, max_weight_kg, max_pieces, trips_per_day, powertrain,
         'FM Global Trucking', true, v_fm
    from trucks t where t.pool_id = v_pool and t.operator_name ilike 'pinay%' and t.removed_at is null
     and not exists (select 1 from trucks y where y.provider_id = v_fm and y.truck_class = t.truck_class);
end $$;
