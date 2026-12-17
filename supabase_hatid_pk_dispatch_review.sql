-- HATID Pick-up — Logistics reviews the items at dispatch (Rommel 2026-12-17)
-- Why: the team wants each department to confirm only what it has in hand.
--   * Sales Support still checks the client in, creates and enters the SI. Their time now runs until the warehouse
--     taps "SI received – order received" (accept). No schema change for that: the report reads arrived → accepted.
--   * The warehouse can only accept once the SI is entered (already true: accept needs notified_at, notify needs every SI).
--     No more "Accept & ready" and no "Ready for loading" for the warehouse.
--   * Logistics ticks EACH line at dispatch (no tick-all). All ticked → "Prepared – ready for loading" (pk_step 'ready').
--     A line short / wrong / damaged → "Send back to warehouse" with a reason (pk_step 'send_back'); the clock keeps
--     running under the warehouse. The warehouse fixes it and taps "Fixed – back to Logistics" (pk_step 'fixed').
--     Lines already ticked stay ticked (pk_visits.review), so only the returned lines are checked again.
-- Spec: project doc claude/hatid-pickup-dispatch-review.md.
-- Existing functions are patched in place (each replacement must match exactly once, or the migration stops).

alter table pk_visits add column if not exists review jsonb;          -- {order_id: {line i: true}} ticked by Logistics
alter table pk_visits add column if not exists back_lines jsonb;      -- open send-back: [{o, so, i, desc, kind, why}]
alter table pk_visits add column if not exists back_at timestamptz;
alter table pk_visits add column if not exists back_name text;
alter table pk_visits add column if not exists back_count int not null default 0;
alter table pk_visits add column if not exists fixed_at timestamptz;
alter table pk_visits add column if not exists fixed_name text;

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

-- lines Logistics must check on a queue number: wanted this time and still to load here
create or replace function public.pk_review_lines(p_visit uuid)
 returns table (o uuid, so text, i int, descr text, qty numeric)
 language sql stable security definer set search_path to 'public' as $$
  select ord.id, ord.so_no, (l->>'i')::int, l->>'desc',
         least((l->>'qty')::numeric - coalesce((l->>'taken')::numeric, 0) - coalesce((l->>'hold')::numeric, 0),
               coalesce(nullif(l->>'plan', '')::numeric, (l->>'qty')::numeric - coalesce((l->>'taken')::numeric, 0) - coalesce((l->>'hold')::numeric, 0)))
    from pk_visit_orders vo join pk_orders ord on ord.id = vo.order_id
    cross join lateral jsonb_array_elements(ord.lines) l
   where vo.visit_id = p_visit and coalesce((l->>'want')::boolean, false)
     and (l->>'qty')::numeric - coalesce((l->>'taken')::numeric, 0) - coalesce((l->>'hold')::numeric, 0) > 0
$$;

-- review / send-back / fixed (called from pk_step; returns the updated visit)
create or replace function public.pk_review_step(v pk_visits, p_step text, p_in jsonb)
 returns pk_visits language plpgsql security definer set search_path to 'public' as $$
