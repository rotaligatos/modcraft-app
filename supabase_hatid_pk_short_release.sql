-- HATID Pick-up — short releases, reasons and fixing a release (Rommel 2026-12-12)
-- Why: S81116 / P1-014 (11 Dec 2026). The client's vehicle couldn't carry everything; Logistics released with the
-- pre-filled full quantities, so 29 boards were recorded as released that never left. Spec: project doc
-- claude/hatid-pickup-short-release.md.
--
-- 1. pk_orders.fulfillment  — Odoo "Fulfillment Status" (Full Released / Partial Released), kept from upload.
-- 2. pk_visits.short_note   — what was planned but not loaded, with the reason → "Released — partial".
-- 3. Every line left out needs a reason (line.why): at upload (pk_upload), on the ticket (new pk_set_take — replaces
--    pk_set_lines 'want' / 'plan'), and at loading (pk_step 'loaded': every planned line answered; short = reason).
-- 4. pk_concern_short — "Can't all go out this time": before release lowers This time; after release files the
--    partial undo (ticket_undo_request_part). Sales Support may report concerns too.
-- 5. Quality reasons (Damaged… / Wrong item…) also go to QA (pk_qa_send, shared with pk_concern).
-- Existing functions are patched in place (each replacement must match exactly once, or the migration stops).

alter table pk_orders add column if not exists fulfillment text;
alter table pk_visits add column if not exists short_note text;

create or replace function pg_temp.patch(p_fn regprocedure, p_pairs text[]) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn); i int; n int;
begin
  for i in 1 .. array_length(p_pairs, 1) / 2 loop
    n := (length(d) - length(replace(d, p_pairs[2*i-1], ''))) / greatest(length(p_pairs[2*i-1]), 1);
    if n <> 1 then raise exception 'patch % #%: found % times: %', p_fn, i, n, left(p_pairs[2*i-1], 80); end if;
    d := replace(d, p_pairs[2*i-1], p_pairs[2*i]);
  end loop;
  execute d;
end $$;

-- the reason list's quality reasons (also go to QA)
create or replace function public.pk_why_is_qa(w text) returns boolean language sql immutable as
$$ select coalesce(w, '') ~* '^\s*(damaged|wrong item)' $$;

-- QA chat + emails (was inside pk_concern)
create or replace function public.pk_qa_send(p_company text, p_subject text, p_txt text)
 returns void language plpgsql security definer set search_path to 'public' as $$
declare qa record; ns record;
begin
  select * into ns from job_notify_settings where id;
  select * into qa from job_notify_channel where channel = 'qa';
  if qa.chat_webhook is not null then
    insert into job_outbox (company, ref_date, kind, channel, recipient, recipient_label, subject, body)
    values (p_company, pk_today(), 'pickup_concern', 'chat', qa.chat_webhook, qa.label, p_subject, p_txt);
  end if;
  insert into job_outbox (company, ref_date, kind, channel, recipient, recipient_label, subject, body, status, last_error)
  select p_company, pk_today(), 'pickup_concern', 'email', lower(e), lower(e), p_subject, p_txt,
         case when ns.email_enabled then 'pending' else 'skipped' end, case when ns.email_enabled then null else 'Email sending is not set up yet' end
    from unnest(coalesce(qa.emails, '{}')) e;
  perform job_outbox_kick();
end $$;

-- pk_concern: Sales Support too
select pg_temp.patch('public.pk_concern(uuid,uuid,text,text)', array[
  $a$pk_can(array['warehouse','logistics'])$a$, $b$pk_can(array['warehouse','logistics','sales_support'])$b$,
  $a$'Only the warehouse or logistics can report a concern.'$a$, $b$'Only the pick-up team can report a concern.'$b$]);

