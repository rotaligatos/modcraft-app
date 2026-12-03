-- Hardware supplier costs (2026-12-03, Rommel). Private: Admin / Director / Manager only.
-- One row per (item, supplier). The item list itself stays the Price DB hardware list; this only
-- attaches what each item costs us. source = 'modcraft' now, 'keystone' once KEYSTONE writes here.
-- cost = supplier price less discount, spread over free goods when buy/free are set:
--   supplier_price x (1 - discount%) x buy / (buy + free)   (Rommel's sheet formula)
-- cost_override, when set, wins (a discounted cost typed directly).

create or replace function public.app_can_view_costs() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(app_current_role() in ('Admin','Director','Manager'), false)
$$;
grant execute on function public.app_can_view_costs() to authenticated;

create table if not exists public.hardware_costs (
  id bigint generated always as identity primary key,
  name text not null,
  unit text,
  supplier text not null default '',
  supplier_price numeric,
  discount_pct numeric not null default 0 check (discount_pct >= 0 and discount_pct < 100),
  promo_buy numeric check (promo_buy is null or promo_buy > 0),
  promo_free numeric check (promo_free is null or promo_free >= 0),
  cost_override numeric check (cost_override is null or cost_override >= 0),
  cost numeric generated always as (
    case
      when cost_override is not null then cost_override
      when supplier_price is null then null
      when coalesce(promo_buy,0) > 0 and coalesce(promo_free,0) > 0
        then supplier_price * (1 - discount_pct/100) * promo_buy / (promo_buy + promo_free)
      else supplier_price * (1 - discount_pct/100)
    end) stored,
  is_current boolean not null default true,
  source text not null default 'modcraft',
  notes text,
  updated_by text,
  updated_at timestamptz not null default now()
);
create unique index if not exists hardware_costs_item_supplier
  on public.hardware_costs (lower(btrim(name)), lower(btrim(supplier)));

alter table public.hardware_costs enable row level security;
revoke all on public.hardware_costs from anon;
grant select, insert, update, delete on public.hardware_costs to authenticated;
create policy "hardware costs: cost viewers" on public.hardware_costs
  for all to authenticated using (public.app_can_view_costs()) with check (public.app_can_view_costs());

-- Company split settings (WCLI -> MSSI discounts per item class). Same visibility.
create table if not exists public.cost_settings (
  key text primary key,
  value jsonb not null,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table public.cost_settings enable row level security;
revoke all on public.cost_settings from anon;
grant select, insert, update, delete on public.cost_settings to authenticated;
create policy "cost settings: cost viewers" on public.cost_settings
  for all to authenticated using (public.app_can_view_costs()) with check (public.app_can_view_costs());

insert into public.cost_settings(key, value, updated_by) values ('WCLI_MSSI_DISCOUNTS',
  '{"woodgrain_plywood":45,"white_plywood":40,"mdf_pb":37,"raw_board":30,"hardware":30,"hardware_confirmed":false,
    "edgeband":null,"hpl":null,"compact_laminate":null,"colour_plywood":null}'::jsonb, 'setup')
on conflict (key) do nothing;
