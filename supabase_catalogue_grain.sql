-- Applied 2026-12-15 as migration catalogue_grain_for_website. Lets the MSSI order form skip colours staff already answered
-- in ModCraft (settings GRAIN_COLOURS). Returns only key -> {g}; never who or when.
create or replace function public.catalogue_grain() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(e.key, jsonb_build_object('g', e.value->>'g')), '{}'::jsonb)
  from settings s, jsonb_each(case when jsonb_typeof(s.value)='object' then s.value else '{}'::jsonb end) e
  where s.key = 'GRAIN_COLOURS' and e.value->>'g' in ('plain','grain');
$$;
revoke all on function public.catalogue_grain() from public;
grant execute on function public.catalogue_grain() to anon, authenticated;