-- pk_upload: keep Fulfillment Status; a line left out needs a reason
select pg_temp.patch('public.pk_upload(jsonb)', array[
  $a$v_co text := upper(p->>'company');$a$,
  $b$v_co text := upper(p->>'company'); v_miss text; v_ful text := left(nullif(btrim(p->>'fulfillment'), ''), 60);$b$,
  $a$'prep', false, 'taken'$a$,
  $b$'prep', false, 'why', left(nullif(btrim(coalesce(x->>'why', '')), ''), 300), 'taken'$b$,
  $a$  if v_old.id is not null then
    if v_old.status = 'in_queue'$a$,
  $b$  select string_agg(l->>'desc', ', ') into v_miss from jsonb_array_elements(v_lines) l
   where (l->>'qty')::numeric > (l->>'taken')::numeric and (not (l->>'want')::boolean or nullif(l->>'plan', '') is not null)
     and nullif(l->>'why', '') is null;
  if v_miss is not null then raise exception 'Say why the client isn''t taking all of: %', v_miss; end if;
  if v_old.id is not null then
    if v_old.status = 'in_queue'$b$,
  $a$instructions = p->>'instructions', lines = v_lines,$a$, $b$instructions = p->>'instructions', lines = v_lines, fulfillment = v_ful,$b$,
  $a$mssi_qt, instructions, lines, uploaded_by, uploaded_name)$a$, $b$mssi_qt, instructions, lines, uploaded_by, uploaded_name, fulfillment)$b$,
  $a$v_lines, auth.uid(), coalesce(me.name, me.email))$a$, $b$v_lines, auth.uid(), coalesce(me.name, me.email), v_ful)$b$]);

-- pk_set_lines: 'want' / 'plan' now go through pk_set_take (reasons); prepared ticks stay here
select pg_temp.patch('public.pk_set_lines(uuid,text,jsonb)', array[
  $a$raise exception 'bad field'; end if;$a$,
  $b$raise exception 'bad field'; end if;
  if p_field in ('want','plan') then raise exception 'HATID was updated — reload the page (F5) and save again.'; end if;$b$]);

-- Client takes / This time + the reason for anything left out, in one save
create or replace function public.pk_set_take(p_order uuid, p_want jsonb, p_plan jsonb, p_why jsonb)
 returns pk_orders language plpgsql security definer set search_path to 'public' as $$
declare o pk_orders; me job_staff := pk_me(); l jsonb; out_l jsonb := '[]'; lf numeric; k text; v text; miss text; t text;
  was_out boolean; is_out boolean; newly boolean := false; v_all boolean; v_was timestamptz;
begin
  if not pk_can(array['sales_support']) then raise exception 'Only Sales Support can change what the client will pick up.'; end if;
  select * into o from pk_orders where id = p_order for update;
  if o.id is null or not pk_sees(o.company) then raise exception 'Ticket not found.'; end if;
  if o.status in ('done','no_show','cancelled') then raise exception 'This ticket is closed.'; end if;
  for l in select z from jsonb_array_elements(o.lines) z order by (z->>'i')::int loop
    k := l->>'i'; lf := (l->>'qty')::numeric - (l->>'taken')::numeric - coalesce((l->>'hold')::numeric, 0);
    if lf > 0 then
      was_out := not coalesce((l->>'want')::boolean, false) or (nullif(l->>'plan', '') is not null and (l->>'plan')::numeric < lf);
      if coalesce(p_want, '{}') ? k then l := jsonb_set(l, '{want}', to_jsonb(coalesce((p_want->>k)::boolean, false))); end if;
      if coalesce(p_plan, '{}') ? k and (l->>'want')::boolean then
        v := nullif(p_plan->>k, '');
        if v is null or v::numeric >= lf then l := l - 'plan';
        elsif v::numeric <= 0 then l := jsonb_set(l - 'plan', '{want}', 'false');
        else l := jsonb_set(l, '{plan}', to_jsonb(v::numeric)); end if;
      end if;
      if not (l->>'want')::boolean then l := l - 'plan' - 'prep_qty'; end if;
      is_out := not (l->>'want')::boolean or nullif(l->>'plan', '') is not null;
      if not is_out then
        if was_out then l := l - 'why'; end if;   -- taken in full again: the old reason no longer applies
      else
        v := left(nullif(btrim(coalesce(p_why->>k, '')), ''), 300);
        if v is not null and v is distinct from l->>'why' then l := jsonb_set(l, '{why}', to_jsonb(v)); newly := true; end if;
        if nullif(l->>'why', '') is null then miss := concat_ws(', ', miss, l->>'desc');
        else t := concat_ws('; ', t, case when (l->>'want')::boolean then trim(to_char((l->>'plan')::numeric, 'FM999999990.##')) || ' of ' else 'none of ' end
                  || trim(to_char(lf, 'FM999999990.##')) || ' × ' || (l->>'desc') || ' — ' || (l->>'why')); end if;
      end if;
    end if;
    out_l := out_l || jsonb_build_array(l);
  end loop;
  if miss is not null then raise exception 'Say why the client isn''t taking all of: %', miss; end if;
  update pk_orders set lines = out_l, updated_at = now() where id = o.id returning * into o;
  select coalesce(bool_and((l2->>'prep')::boolean), false) into v_all from jsonb_array_elements(o.lines) l2
   where (l2->>'want')::boolean and (l2->>'qty')::numeric > (l2->>'taken')::numeric;
  v_was := o.prepared_at;
  update pk_orders set prepared_at = case when v_all then coalesce(prepared_at, now()) end,
                       prepared_name = case when v_all then coalesce(prepared_name, coalesce(me.name, me.email)) end
   where id = o.id returning * into o;
  if newly then perform pk_log(o.id, null, 'left_out', t || '. Stays on the SO as a balance'); end if;
  if v_all and v_was is null and not exists (select 1 from jsonb_array_elements(o.lines) l3
       where (l3->>'want')::boolean and (l3->>'qty')::numeric > (l3->>'taken')::numeric and nullif(l3->>'prep_qty', '') is not null)
  then perform pk_msg_ready(o.id); end if;
  return o;
