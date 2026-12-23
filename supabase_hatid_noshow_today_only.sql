-- HATID 6:30 PM pick-up no-show report: today's result on its own, older ones listed apart (Rommel 2026-12-23)
--   * Today = every scheduled / same-day pick-up whose date was today, INCLUDING the ones moved to a later date during the day
--     (before this, moving the date before 6:30 PM took the SO out of the report).
--   * An SO that was moved to today counts today only (its latest date).
--   * "Not yet rescheduled, from earlier days" = missed before, still no new date. Not in today's numbers.
--     Older ones that already have a new date are only counted in one line.
-- pk_moved remembers a pick-up that was moved away on its own day, whichever way the date was changed.

create table if not exists pk_moved (
  order_id uuid not null references pk_orders(id) on delete cascade,
  from_date date not null, moved_at timestamptz not null default now(),
  primary key (order_id, from_date));
alter table pk_moved enable row level security;
revoke all on pk_moved from anon, authenticated;

create or replace function public.pk_moved_log() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  insert into pk_moved (order_id, from_date) values (new.id, old.pickup_date) on conflict (order_id, from_date) do update set moved_at = now();
  return null;
end $$;
revoke all on function public.pk_moved_log() from public, anon, authenticated;
create or replace trigger pk_orders_moved after update of pickup_date on pk_orders for each row
  when (old.status = 'open' and old.kind in ('scheduled','same_day') and new.pickup_date > old.pickup_date
        and old.pickup_date = (now() at time zone 'Asia/Manila')::date)
  execute function pk_moved_log();

-- today's pick-ups: res = ok | missed | moved
create or replace function public.pk_day_result(p_company text, p_day date) returns table (id uuid, res text)
 language sql stable security definer set search_path to 'public' as $$
  select o.id, case when o.status = 'no_show' then 'missed' else 'ok' end
    from pk_orders o where o.company = p_company and o.pickup_date = p_day and o.kind in ('scheduled','same_day') and o.status <> 'cancelled'
  union all
  select o.id, 'moved' from pk_moved m join pk_orders o on o.id = m.order_id
   where m.from_date = p_day and o.company = p_company and o.pickup_date > p_day and o.status <> 'cancelled'
     and not exists (select 1 from pk_visit_orders vo join pk_visits v on v.id = vo.visit_id where vo.order_id = o.id and v.queue_day = p_day and v.status <> 'cancelled') $$;
revoke all on function public.pk_day_result(text, date) from public, anon, authenticated;

create or replace function public.pk_missed_line(o pk_orders, p_day date) returns text
 language sql stable set search_path to 'public' as $$
  select '• ' || o.so_no || coalesce(' · ' || o.client_name, '') || coalesce(' (' || o.salesperson || ')', '')
    || ' — missed ' || to_char(o.missed_last, 'Mon DD')
    || case when o.missed_count > 1 then ' (' || o.missed_count || '× since ' || to_char(o.missed_first, 'Mon DD') || ')' else '' end
    || ', ' || (p_day - o.missed_last) || case when p_day - o.missed_last = 1 then ' day ago' else ' days ago' end $$;

create or replace function public.pk_noshow_text(p_company text, p_day date) returns text
 language plpgsql stable security definer set search_path to 'public' as $$
