-- HATID pick-up: a slab or component can be partly loaded, damaged or not available (Rommel, 2026-12-10).
-- What can't be loaded becomes an ordinary balance with the reason on the line (l.why); the rest is loaded or keeps waiting.
-- Project: HATID (nssviuuagtlvxjvvvagt). Run after supabase_hatid_pk_holds.sql.

-- p_w = {"<line i>": "reason"}; only lines that still have something left keep a reason
create or replace function pk_why_apply(p_visit pk_visits, p_order pk_orders, p_lines jsonb, p_w jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare l jsonb; w text; q numeric; out_l jsonb := '[]'; t text := '';
begin
  if p_lines is null then return p_lines; end if;
  for l in select z from jsonb_array_elements(p_lines) z order by (z->>'i')::int loop
    q := (l->>'qty')::numeric - (l->>'taken')::numeric - coalesce((l->>'hold')::numeric, 0);
    w := left(nullif(btrim(coalesce(p_w ->> (l->>'i'), '')), ''), 300);
    if q <= 0 then l := l - 'why';
    elsif w is not null then
      l := jsonb_set(l, '{why}', to_jsonb(w));
      t := t || case when t = '' then '' else '; ' end || trim(to_char(q, 'FM999999990.##')) || ' × ' || (l->>'desc') || ' — ' || w;
    end if;
    out_l := out_l || jsonb_build_array(l);
  end loop;
  if t <> '' then
    perform pk_log(p_order.id, p_visit.id, 'not_available', t || '. Stays on the SO as a balance');
    perform pk_notify(p_order.site, p_order.company, array['sales_support'], 'pickup_hold', p_order.so_no || ' — not everything could be loaded', coalesce(p_order.client_name || ' · ', '') || t, p_visit.id);
  end if;
  return out_l;
end $$;

-- no photos needed when nothing was loaded because it is on hold or not available
create or replace function pk_only_held(p_visit uuid, p_taken jsonb) returns boolean language sql stable set search_path to 'public' as $$
  select (exists (select 1 from jsonb_each(coalesce(p_taken->'_hold', '{}')) h, jsonb_each(h.value) z where (z.value->>'q')::numeric > 0)
       or exists (select 1 from jsonb_each(coalesce(p_taken->'_why', '{}')) h, jsonb_each_text(h.value) z where btrim(z.value) <> ''))
     and not exists (select 1 from pk_visit_orders vo where vo.visit_id = p_visit and not (p_taken ? vo.order_id::text))
     and not exists (select 1 from jsonb_each(p_taken) o, jsonb_each_text(o.value) z where left(o.key, 1) <> '_' and z.value::numeric > 0) $$;

create or replace function pk_hold_return(p_hold uuid, p_reason text) returns pk_holds
language plpgsql security definer set search_path to 'public' as $$
declare me job_staff := pk_me(); h pk_holds; o pk_orders; r text := left(nullif(btrim(coalesce(p_reason, '')), ''), 300); t text;
begin
  if not pk_can(array['logistics','sales_support']) then raise exception 'Only Logistics or Sales Support can do this.'; end if;
  select * into h from pk_holds where id = p_hold for update;
  if h.id is null or not pk_sees(h.company) then raise exception 'Not found.'; end if;
  if h.status <> 'waiting' then raise exception 'This is no longer waiting.'; end if;
  if r is null then raise exception 'Say why it was not loaded.'; end if;
  perform 1 from pk_orders where id = h.order_id for update;
  perform pk_hold_unline(h);
  -- the reason stays on the balance line
  update pk_orders q set lines = (select jsonb_agg(case when exists (select 1 from jsonb_array_elements(h.lines) z where (z->>'i')::int = (l->>'i')::int and (z->>'qty')::numeric > (z->>'loaded')::numeric)
      then jsonb_set(l, '{why}', to_jsonb(r)) else l end order by (l->>'i')::int) from jsonb_array_elements(q.lines) l)
   where q.id = h.order_id returning * into o;
  select string_agg(trim(to_char((z->>'qty')::numeric - (z->>'loaded')::numeric, 'FM999999990.##')) || ' × ' || (z->>'desc'), '; ') into t
    from jsonb_array_elements(h.lines) z where (z->>'qty')::numeric > (z->>'loaded')::numeric;
  update pk_holds set status = 'returned', note = r, closed_at = now(), closed_by = auth.uid(), closed_name = coalesce(me.name, me.email) where id = h.id returning * into h;
  perform pk_log(h.order_id, h.visit_id, 'hold_returned', 'Not loaded, back to an ordinary balance: ' || t || '. Reason: ' || r);
  perform pk_notify(h.site, h.company, array['sales_support'], 'pickup_hold', o.so_no || ' — not loaded, now a balance', coalesce(o.client_name || ' · ', '') || t || ' — ' || r, h.visit_id);
  return h;
end $$;

do $do$
declare d text; a text[]; r text[];
begin
  d := pg_get_functiondef('public.pk_step(uuid,text,text[],jsonb)'::regprocedure);
  a := array[['p_taken -> ''_hold'' -> o.id::text);', 'p_taken -> ''_hold'' -> o.id::text);' || chr(10) || '      v_lines := pk_why_apply(v, o, v_lines, p_taken -> ''_why'' -> o.id::text);']];
  foreach r slice 1 in array a loop
    if (length(d) - length(replace(d, r[1], ''))) / length(r[1]) <> 1 then raise exception 'pk_step changed, cannot patch: %', r[1]; end if;
    d := replace(d, r[1], r[2]);
  end loop;
  execute d;

  -- part loaded: _rest = reason the rest goes back to a balance, _note = why it keeps waiting
  d := pg_get_functiondef('public.pk_hold_close(uuid,jsonb,text[])'::regprocedure);
  a := array[
    ['i int; v_folder text;', 'i int; v_folder text; v_rest text := nullif(btrim(coalesce(p_qty->>''_rest'', '''')), ''''); v_note text := left(nullif(btrim(coalesce(p_qty->>''_note'', '''')), ''''), 300);'],
    ['else ''. The rest is still waiting'' end);', 'when v_rest is not null then ''. The rest could not be loaded'' else ''. The rest is still waiting'' || coalesce('': '' || v_note, '''') end);' || chr(10)
      || '  if not v_all and v_rest is null and v_note is not null then update pk_holds set note = v_note where id = h.id returning * into h; end if;'],
    ['perform job_outbox_kick(); end if;' || chr(10) || '  return h;', 'perform job_outbox_kick(); end if;' || chr(10) || '  if not v_all and v_rest is not null then h := pk_hold_return(h.id, v_rest); end if;' || chr(10) || '  return h;']];
  foreach r slice 1 in array a loop
    if (length(d) - length(replace(d, r[1], ''))) / length(r[1]) <> 1 then raise exception 'pk_hold_close changed, cannot patch: %', r[1]; end if;
    d := replace(d, r[1], r[2]);
  end loop;
  execute d;

  -- the sales agent sees the reason; the client's own message is unchanged
  d := pg_get_functiondef('public.pk_msg_done(uuid,uuid)'::regprocedure);
  a := array[
    ['h_s text; h_n text;', 'h_s text; h_n text; why_t text;'],
    ['and h.status = ''waiting'';', 'and h.status = ''waiting'';' || chr(10) || '  select string_agg(''• '' || (l->>''desc'') || '': '' || (l->>''why''), E''\n'' order by (l->>''i'')::int) into why_t from jsonb_array_elements(o.lines) l' || chr(10)
      || '   where l ? ''why'' and (l->>''qty'')::numeric > (l->>''taken'')::numeric + coalesce((l->>''hold'')::numeric, 0);'],
    ['|| coalesce(E''\nBalance left:\n'' || left_t, '''')', '|| coalesce(E''\nBalance left:\n'' || left_t, '''') || coalesce(E''\nWhy not loaded:\n'' || why_t, '''')']];
  foreach r slice 1 in array a loop
    if (length(d) - length(replace(d, r[1], ''))) / length(r[1]) <> 1 then raise exception 'pk_msg_done changed, cannot patch: %', r[1]; end if;
    d := replace(d, r[1], r[2]);
  end loop;
  execute d;
end $do$;

revoke all on function pk_why_apply(pk_visits, pk_orders, jsonb, jsonb), pk_only_held(uuid, jsonb), pk_hold_return(uuid, text) from public, anon, authenticated;
grant execute on function pk_hold_return(uuid, text) to authenticated;
