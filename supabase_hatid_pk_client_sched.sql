-- HATID Pick-up: the client is told the schedule, reminded, and told when the date moves (Rommel 2026-12-23).
-- State-based, run every minute by pk_cron: upload, paste, Warehouse Manager's OK, a mobile typed later, delivery -> pick-up and
-- 📅 Change date all end up here without touching those functions.
--   Schedule text  : 3 minutes after the last change (so a batch upload is ONE text per client, date and site, listing all SOs).
--   Date moved     : same text with "moved to"; sent when the date differs from the one last told.
--   Reminder       : 2 PM on the last working day (Mon-Fri, not a holiday) before the pick-up; not if the client was already texted that day.
-- Late tickets wait for the Warehouse Manager's OK. Walk-ins get nothing. Follows Settings › Pick-up › Updates to › Client.
-- Client only: agents already get ready / released / missed.

alter table public.pk_orders add column if not exists sched_told_for date, add column if not exists sched_told_at timestamptz, add column if not exists reminded_for date;

alter table public.job_outbox drop constraint job_outbox_kind_check;
alter table public.job_outbox add constraint job_outbox_kind_check check (kind = any (array['delivered','partial','returned','issue','delay','daily','daily_auto','daily_followup',
  'sched_client','sched_agent','manual','truck_check','load_concern','quality','trip_done','trip_notice','photo','pickup_noshow','pickup_concern','pickup_photo','prep_client','prep_agent',
  'onway_client','onway_agent','prep_request','pkready_client','pkready_agent','pkdone_client','pkdone_agent','pkmissed_client','pkmissed_agent','address_client','address_agent','announce','approval',
  'pksched_client','pkmoved_client','pkremind_client']));

