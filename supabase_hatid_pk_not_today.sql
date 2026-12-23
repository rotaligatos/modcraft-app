-- HATID Pick-up: "Client not proceeding today" (2026-12-23). HATID project nssviuuagtlvxjvvvagt.
-- Sales Support closes TODAY's pick-up at once, with a reason. The ticket stays active (no_show, waiting for a new date).
-- The client gets no "we missed you" message; the agent gets one with the reason.
-- pk_orders.not_today = {day, reason, note, by, at, prev:{first,last,count}}. It counts only for its own day.

alter table pk_orders add column if not exists not_today jsonb;

create or replace function pk_not_today_txt(o pk_orders, p_day date) returns text
language sql stable set search_path = public as $$
  select case when o.not_today->>'day' = p_day::text then (o.not_today->>'reason') || coalesce(' - ' || nullif(o.not_today->>'note', ''), '') end $$;

create or replace function pk_not_today(p_order uuid, p_reason text, p_note text default null) returns pk_orders
language plpgsql security definer set search_path = public as $$
declare o pk_orders; me job_staff := pk_me(); d date := pk_today(); r text := btrim(coalesce(p_reason, '')); nt text := nullif(left(btrim(coalesce(p_note, '')), 300), ''); why text;
begin
  if not pk_can(array['sales_support']) then raise exception 'Only Sales Support can mark a client as not proceeding today.'; end if;
  select * into o from pk_orders where id = p_order for update;
  if o.id is null or not pk_sees(o.company) then raise exception 'Ticket not found.'; end if;
  if r not in ('Client will reschedule','Client backed out','Payment not ready','No vehicle','Other') then raise exception 'Pick a reason.'; end if;
  if r = 'Other' and nt is null then raise exception 'Type the reason.'; end if;
  if o.kind not in ('scheduled','same_day') or o.pickup_date <> d then raise exception 'This is only for a pick-up dated today.'; end if;
  if o.status = 'in_queue' then raise exception 'SO % already has a queue number. Cancel the queue number first.', o.so_no; end if;
  if o.status <> 'open' then raise exception 'SO % is no longer expected today.', o.so_no; end if;
  update pk_orders set status = 'no_show', no_show_at = now(), updated_at = now(),
         missed_first = coalesce(missed_first, d), missed_last = d, missed_count = coalesce(missed_count, 0) + 1,
         not_today = jsonb_build_object('day', d, 'reason', r, 'note', nt, 'by', coalesce(me.name, me.email), 'at', now(),
                       'prev', jsonb_build_object('first', o.missed_first, 'last', o.missed_last, 'count', coalesce(o.missed_count, 0)))
   where id = p_order returning * into o;
  why := pk_not_today_txt(o, d);
  perform pk_log(p_order, null, 'not_today', why);
  -- a schedule / ready text for today that has not left yet is no longer true
  update job_outbox set status = 'skipped', last_error = 'Not sent: the client is not proceeding today'
   where pk_order_id = p_order and to_role = 'client' and status = 'pending' and kind in ('pksched_client','pkmoved_client','pkremind_client','pkready_client');
  perform pk_msg_send(p_order, 'pkmissed', 'nottoday:' || d || ':' || extract(epoch from now())::bigint, null, null,
    'Not picked up today - ' || o.so_no || coalesce(' · ' || o.client_name, ''),
    '⏰ Not picked up today - SO ' || o.so_no || E'\nClient: ' || coalesce(o.client_name, '-') || E'\nReason: ' || why
      || E'\nThe ticket is still active. Please give Sales Support the new pick-up date.');
  perform pk_notify(o.site, o.company, array['warehouse','logistics'], 'pickup_not_today', 'Not picked up today: ' || o.so_no, coalesce(o.client_name, '') || ' · ' || why, null);
  return o;
end $$;
revoke all on function pk_not_today(uuid, text, text) from public, anon;
grant execute on function pk_not_today(uuid, text, text) to authenticated, service_role;
revoke all on function pk_not_today_txt(pk_orders, date) from public, anon;
grant execute on function pk_not_today_txt(pk_orders, date) to authenticated, service_role;

-- The client comes after all: date changed (or ticket loaded) back to the same day = the mark never happened.
create or replace function pk_not_today_undo() returns trigger language plpgsql set search_path = public as $$
begin
  new.missed_first := (old.not_today->'prev'->>'first')::date; new.missed_last := (old.not_today->'prev'->>'last')::date;
  new.missed_count := coalesce((old.not_today->'prev'->>'count')::int, 0); new.not_today := null;
  return new;
end $$;
revoke all on function pk_not_today_undo() from public, anon, authenticated;
create or replace trigger pk_orders_not_today_undo before update on pk_orders for each row
  when (old.status = 'no_show' and new.status = 'open' and old.not_today is not null and new.pickup_date = (old.not_today->>'day')::date and new.pickup_date = old.pickup_date)
  execute function pk_not_today_undo();

-- Given a new date later the same day: still in today's result, as rescheduled.
create or replace trigger pk_orders_moved_nt after update of pickup_date on pk_orders for each row
  when (old.status = 'no_show' and old.not_today is not null and (old.not_today->>'day')::date = old.pickup_date and new.pickup_date > old.pickup_date
        and old.pickup_date = (now() at time zone 'Asia/Manila')::date)
  execute function pk_moved_log();

-- patches: every piece must be found exactly once
do $do$
declare p record; s text;
begin
  for p in select * from (values
    ('pk_msg_missed', $a$if o.id is null or o.status <> 'no_show' then return 0; end if;$a$, $b$if o.id is null or o.status <> 'no_show' or o.not_today->>'day' = o.pickup_date::text then return 0; end if;$b$),
    ('pk_noshow_tick', $a$' (scheduled)' end || ' — TODAY'$a$, $b$' (scheduled)' end || ' — TODAY' || coalesce(' (' || pk_not_today_txt(o, d) || ')', '')$b$),
    ('pk_noshow_text', $a$case o.kind when 'same_day' then ' — same-day' else ' — scheduled' end$a$, $b$case o.kind when 'same_day' then ' — same-day' else ' — scheduled' end || coalesce(' — ' || pk_not_today_txt(o, p_day), '')$b$),
    ('pk_noshow_html', $a$|| tn || case when res = 'moved' then 'Rescheduled to '$a$, $b$|| td || coalesce(pk_html_esc(why), 'Client did not come') || '</td>'
        || tn || case when res = 'moved' then 'Rescheduled to '$b$),
    ('pk_noshow_html', $a$from (select o.*, r.res, case$a$, $b$from (select o.*, r.res, coalesce(pk_not_today_txt(o, p_day), case when r.res = 'moved' then 'Date changed' end) why, case$b$),
    ('pk_noshow_html', $a$|| th || 'New Date</th>'$a$, $b$|| th || 'Reason</th>' || th || 'New Date</th>'$b$)
  ) v(fn, a, b) loop
    select pg_get_functiondef(oid) into s from pg_proc where proname = p.fn and pronamespace = 'public'::regnamespace;
    if (length(s) - length(replace(s, p.a, ''))) <> length(p.a) then raise exception 'patch % not found once: %', p.fn, p.a; end if;
    execute replace(s, p.a, p.b);
  end loop;
end $do$;