declare v_tot int; v_ns int; v_mv int; v_old int; v_reb int; t text; l text;
begin
  select count(*), count(*) filter (where res = 'missed'), count(*) filter (where res = 'moved') into v_tot, v_ns, v_mv from pk_day_result(p_company, p_day);
  select count(*) filter (where pickup_date < p_day), count(*) filter (where pickup_date > p_day and status = 'open') into v_old, v_reb
    from pk_orders where company = p_company and status in ('no_show','open') and missed_last < p_day;
  if v_tot = 0 and v_old = 0 then return null; end if;
  if v_tot = 0 then t := '📋 Pick-ups — ' || p_company || ', ' || to_char(p_day, 'Dy DD Mon') || ': none scheduled today.';
  elsif v_ns + v_mv = 0 then t := '✅ Pick-ups — ' || p_company || ', ' || to_char(p_day, 'Dy DD Mon') || ': all ' || v_tot || ' scheduled / same-day pick-ups arrived. No no-shows.';
  else
    select string_agg('• ' || o.so_no || coalesce(' · ' || o.client_name, '') || coalesce(' (' || o.salesperson || ')', '')
                      || case o.kind when 'same_day' then ' — same-day' else ' — scheduled' end
                      || case when r.res = 'moved' then ' — 📅 rescheduled to ' || to_char(o.pickup_date, 'Dy Mon DD')
                              when o.missed_count > 1 then ' — missed again (' || o.missed_count || '× since ' || to_char(o.missed_first, 'Mon DD') || ')' else '' end, E'\n' order by r.res, o.so_no)
      into l from pk_day_result(p_company, p_day) r join pk_orders o on o.id = r.id where r.res <> 'ok';
    t := '📋 Pick-up no-shows — ' || p_company || ', ' || to_char(p_day, 'Dy DD Mon') || E'\n'
      || 'Scheduled / same-day today ' || v_tot || ' · Arrived ' || (v_tot - v_ns - v_mv) || ' · Not picked up ' || (v_ns + v_mv) || E'\n\n'
      || 'Not picked up today (' || (v_ns + v_mv) || case when v_mv > 0 then ', ' || v_mv || ' already rescheduled' else '' end || '):' || E'\n' || l;
  end if;
  if v_old > 0 then
    select string_agg(pk_missed_line(o, p_day), E'\n' order by o.missed_last, o.so_no) into l from pk_orders o
     where o.company = p_company and o.status in ('no_show','open') and o.missed_last < p_day and o.pickup_date < p_day;
    t := t || E'\n\n⏳ Not yet rescheduled, from earlier days (' || v_old || E') — not counted in today''s numbers:\n' || l;
  end if;
  if v_reb > 0 then t := t || E'\n\n📅 ' || v_reb || ' other earlier missed pick-up' || case when v_reb = 1 then ' already has' else 's already have' end || ' a new date.'; end if;
  return t || case when v_old > 0 then E'\n\nPlease reschedule these, or cancel the ticket if the client no longer needs it.' else '' end;
end $$;

create or replace function public.pk_noshow_html(p_company text, p_day date) returns text
 language plpgsql stable security definer set search_path to 'public' as $$
declare v_tot int; v_ns int; v_mv int; v_old int; v_reb int; h text; l text;
  td text := '<td style="border:1px solid #c9d1da;padding:6px 8px;vertical-align:top">';
  tn text := '<td style="border:1px solid #c9d1da;padding:6px 8px;vertical-align:top;white-space:nowrap">';
  tc text := '<td style="border:1px solid #c9d1da;padding:6px 8px;vertical-align:top;text-align:center;white-space:nowrap">';
  th text := '<th style="border:1px solid #c9d1da;padding:7px 8px;background:#1f3a5f;color:#ffffff;text-align:left;font-weight:bold">';
  tb text := '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:13px;margin:0 0 22px">';
  hd text := '<h3 style="font-size:15px;margin:0 0 8px;color:#1f3a5f">';