end $$;

-- Loading: every planned line answered; a short line needs a reason; short = "Released — partial"; quality → QA
select pg_temp.patch('public.pk_step(uuid,text,text[],jsonb)', array[
  $a$v_folder text; i int;$a$,
  $b$v_folder text; i int; v_l jsonb; v_lf numeric; v_pl numeric; v_q numeric; v_w text; v_short text; v_qa text;$b$,
  $a$      v_in := p_taken -> o.id::text;
$a$,
  $b$      v_in := p_taken -> o.id::text;
      if v_in is null or jsonb_typeof(v_in) <> 'object' then raise exception 'Enter what was loaded for each item on %.', o.so_no; end if;
      for v_l in select z from jsonb_array_elements(o.lines) z order by (z->>'i')::int loop
        v_lf := (v_l->>'qty')::numeric - (v_l->>'taken')::numeric - coalesce((v_l->>'hold')::numeric, 0);
        continue when v_lf <= 0;
        v_pl := case when (v_l->>'want')::boolean then least(v_lf, coalesce(nullif(v_l->>'plan', '')::numeric, v_lf)) else 0 end;
        if v_pl > 0 and not (v_in ? (v_l->>'i')) then raise exception 'Tick or type what was loaded for “%” (%).', v_l->>'desc', o.so_no; end if;
        v_q := greatest(0, coalesce(nullif(v_in->>(v_l->>'i'), '')::numeric, 0))
             + coalesce(nullif(p_taken #>> array['_hold', o.id::text, v_l->>'i', 'q'], '')::numeric, 0);
        if v_q < v_pl then
          v_w := nullif(btrim(coalesce(p_taken #>> array['_why', o.id::text, v_l->>'i'], '')), '');
          if v_w is null then raise exception 'Say why “%” was not all loaded (% of %).', v_l->>'desc',
            trim(to_char(v_q, 'FM999999990.##')), trim(to_char(v_pl, 'FM999999990.##')); end if;
          v_short := concat_ws('; ', v_short, case when v.so_count > 1 then o.so_no || ': ' else '' end
            || trim(to_char(v_pl - v_q, 'FM999999990.##')) || ' × ' || (v_l->>'desc') || ' — ' || v_w);
          if pk_why_is_qa(v_w) then v_qa := concat_ws(E'\n', v_qa, o.so_no || ': ' || trim(to_char(v_pl - v_q, 'FM999999990.##')) || ' × ' || (v_l->>'desc') || ' — ' || v_w); end if;
        end if;
      end loop;
$b$,
  $a$update pk_visits set status = 'done', loaded_at = now(),$a$,
  $b$update pk_visits set status = 'done', short_note = left(v_short, 1000), loaded_at = now(),$b$,
  $a$    perform pk_regroup(v.id); select * into v from pk_visits where id = v.id;
$a$,
  $b$    perform pk_regroup(v.id); select * into v from pk_visits where id = v.id;
    if v_short is not null then perform pk_log(null, v.id, 'partial_release', v_short); end if;
    if v_qa is not null then
      perform pk_log(null, v.id, 'concern_quality', v_qa);
      perform pk_qa_send(v.company, 'Pick-up quality concern ' || v.label, '⚠️ Quality concern at loading — ' || v.label || coalesce(' · ' || v.client_name, '')
        || E'\n' || v_qa || E'\nReported by ' || coalesce(me.name, me.email) || ' (Logistics)');
    end if;
$b$]);

-- Messages: a short release says "partly released"
select pg_temp.patch('public.pk_msg_done(uuid,uuid)', array[
  $a$'Released — ' || o.so_no || coalesce(' · ' || o.client_name, ''),$a$,
  $b$case when v.short_note is not null then 'Partly released — ' else 'Released — ' end || o.so_no || coalesce(' · ' || o.client_name, ''),$b$,
  E'    ''Released — '' || o.so_no,\n',
  E'    case when v.short_note is not null then ''Partly released — '' else ''Released — '' end || o.so_no,\n',
  $a$' were RELEASED today at '$a$, $b$' were ' || case when v.short_note is not null then 'PARTLY RELEASED' else 'RELEASED' end || ' today at '$b$,
  $a$'✅ Released — SO '$a$, $b$case when v.short_note is not null then '🟠 Partly released — SO ' else '✅ Released — SO ' end$b$]);

-- Undo: put-back items keep the reason; the release becomes partial. A full undo clears it.
select pg_temp.patch('public.ticket_undo_apply(ticket_undo_requests)', array[
  $a$case when c.q > 0 then jsonb_set(l, '{taken}', to_jsonb(greatest(0, (l->>'taken')::numeric - c.q))) else l end$a$,
  $b$case when c.q > 0 then jsonb_set(jsonb_set(l, '{taken}', to_jsonb(greatest(0, (l->>'taken')::numeric - c.q))), '{why}', to_jsonb(left(r.reason, 300))) else l end$b$,
  E'  elsif r.from_status = ''done'' and r.lines is not null then\n',
  E'  elsif r.from_status = ''done'' and r.lines is not null then\n    update pk_visits set short_note = left(concat_ws(''; '', short_note, ''Put back: '' || coalesce(r.lines_text, ''—'') || '' — '' || r.reason), 1000) where id = v.id;\n',
  $a$photo_urls = '{}', minutes = null,$a$, $b$photo_urls = '{}', short_note = null, minutes = null,$b$]);

-- "Can't all go out this time": before release → lower This time (balance, with the reason);
-- after release → ask for a partial undo (the warehouse manager or an admin approves)
create or replace function public.pk_concern_short(p_order uuid, p_visit uuid, p_lines jsonb, p_reason text)
 returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare me job_staff := pk_me(); o pk_orders; v pk_visits; w text := left(nullif(btrim(coalesce(p_reason, '')), ''), 300);
  t text; mode text; arr jsonb; l jsonb; q numeric; cur numeric; lf numeric; out_l jsonb := '[]'; r ticket_undo_requests; v_all boolean;
begin
  if not pk_can(array['sales_support','warehouse','logistics']) then raise exception 'Only the pick-up team can report a concern.'; end if;
  if w is null then raise exception 'Pick the reason.'; end if;
  select * into o from pk_orders where id = p_order for update;
  if o.id is null or not pk_sees(o.company) then raise exception 'Ticket not found.'; end if;
  if p_visit is not null then select * into v from pk_visits where id = p_visit; end if;
  if not exists (select 1 from jsonb_each_text(coalesce(p_lines, '{}')) e where nullif(e.value, '')::numeric > 0) then
    raise exception 'Enter how many of which item can''t go out.'; end if;
  if v.id is not null and v.status = 'done' then
    if not exists (select 1 from pk_visit_orders where visit_id = v.id and order_id = o.id) then raise exception 'SO % is not on %.', o.so_no, v.label; end if;
    select jsonb_agg(jsonb_build_object('o', o.id, 'i', e.key::int, 'q', e.value::numeric)) into arr
      from jsonb_each_text(p_lines) e where nullif(e.value, '')::numeric > 0;
    r := ticket_undo_request_part(v.id, w, arr);
    perform pk_log(o.id, v.id, 'concern_short', 'After release: ' || coalesce(r.lines_text, '—') || ' — ' || w || '. Undo asked; the warehouse manager or an admin approves');
    mode := 'undo';
  else
    if o.status not in ('open','balance','in_queue') then raise exception 'SO % is already %.', o.so_no, replace(o.status, '_', ' '); end if;
    for l in select z from jsonb_array_elements(o.lines) z order by (z->>'i')::int loop
      q := coalesce(nullif(p_lines->>(l->>'i'), '')::numeric, 0);
      if q > 0 then
        lf := (l->>'qty')::numeric - (l->>'taken')::numeric - coalesce((l->>'hold')::numeric, 0);
        cur := case when (l->>'want')::boolean then least(lf, coalesce(nullif(l->>'plan', '')::numeric, lf)) else 0 end;
        if q > cur then raise exception '“%”: only % is going this time.', l->>'desc', trim(to_char(cur, 'FM999999990.##')); end if;
        t := concat_ws('; ', t, trim(to_char(q, 'FM999999990.##')) || ' × ' || (l->>'desc'));
        l := jsonb_set(l, '{why}', to_jsonb(w));
        if cur - q <= 0 then l := jsonb_set(l - 'plan' - 'prep_qty', '{want}', 'false');
        else
          l := jsonb_set(jsonb_set(l, '{plan}', to_jsonb(cur - q)), '{want}', 'true');
          if nullif(l->>'prep_qty', '') is not null and (l->>'prep_qty')::numeric >= cur - q then l := l - 'prep_qty'; end if;
        end if;
      end if;
      out_l := out_l || jsonb_build_array(l);
    end loop;
    update pk_orders set lines = out_l, updated_at = now() where id = o.id returning * into o;
    select coalesce(bool_and((l2->>'prep')::boolean), false) into v_all from jsonb_array_elements(o.lines) l2
     where (l2->>'want')::boolean and (l2->>'qty')::numeric > (l2->>'taken')::numeric;
    update pk_orders set prepared_at = case when v_all then coalesce(prepared_at, now()) end,
                         prepared_name = case when v_all then coalesce(prepared_name, coalesce(me.name, me.email)) end
     where id = o.id returning * into o;
    perform pk_log(o.id, v.id, 'concern_short', t || ' — ' || w || '. Stays on the SO as a balance');
    perform pk_notify(o.site, o.company, array['sales_support','warehouse','logistics'], 'pickup_concern', o.so_no || ' — can''t all go out this time',
      coalesce(o.client_name || ' · ', '') || t || ' — ' || w, coalesce(v.id, o.id));
    mode := 'plan';
  end if;
  if pk_why_is_qa(w) then
    perform pk_qa_send(o.company, 'Pick-up quality concern ' || o.so_no, '⚠️ Quality concern — ' || coalesce(v.label || ' · ', '') || o.so_no
      || coalesce(' · ' || o.client_name, '') || E'\n' || coalesce(t || ' — ', '') || w || E'\nReported by ' || coalesce(me.name, me.email) || ' (pick-up)');
  end if;
  return jsonb_build_object('mode', mode, 'so', o.so_no, 'label', v.label);
end $$;

grant execute on function public.pk_set_take(uuid, jsonb, jsonb, jsonb) to authenticated;
grant execute on function public.pk_concern_short(uuid, uuid, jsonb, text) to authenticated;
revoke execute on function public.pk_qa_send(text, text, text) from public, anon, authenticated;