declare me job_staff := pk_me(); r record; v_ok jsonb; v_back jsonb := '[]'; b jsonb; v_txt text; v_qa text; v_kind text; v_why text; n int := 0;
begin
  if p_step = 'ready' then
    if not pk_can(array['logistics']) then raise exception 'Only Logistics can confirm it is ready for loading — they check the items at dispatch.'; end if;
    if v.accepted_at is null then raise exception 'The warehouse hasn''t received the SI yet.'; end if;
    if v.status <> 'accepted' then raise exception '% is already ready for loading.', v.label; end if;
    if v.back_lines is not null then raise exception 'Sent back to the warehouse — wait until they mark it fixed.'; end if;
    v_ok := coalesce(p_in, '{}');
    for r in select * from pk_review_lines(v.id) loop
      if coalesce((v_ok #>> array[r.o::text, r.i::text])::boolean, false) is not true then
        raise exception 'Tick “%” (%) after you see it at dispatch — or send it back.', r.descr, r.so; end if;
      n := n + 1;
    end loop;
    update pk_visits set status = 'ready', ready_at = coalesce(ready_at, now()), ready_name = coalesce(me.name, me.email), review = v_ok
     where id = v.id returning * into v;
    perform pk_notify(v.site, v.company, array['sales_support'], 'pickup_ready', v.label || ' is ready for loading', 'Logistics checked the items at dispatch' || coalesce(' · ' || v.client_name, ''), v.id);
    perform pk_log(null, v.id, 'ready', 'Logistics checked ' || n || ' item' || case when n = 1 then '' else 's' end || ' at dispatch');
    return v;

  elsif p_step = 'send_back' then
    if not pk_can(array['logistics']) then raise exception 'Only Logistics can send items back to the warehouse.'; end if;
    if v.status <> 'accepted' then raise exception 'Only an order the warehouse has received can be sent back.'; end if;
    if v.back_lines is not null then raise exception 'Already sent back — wait until the warehouse marks it fixed.'; end if;
    v_ok := coalesce(p_in -> 'ok', '{}');
    for b in select z from jsonb_array_elements(coalesce(p_in -> 'back', '[]')) z loop
      select * into r from pk_review_lines(v.id) x where x.o = (b->>'o')::uuid and x.i = (b->>'i')::int;
      if r.o is null then raise exception 'That item is not on this queue number.'; end if;
      v_kind := b->>'kind'; v_why := nullif(btrim(coalesce(b->>'why', '')), '');
      if v_kind not in ('short','wrong','damaged') then raise exception 'Pick short, wrong or damaged for “%”.', r.descr; end if;
      if v_why is null then raise exception 'Say what is wrong with “%”.', r.descr; end if;
      v_back := v_back || jsonb_build_object('o', r.o, 'so', r.so, 'i', r.i, 'desc', r.descr, 'qty', r.qty, 'kind', v_kind, 'why', left(v_why, 300));
      v_ok := v_ok #- array[r.o::text, r.i::text];
      v_txt := concat_ws('; ', v_txt, case when v.so_count > 1 then r.so || ': ' else '' end || r.descr || ' — '
               || case v_kind when 'short' then 'short' when 'wrong' then 'wrong item' else 'damaged' end || ': ' || v_why);
      if v_kind in ('wrong','damaged') then v_qa := concat_ws(E'\n', v_qa, r.so || ': ' || r.descr || ' — ' || case v_kind when 'wrong' then 'wrong item' else 'damaged' end || ': ' || v_why); end if;
    end loop;
    if jsonb_array_length(v_back) = 0 then raise exception 'Pick at least one item to send back.'; end if;
    update pk_visits set review = v_ok, back_lines = v_back, back_at = now(), back_name = coalesce(me.name, me.email), back_count = back_count + 1,
           fixed_at = null, fixed_name = null
     where id = v.id returning * into v;
    perform pk_notify(v.site, v.company, array['warehouse'], 'pickup_back', v.label || ' sent back by Logistics', v_txt, v.id);
    perform pk_log(null, v.id, 'sent_back', v_txt);
    if v_qa is not null then
      perform pk_log(null, v.id, 'concern_quality', v_qa);
      perform pk_qa_send(v.company, 'Pick-up quality concern ' || v.label, '⚠️ Quality concern at dispatch — ' || v.label || coalesce(' · ' || v.client_name, '')
        || E'\n' || v_qa || E'\nFound by ' || coalesce(me.name, me.email) || ' (Logistics)');
    end if;
    return v;

  elsif p_step = 'fixed' then
    if not pk_can(array['warehouse']) then raise exception 'Only the warehouse can mark it fixed.'; end if;
    if v.back_lines is null then raise exception 'Nothing was sent back on %.', v.label; end if;
    v_txt := (select string_agg(x->>'desc', '; ') from jsonb_array_elements(v.back_lines) x);
    update pk_visits set back_lines = null, fixed_at = now(), fixed_name = coalesce(me.name, me.email) where id = v.id returning * into v;
    perform pk_notify(v.site, v.company, array['logistics'], 'pickup_review', v.label || ' fixed — check it again at dispatch', v_txt || coalesce(' · ' || v.client_name, ''), v.id);
    perform pk_log(null, v.id, 'fixed', 'Fixed by the warehouse: ' || v_txt);
    return v;
  end if;
  raise exception 'unknown step %', p_step;
end $$;
revoke all on function public.pk_review_step(pk_visits, text, jsonb) from public, anon, authenticated;
revoke all on function public.pk_review_lines(uuid) from public, anon;
grant execute on function public.pk_review_lines(uuid) to authenticated;

select pg_temp.patch('public.pk_step(uuid,text,text[],jsonb)'::regprocedure, array[
  -- accept: the warehouse receives the SI (Sales Support's time ends here); Logistics is told to check it at dispatch
  $p$if v.notified_at is null then raise exception 'Sales Support hasn''t sent the SI yet.'; end if;$p$,
  $p$if v.notified_at is null then raise exception 'Sales Support hasn''t entered the SI yet.'; end if;$p$,
  $p$update pk_visits set status = 'accepted', accepted_at = coalesce(accepted_at, now()), accepted_name = coalesce(me.name, me.email) where id = v.id returning * into v;$p$,
  $p$update pk_visits set status = 'accepted', accepted_at = coalesce(accepted_at, now()), accepted_name = coalesce(me.name, me.email) where id = v.id returning * into v;
    perform pk_notify(v.site, v.company, array['logistics'], 'pickup_review', v.label || ' — warehouse received the SI', 'Check the items at dispatch' || coalesce(' · ' || v.client_name, ''), v.id);$p$,
  -- ready / send_back / fixed: Logistics reviews at dispatch (pk_review_step)
  $p$elsif p_step = 'ready' then
    if not pk_can(array['warehouse']) then raise exception 'Only the warehouse can mark the order ready.'; end if;$p$,
  $p$elsif p_step in ('ready', 'send_back', 'fixed') then
    return pk_review_step(v, p_step, p_taken);
  elsif p_step = '_old_ready' then
    if not pk_can(array['warehouse']) then raise exception 'Only the warehouse can mark the order ready.'; end if;$p$,
  $p$if v.ready_at is null then raise exception 'The warehouse hasn''t marked it ready yet.'; end if;$p$,
  $p$if v.ready_at is null then raise exception 'Logistics hasn''t confirmed it ready for loading yet.'; end if;$p$
]);

-- an undo back to "SI sent" or "Waiting" clears the dispatch review (it starts over once the warehouse receives it again)
create or replace function public.pk_review_reset() returns trigger language plpgsql as $$
begin
  if new.status in ('waiting','notified') and old.status not in ('waiting','notified') then
    new.review := null; new.back_lines := null; new.back_at := null; new.back_name := null; new.fixed_at := null; new.fixed_name := null;
  end if;
  return new;
end $$;
create or replace trigger pk_review_reset before update of status on pk_visits for each row execute function pk_review_reset();

-- undo labels: "Ready for loading" is now Logistics' check
create or replace function public.ticket_undo_status_label(p_kind text, p_status text)
 returns text language sql immutable as $$
  select case when p_kind = 'delivery' then case p_status when 'scheduled' then 'Scheduled' when 'dispatched' then 'Departed' when 'in_progress' then 'On site'
                                                         when 'issue' then 'Problem reported' when 'completed' then 'Delivered' else p_status end
              else case p_status when 'waiting' then 'Waiting' when 'notified' then 'SI sent' when 'accepted' then 'SI received by the warehouse'
                                 when 'ready' then 'Ready for loading (checked by Logistics)' when 'done' then 'Released' else p_status end end;
$$;