begin
  select count(*), count(*) filter (where res = 'missed'), count(*) filter (where res = 'moved') into v_tot, v_ns, v_mv from pk_day_result(p_company, p_day);
  select count(*) filter (where pickup_date < p_day), count(*) filter (where pickup_date > p_day and status = 'open') into v_old, v_reb
    from pk_orders where company = p_company and status in ('no_show','open') and missed_last < p_day;
  if v_tot = 0 and v_old = 0 then return null; end if;

  h := '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;color:#222222;max-width:900px">'
    || '<div style="font-size:13px;color:#555555">' || pk_html_esc(job_company_name(p_company)) || '</div>'
    || '<h2 style="font-size:20px;margin:2px 0;color:#1f3a5f">Pick-up No-Show Report</h2>'
    || '<div style="margin:0 0 16px">' || to_char(p_day, 'FMDay, FMMonth FMDD, YYYY') || '</div>'
    || hd || 'Today''s result</h3>' || replace(tb, 'width:100%;', '')
    || '<tr>' || td || 'Scheduled and same-day pick-ups today</td>' || tc || v_tot || '</td></tr>'
    || '<tr>' || td || 'Arrived</td>' || tc || (v_tot - v_ns - v_mv) || '</td></tr>'
    || '<tr>' || td || '<b>Not picked up</b></td>' || tc || '<b>' || (v_ns + v_mv) || '</b></td></tr>'
    || '<tr>' || td || '&nbsp;&nbsp;No new date yet</td>' || tc || v_ns || '</td></tr>'
    || '<tr>' || td || '&nbsp;&nbsp;Rescheduled during the day</td>' || tc || v_mv || '</td></tr></table>';

  h := h || hd || 'A. Not picked up today (' || (v_ns + v_mv) || ')</h3>';
  if v_ns + v_mv = 0 then h := h || '<p style="margin:0 0 22px">None. All clients scheduled for today arrived.</p>';
  else
    select string_agg('<tr' || case when rn % 2 = 0 then ' style="background:#f4f6f9"' else '' end || '>' || tc || rn || '</td>' || tn || pk_html_esc(so_no) || '</td>'
        || td || coalesce(pk_html_esc(client_name), '—') || '</td>' || td || coalesce(pk_html_esc(agent), '—') || '</td>'
        || tn || case kind when 'same_day' then 'Same-day' else 'Scheduled' end || '</td>'
        || tn || case when res = 'moved' then 'Rescheduled to ' || to_char(pickup_date, 'Mon FMDD, YYYY') else '<b>No new date yet</b>' end || '</td>'
        || tc || coalesce(missed_count, 0) || '</td>'
        || tn || coalesce(to_char(missed_first, 'Mon FMDD, YYYY'), '—') || '</td></tr>', '' order by rn) into l
      from (select o.*, r.res, case when o.salesperson = upper(o.salesperson) then initcap(o.salesperson) else o.salesperson end agent, row_number() over (order by r.res, o.so_no) rn
              from pk_day_result(p_company, p_day) r join pk_orders o on o.id = r.id where r.res <> 'ok') x;
    h := h || tb || '<tr>' || th || 'No.</th>' || th || 'SO No.</th>' || th || 'Client</th>' || th || 'Sales Agent</th>' || th || 'Pick-up Type</th>'
      || th || 'New Date</th>' || th || 'Times Missed</th>' || th || 'First Missed</th></tr>' || l || '</table>';
  end if;

  if v_old > 0 then
    select string_agg('<tr' || case when rn % 2 = 0 then ' style="background:#f4f6f9"' else '' end || '>' || tc || rn || '</td>' || tn || pk_html_esc(so_no) || '</td>'
        || td || coalesce(pk_html_esc(client_name), '—') || '</td>' || td || coalesce(pk_html_esc(agent), '—') || '</td>'
        || tn || to_char(missed_last, 'Mon FMDD, YYYY') || '</td>' || tc || (p_day - missed_last) || '</td>'
        || tc || greatest(coalesce(missed_count, 1), 1) || '</td></tr>', '' order by rn) into l
      from (select o.*, case when salesperson = upper(salesperson) then initcap(salesperson) else salesperson end agent, row_number() over (order by missed_last, so_no) rn
              from pk_orders o where o.company = p_company and o.status in ('no_show','open') and o.missed_last < p_day and o.pickup_date < p_day) x;
    h := h || hd || 'B. Not yet rescheduled, from earlier days (' || v_old || ')</h3>'
      || '<p style="margin:0 0 8px;font-size:13px;color:#555555">For follow-up only. Not counted in today''s result.</p>'
      || tb || '<tr>' || th || 'No.</th>' || th || 'SO No.</th>' || th || 'Client</th>'
      || th || 'Sales Agent</th>' || th || 'Last Missed</th>' || th || 'Days Since</th>' || th || 'Times Missed</th></tr>' || l || '</table>';
  end if;
  return h || '<p style="margin:0;font-size:13px;color:#555555">'
    || case when v_reb > 0 then v_reb || ' other earlier missed pick-up' || case when v_reb = 1 then ' already has' else 's already have' end || ' a new date and will count on that date. ' else '' end
    || 'A missed pick-up stays on list B until it gets a new date or the ticket is cancelled.</p></div>';
end $$;

create or replace function pg_temp.patch(p_fn regprocedure, p_from text, p_to text, p_times int default 1) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn); n int;
begin
  n := (length(d) - length(replace(d, p_from, ''))) / length(p_from);
  if n <> p_times then raise exception 'patch %: found % times: %', p_fn, n, left(p_from, 80); end if;
  execute replace(d, p_from, p_to);
end $$;
-- a day whose pick-ups were all moved still gets its report
select pg_temp.patch('pk_noshow_tick()', $a$where o.pickup_date = d and o.kind in ('scheduled','same_day') and o.status <> 'cancelled' loop$a$,
  $b$where o.status <> 'cancelled' and o.kind in ('scheduled','same_day') and (o.pickup_date = d or exists (select 1 from pk_moved m where m.order_id = o.id and m.from_date = d and o.pickup_date > d)) loop$b$);
-- agents: only what still needs a new date
select pg_temp.patch('pk_noshow_tick()', $a$where o.status in ('no_show','open') and o.missed_last is not null and ag.active$a$,
  $b$where o.status in ('no_show','open') and o.missed_last is not null and o.pickup_date <= d and ag.active$b$);
select pg_temp.patch('pk_noshow_tick()', $a$'these pick-ups of your clients are still not picked up:' end$a$, $b$'these earlier pick-ups of your clients have no new date yet:' end$b$);
select pg_temp.patch('pk_noshow_tick()', $a$'), and these are still not picked up:'$a$, $b$'). Any earlier dates below still have no new date:'$b$);
select pg_temp.patch('pk_noshow_tick()', $a$' (scheduled)' end || ' — today'$a$, $b$' (scheduled)' end || ' — TODAY'$b$);