-- 0917…, 63917…, +63917… → 0917…  (null when it isn't a PH mobile)
create or replace function public.pk_mobile(p text) returns text language sql immutable set search_path to 'public' as $$
  select case when x ~ '^(63|0)?9\d{9}$' then '0' || right(x, 10) end from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') x) t $$;

-- last working day before a pick-up date
create or replace function public.pk_remind_day(p_date date) returns date language sql stable set search_path to 'public' as $$
  select max(d)::date from generate_series(p_date - 14, p_date - 1, interval '1 day') d
   where extract(isodow from d) < 6 and not exists (select 1 from job_calendar c where c.day = d::date and c.kind = 'holiday' and c.area is null and c.pool_id is null) $$;

create or replace function public.pk_client_msg(p_ids uuid[], p_kind text, p_subj text, p_text text) returns integer
 language plpgsql security definer set search_path to 'public' as $$
declare o pk_orders; ns record; ph text; n int := 0; x uuid;
begin
  select * into o from pk_orders where id = p_ids[1];
  select * into ns from job_notify_settings where id;
  ph := pk_mobile(o.client_phone);
  if ph is not null then
    insert into job_outbox (pk_order_id, pk_key, company, ref_date, kind, channel, recipient, recipient_label, subject, body, status, last_error, to_role)
    values (o.id, p_kind || ':' || o.pickup_date || ':' || extract(epoch from now())::bigint, o.company, pk_today(), p_kind || '_client', 'sms', ph, coalesce(o.client_name, 'Client'), p_subj, p_text,
      case when ns.sms_enabled then 'pending' else 'skipped' end, case when ns.sms_enabled then null else 'SMS sending is not set up yet' end, 'client'); n := n + 1;
  end if;
  if nullif(btrim(o.client_email), '') is not null then
    insert into job_outbox (pk_order_id, pk_key, company, ref_date, kind, channel, recipient, recipient_label, subject, body, status, last_error, to_role)
    values (o.id, p_kind || ':' || o.pickup_date || ':' || extract(epoch from now())::bigint, o.company, pk_today(), p_kind || '_client', 'email', lower(btrim(o.client_email)), coalesce(o.client_name, 'Client'), p_subj, p_text,
      case when ns.email_enabled then 'pending' else 'skipped' end, case when ns.email_enabled then null else 'Email sending is not set up yet' end, 'client'); n := n + 1;
  end if;
  foreach x in array p_ids loop
    perform pk_log(x, null, 'msg_' || p_kind, case p_kind when 'pksched' then 'Client told the schedule' when 'pkmoved' then 'Client told the new date' else 'Client reminded' end
      || ' (' || to_char(o.pickup_date, 'Mon FMDD') || ')' || case when cardinality(p_ids) > 1 then ' — one message for ' || cardinality(p_ids) || ' SOs' else '' end);
  end loop;
  return n;
end $$;

create or replace function public.pk_client_tick() returns integer
 language plpgsql security definer set search_path to 'public' as $$
declare d date := pk_today(); t time := (now() at time zone 'Asia/Manila')::time; g record; n int := 0; co text; ag text; k text;
begin
  -- already told by the "ready" text for this date: nothing to add (the reminder still applies)
  update pk_orders o set sched_told_for = o.pickup_date, sched_told_at = b.at
    from (select pk_order_id, pk_key, max(created_at) at from job_outbox where to_role = 'client' and kind = 'pkready_client' and created_at > now() - interval '30 days' group by 1, 2) b
   where b.pk_order_id = o.id and b.pk_key = 'ready:' || o.pickup_date and o.status = 'open' and o.pickup_date >= d and o.sched_told_for is distinct from o.pickup_date;

  -- schedule / moved
  for g in
    select array_agg(o.id order by o.so_no) ids, string_agg(o.so_no, ', ' order by o.so_no) sos, (array_agg(o order by o.so_no))[1] o, o.company, o.pickup_date, o.site,
           case when count(distinct a.id) = 1 and count(a.id) = count(*) then max(a.name || coalesce(' (' || nullif(btrim(a.phone), '') || ')', '')) end agent, x.moved
      from pk_orders o join pk_settings s on s.company = o.company and coalesce(s.msg_client, true)
      left join job_agents a on a.id = o.agent_id and a.active
      cross join lateral (select o.sched_told_for is not null and not exists (select 1 from jsonb_array_elements(coalesce(o.lines, '[]')) l where coalesce((l->>'taken')::numeric, 0) > 0) moved) x
     where o.status = 'open' and o.kind in ('scheduled','same_day') and (o.pickup_date > d or (o.pickup_date = d and t < time '17:00'))
       and o.sched_told_for is distinct from o.pickup_date and (o.on_time or o.late_allowed_at is not null)
       and (pk_mobile(o.client_phone) is not null or nullif(btrim(o.client_email), '') is not null)
     group by o.company, o.pickup_date, o.site, x.moved, coalesce(pk_mobile(o.client_phone), lower(btrim(o.client_email)))
    having max(o.updated_at) < now() - interval '3 minutes'
  loop
    co := job_company_name(g.company); ag := coalesce('your sales agent, ' || g.agent, 'your sales agent'); k := case when g.moved then 'pkmoved' else 'pksched' end;
    n := n + pk_client_msg(g.ids, k, case when g.moved then 'Pick-up date changed - ' else 'Pick-up schedule - ' end || g.sos,
      'Good day, ' || pk_greet(g.o) || '! Your pick-up ' || case when g.moved then 'has been moved to ' else 'is scheduled on ' end || to_char(g.pickup_date, 'Dy DD Mon') || ' at ' || pk_site_name(g.site) || '.'
      || E'\nSO No.: ' || g.sos || E'\nPlease give your SO number at the counter. To change the date, contact ' || ag || '.' || E'\n- ' || co);
    update pk_orders set sched_told_for = pickup_date, sched_told_at = now() where id = any(g.ids);
  end loop;

  -- reminder, 2 PM on the last working day before
  if t >= time '14:00' and t < time '17:00' then
    for g in
      select array_agg(o.id order by o.so_no) ids, string_agg(o.so_no, ', ' order by o.so_no) sos, (array_agg(o order by o.so_no))[1] o, o.company, o.pickup_date, o.site,
             case when count(distinct a.id) = 1 and count(a.id) = count(*) then max(a.name || coalesce(' (' || nullif(btrim(a.phone), '') || ')', '')) end agent
        from pk_orders o join pk_settings s on s.company = o.company and coalesce(s.msg_client, true)
        left join job_agents a on a.id = o.agent_id and a.active
       where o.status = 'open' and o.kind in ('scheduled','same_day') and o.pickup_date > d and o.pickup_date <= d + 14 and pk_remind_day(o.pickup_date) = d
         and o.sched_told_for = o.pickup_date and (o.sched_told_at at time zone 'Asia/Manila')::date < d and o.reminded_for is distinct from o.pickup_date
         and (o.on_time or o.late_allowed_at is not null)
         and (pk_mobile(o.client_phone) is not null or nullif(btrim(o.client_email), '') is not null)
         and not exists (select 1 from job_outbox b where b.pk_order_id = o.id and b.to_role = 'client' and b.kind = 'pkready_client' and (b.created_at at time zone 'Asia/Manila')::date = d)
       group by o.company, o.pickup_date, o.site, coalesce(pk_mobile(o.client_phone), lower(btrim(o.client_email)))
    loop
      co := job_company_name(g.company); ag := coalesce('your sales agent, ' || g.agent, 'your sales agent');
      n := n + pk_client_msg(g.ids, 'pkremind', 'Pick-up reminder - ' || g.sos,
        'Good day, ' || pk_greet(g.o) || '! Reminder: your pick-up is on ' || to_char(g.pickup_date, 'Dy DD Mon') || ' at ' || pk_site_name(g.site) || '.'
        || E'\nSO No.: ' || g.sos || E'\nPlease give your SO number at the counter. If you can''t come, contact ' || ag || '.' || E'\n- ' || co);
      update pk_orders set reminded_for = pickup_date where id = any(g.ids);
    end loop;
  end if;

  -- the dispatch PC was off and the day has passed: don't send an old schedule
  update job_outbox b set status = 'skipped', last_error = 'Not sent — the pick-up date had passed'
    from pk_orders o where o.id = b.pk_order_id and b.status = 'pending' and b.kind in ('pksched_client','pkmoved_client','pkremind_client') and o.pickup_date < d;
  if n > 0 then perform job_outbox_kick(); end if;
  return n;
end $$;

-- the queue alarms and the 6:30 PM report must never stop because of a client text
create or replace function public.pk_cron() returns void language plpgsql security definer set search_path to 'public' as $$
begin
  perform pk_tick();
  perform pk_noshow_tick();
  begin perform pk_client_tick(); exception when others then raise warning 'pk_client_tick: %', sqlerrm; end;
end $$;

-- the client's number from an earlier delivery or pick-up (same company, same client name) — Sales Support confirms it before it is used
create or replace function public.pk_phone_suggest(p_company text, p_clients text[]) returns table (client text, phone text, contact text, src text, last_on date, others integer)
 language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not pk_can(array['sales_support']) or not pk_sees(upper(p_company)) then return; end if;
  return query
  with c as (select distinct x, job_norm(x) nm from unnest(p_clients[1:300]) x where job_norm(x) is not null),
  h as (select c.x, pk_mobile(j.client_phone) ph, j.client_contact_name ct, 'delivery'::text s, coalesce(j.scheduled_date, j.created_at::date) dt from c join jobs j on job_norm(j.client_name) = c.nm and j.company = upper(p_company)
        union all select c.x, pk_mobile(o.client_phone), o.client_contact, 'pick-up', o.pickup_date from c join pk_orders o on job_norm(o.client_name) = c.nm and o.company = upper(p_company))
  select distinct on (h.x) h.x, h.ph, h.ct, h.s, h.dt, (select count(distinct h2.ph)::int - 1 from h h2 where h2.x = h.x and h2.ph is not null)
    from h where h.ph is not null order by h.x, h.dt desc nulls last;
end $$;

revoke all on function public.pk_client_msg(uuid[], text, text, text), public.pk_client_tick(), public.pk_cron(), public.pk_remind_day(date), public.pk_phone_suggest(text, text[]) from public, anon, authenticated;
grant execute on function public.pk_client_msg(uuid[], text, text, text), public.pk_client_tick(), public.pk_cron(), public.pk_remind_day(date) to service_role;
grant execute on function public.pk_phone_suggest(text, text[]) to authenticated, service_role;
