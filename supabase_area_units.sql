-- Applied 2026-12-15 as migration adm_extract_materials_identical_units (Modcraft project).
-- KEYSTONE's material list multiplies an area's quantities by area.units when area.unitsOn is true and the
-- quotation is BOM or Furniture type (same rule as _areaUnits in index.html). It also reads the Final
-- Quotation's own fabrication mode (fqFabMode). The migration patches the live function in place:
--   eff := the stage's fabrication mode
--   u   := units for the area (1 unless ticked)
--   the 4 "qty:=nullif(r->>'qty','')::numeric" lines and the 2 cabinet multipliers "m := ..." take * u
-- Tested rolled back on 68 existing quotations: 0 changed; units 30 gave exactly x30 (BOM, carcass, both stages).
select pg_get_functiondef('public.adm_extract_materials(text)'::regprocedure);
