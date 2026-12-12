-- 2026-12-12: each quotation option has its own service requirement; the Project List's option
-- lines show it. Only the function changes: rows pick up 'svc' the next time a quotation is saved.
-- The active option's service is the quotation's own field; the others carry it in their snapshot.

create or replace function public.qs_option_lines(p jsonb) returns jsonb language plpgsql immutable parallel safe
set search_path to 'pg_catalog' as $$
declare ol jsonb; pc jsonb; o jsonb; act integer;
begin
  ol := p->'optionsList';
  if jsonb_typeof(ol) is distinct from 'array' or jsonb_array_length(ol) < 2 then return '[]'::jsonb; end if;
  act := coalesce((p->>'activeOptionId')::integer,0);
  select jsonb_agg(jsonb_build_object('id',e->'id','label',e->>'label','grand',e->'grand',
      'locked',coalesce((e->>'locked')::boolean,false),'status',coalesce(e->>'status','active'),
      'svc',case when (e->>'id')::integer = act then p->'client'->>'service'
                 else coalesce(e->'snapshot'->>'service', p->'client'->>'service') end)
      order by (e->>'id')::integer)
    into o from jsonb_array_elements(ol) e;
  pc := p->'pCalc';
  return jsonb_build_object('a',act,'g',pc->'grand','o',o);
exception when others then return null;
end $$;
