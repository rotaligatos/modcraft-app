-- An item renamed in the price list keeps its links (Rommel, 2026-12-17). Called by Modcraft on Save settings
-- or from Cabinet Templates. Moves what the database remembers by name: PMES capacity, learned names, company
-- prices and the client-list mappings. Documents already made (requests, orders) keep the name they were made with.
create or replace function public.item_renamed(p_kind text, p_old text, p_new text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_old text := lower(btrim(p_old)); v_new text := btrim(p_new); n_cap int := 0; n_learn int := 0; n_cp int := 0; n_map int := 0; v jsonb; w jsonb;
begin
  if not public.app_is_internal() or coalesce(public.app_current_role(),'') not in ('Admin','Director','Manager') then
    raise exception 'Only an Admin, Director or Manager can rename price list items';
  end if;
  if p_kind not in ('services','materials','hardware') or coalesce(v_old,'') = '' or coalesce(v_new,'') = '' then
    raise exception 'Nothing to rename';
  end if;
  if p_kind = 'services' then
    update pmes_service_capacity c set service_name = v_new, updated_at = now()
     where lower(btrim(c.service_name)) = v_old and c.service_name <> v_new
       and not exists (select 1 from pmes_service_capacity x where x.company = c.company and x.service_name = v_new);
    get diagnostics n_cap = row_count;
  end if;
  update mapping_audit set db_item = v_new where lower(btrim(db_item)) = v_old and db_item <> v_new;
  get diagnostics n_learn = row_count;
  update company_prices c set name = v_new, updated_at = now()
   where c.kind = case p_kind when 'services' then 'service' when 'materials' then 'material' else 'hardware' end
     and lower(btrim(c.name)) = v_old and c.name <> v_new
     and not exists (select 1 from company_prices x where x.company_key = c.company_key and x.kind = c.kind and lower(btrim(x.name)) = lower(v_new));
  get diagnostics n_cp = row_count;
  if p_kind <> 'services' then
    select value into v from settings where key = 'CLIENT_TEMPLATES' for update;
    if jsonb_typeof(v) = 'object' then
      w := v;
      if jsonb_typeof(v->'mats') = 'object' then
        select count(*) into n_map from jsonb_each_text(v->'mats') e where lower(btrim(e.value)) = v_old;
        w := jsonb_set(w, '{mats}', coalesce((select jsonb_object_agg(k, case when lower(btrim(x)) = v_old then v_new else x end) from jsonb_each_text(v->'mats') e(k,x)), '{}'::jsonb));
      end if;
      if jsonb_typeof(v->'clientMats') = 'object' then
        n_map := n_map + (select count(*) from jsonb_each(v->'clientMats') c, jsonb_each_text(c.value) e where lower(btrim(e.value)) = v_old);
        w := jsonb_set(w, '{clientMats}', coalesce((select jsonb_object_agg(c.key, (select coalesce(jsonb_object_agg(k, case when lower(btrim(x)) = v_old then v_new else x end),'{}'::jsonb) from jsonb_each_text(c.value) e(k,x))) from jsonb_each(v->'clientMats') c), '{}'::jsonb));
      end if;
      if n_map > 0 then update settings set value = w where key = 'CLIENT_TEMPLATES'; end if;
    end if;
  end if;
  return jsonb_build_object('capacity', n_cap, 'learned', n_learn, 'company_prices', n_cp, 'client_lists', n_map);
end $$;
revoke all on function public.item_renamed(text,text,text) from public, anon;
grant execute on function public.item_renamed(text,text,text) to authenticated;
