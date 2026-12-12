-- HATID — PPIC watch tower (Rommel 2026-12-12)
-- PPIC and the Supply Chain Manager see every pick-up and delivery, the problems HATID finds, and can call the
-- attention of the person responsible. The person must answer ("Seen — I'll fix it" or "Not my error"); PPIC sees
-- the answer. PPIC and SCM are manager-tier positions, so they can also fix things themselves.

insert into job_positions (key, label, tier, duties, costs, delegable, sort, hint) values
  ('ppic', 'PPIC', 'manager', '{}', true, true, 14, 'Watch tower: sees all pick-ups and deliveries, flags mistakes; can fix like a manager'),
  ('scm',  'Supply Chain Manager', 'manager', '{}', true, true, 15, 'PPIC tab, plus manager access')
on conflict (key) do update set label = excluded.label, tier = excluded.tier, hint = excluded.hint, costs = excluded.costs, delegable = excluded.delegable, sort = excluded.sort;
update job_positions set sort = 16 where key = 'view_only' and sort < 16;

alter table job_staff add column if not exists mobile text;

insert into job_notify_channel (channel, label) values ('ppic', 'PPIC watch tower (urgent flags)')
on conflict (channel) do nothing;

create table if not exists ppic_flags (
  id uuid primary key default gen_random_uuid(),
  grp uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid, created_name text,
  company text, kind text not null check (kind in ('pickup','delivery','other')),
  so_no text, ref_order uuid, ref_visit uuid, ref_job uuid, label text,
  category text not null, note text not null, urgent boolean not null default false, issue_key text,
  to_id uuid not null, to_name text,
  status text not null default 'open' check (status in ('open','seen','disputed','resolved')),
  reply text, replied_at timestamptz,
  resolved_at timestamptz, resolved_name text, resolve_note text,
  sent jsonb
);
create index if not exists ppic_flags_to on ppic_flags (to_id, status);
create index if not exists ppic_flags_created on ppic_flags (created_at desc);
alter table ppic_flags enable row level security;
revoke all on ppic_flags from anon, authenticated;

create or replace function public.ppic_can() returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from job_staff s where s.id = auth.uid() and s.active and (s.role = 'admin'
      or coalesce(s.positions, '[]'::jsonb) @> '[{"p":"ppic"}]' or coalesce(s.positions, '[]'::jsonb) @> '[{"p":"scm"}]'
      or exists (select 1 from job_delegations g where g.to_id = s.id and g.active and (g.until is null or g.until > now()) and g.position in ('ppic','scm'))));
$$;

-- Everyone who can be flagged, with their jobs and mobile (PPIC only)
create or replace function public.ppic_staff() returns table (id uuid, name text, email text, positions jsonb, companies text[], mobile text, role text)
 language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not ppic_can() then raise exception 'Only PPIC or the Supply Chain Manager can see this.'; end if;
  return query select s.id, coalesce(nullif(btrim(s.name), ''), s.email), s.email, s.positions, s.companies, s.mobile, s.role
    from job_staff s where s.active order by 2;
end $$;

create or replace function public.ppic_flag(p_kind text, p_company text, p_so text, p_order uuid, p_visit uuid, p_job uuid, p_label text,
  p_category text, p_note text, p_to uuid[], p_urgent boolean, p_email boolean, p_sms jsonb, p_chat boolean, p_issue text)
 returns integer language plpgsql security definer set search_path to 'public' as $$
declare me job_staff; s job_staff; g uuid := gen_random_uuid(); f ppic_flags; n int := 0; ph text; ch record;
  subj text; txt text; v_sent jsonb; names text;
begin
  if not ppic_can() then raise exception 'Only PPIC or the Supply Chain Manager can call someone''s attention.'; end if;
  select * into me from job_staff where id = auth.uid();
  if nullif(btrim(coalesce(p_note, '')), '') is null then raise exception 'Say what needs attention.'; end if;
  if p_to is null or cardinality(p_to) = 0 then raise exception 'Pick at least one person.'; end if;
  subj := left((case when p_urgent then 'URGENT — ' else '' end) || 'PPIC: ' || coalesce(p_category, 'Please check') || coalesce(' — ' || p_label, ''), 200);
  txt := (case when p_urgent then '🔴 URGENT' || E'\n' else '' end) || '🗼 PPIC called your attention' || coalesce(' — ' || p_label, '') || E'\n'
      || coalesce(p_category, '') || E'\n\n' || btrim(p_note) || E'\n\n'
      || 'Open HATID and answer “Seen — I’ll fix it” or “Not my error”:' || E'\n' || 'https://rotaligatos.github.io/modcraft-app/hatid.html'
      || E'\n\n— ' || coalesce(me.name, me.email) || ' (PPIC)';
  for s in select * from job_staff where id = any(p_to) and active loop
    v_sent := jsonb_build_object('bell', true);
    insert into ppic_flags (grp, created_by, created_name, company, kind, so_no, ref_order, ref_visit, ref_job, label, category, note, urgent, issue_key, to_id, to_name)
    values (g, me.id, coalesce(me.name, me.email), p_company, coalesce(p_kind, 'other'), p_so, p_order, p_visit, p_job, p_label, coalesce(p_category, 'Please check'),
            btrim(p_note), coalesce(p_urgent, false), p_issue, s.id, coalesce(nullif(btrim(s.name), ''), s.email))
    returning * into f;
    insert into job_notifications (user_id, kind, title, body, ref_type, ref_id)
    values (s.id, 'ppic_flag', (case when p_urgent then '🔴 ' else '🗼 ' end) || 'PPIC: ' || coalesce(p_category, 'Please check') || coalesce(' — ' || p_label, ''), left(btrim(p_note), 300), 'ppic', f.id);
    if coalesce(p_email, true) and coalesce(btrim(s.email), '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      insert into job_outbox (company, ref_date, kind, channel, recipient, recipient_label, subject, body, created_by, created_by_name, to_role)
      values (p_company, (now() at time zone 'Asia/Manila')::date, 'manual', 'email', lower(btrim(s.email)), coalesce(nullif(btrim(s.name), ''), s.email), subj, txt, me.id, coalesce(me.name, me.email), 'other');
      v_sent := v_sent || '{"email":true}';
    end if;
    ph := nullif(regexp_replace(coalesce(p_sms->>(s.id::text), ''), '[^0-9+]', '', 'g'), '');
    if ph is not null then
      if ph !~ '^(\+?63|0)9\d{9}$' then raise exception 'Mobile number for % looks wrong: %', coalesce(s.name, s.email), p_sms->>(s.id::text); end if;
      update job_staff set mobile = ph where id = s.id and mobile is distinct from ph;
      insert into job_outbox (company, ref_date, kind, channel, recipient, recipient_label, subject, body, created_by, created_by_name, to_role)
      values (p_company, (now() at time zone 'Asia/Manila')::date, 'manual', 'sms', ph, coalesce(nullif(btrim(s.name), ''), s.email), subj,
              left((case when p_urgent then 'URGENT ' else '' end) || 'PPIC: ' || coalesce(p_label || ' — ', '') || btrim(p_note) || ' Answer in HATID.', 600), me.id, coalesce(me.name, me.email), 'other');
      v_sent := v_sent || '{"sms":true}';
    end if;
    update ppic_flags set sent = v_sent where id = f.id;
    names := concat_ws(', ', names, coalesce(nullif(btrim(s.name), ''), s.email));
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'None of those people is active in HATID.'; end if;
  if coalesce(p_chat, false) then
    select * into ch from job_notify_channel where channel = 'ppic';
    if ch.chat_webhook is not null then
      insert into job_outbox (company, ref_date, kind, channel, recipient, recipient_label, subject, body, created_by, created_by_name, to_role)
      values (p_company, (now() at time zone 'Asia/Manila')::date, 'manual', 'chat', ch.chat_webhook, ch.label, subj, txt || E'\nFor: ' || names, me.id, coalesce(me.name, me.email), 'other');
      update ppic_flags x set sent = coalesce(x.sent, '{}'::jsonb) || '{"chat":true}' where x.grp = g;
    end if;
  end if;
  if p_order is not null or p_visit is not null then
    perform pk_log(p_order, p_visit, 'ppic_flag', 'PPIC called the attention of ' || names || ': ' || coalesce(p_category, '') || ' — ' || btrim(p_note));
  end if;
  if p_job is not null then
    insert into job_events (job_id, event_type, notes, created_by, actor_name, actor_role)
    values (p_job, 'note', '🗼 PPIC called the attention of ' || names || ': ' || coalesce(p_category, '') || ' — ' || btrim(p_note), me.id, coalesce(me.name, me.email), me.role);
  end if;
  perform job_outbox_kick();
  return n;
end $$;

-- What the signed-in person must answer (and their recent flags)
create or replace function public.ppic_mine() returns setof ppic_flags language sql stable security definer set search_path to 'public' as $$
  select * from ppic_flags where to_id = auth.uid() and (status = 'open' or created_at > now() - interval '14 days') order by created_at desc limit 50;
$$;

create or replace function public.ppic_reply(p_id uuid, p_status text, p_reply text) returns ppic_flags
 language plpgsql security definer set search_path to 'public' as $$
declare f ppic_flags; me job_staff;
begin
  select * into me from job_staff where id = auth.uid();
  select * into f from ppic_flags where id = p_id for update;
  if f.id is null or f.to_id <> auth.uid() then raise exception 'This flag is not for you.'; end if;
  if f.status = 'resolved' then raise exception 'PPIC already closed this.'; end if;
  if p_status not in ('seen','disputed') then raise exception 'bad answer'; end if;
  if p_status = 'disputed' and nullif(btrim(coalesce(p_reply, '')), '') is null then raise exception 'Say why it is not your error.'; end if;
  update ppic_flags set status = p_status, reply = nullif(btrim(coalesce(p_reply, '')), ''), replied_at = now() where id = f.id returning * into f;
  if f.created_by is not null then
    insert into job_notifications (user_id, kind, title, body, ref_type, ref_id)
    values (f.created_by, 'ppic_reply', (case when p_status = 'seen' then '✓ ' else '✋ ' end) || coalesce(me.name, me.email) || (case when p_status = 'seen' then ' saw your flag' else ' says it is not their error' end)
            || coalesce(' — ' || f.label, ''), coalesce(f.reply, f.category), 'ppic', f.id);
  end if;
  if f.ref_order is not null or f.ref_visit is not null then
    perform pk_log(f.ref_order, f.ref_visit, 'ppic_reply', coalesce(me.name, me.email) || (case when p_status = 'seen' then ': seen — will fix' else ': not my error' end) || coalesce(' — ' || f.reply, ''));
  end if;
  return f;
end $$;

create or replace function public.ppic_resolve(p_grp uuid, p_note text) returns integer
 language plpgsql security definer set search_path to 'public' as $$
declare me job_staff; n int;
begin
  if not ppic_can() then raise exception 'Only PPIC or the Supply Chain Manager can close a flag.'; end if;
  select * into me from job_staff where id = auth.uid();
  update ppic_flags set status = 'resolved', resolved_at = now(), resolved_name = coalesce(me.name, me.email), resolve_note = nullif(btrim(coalesce(p_note, '')), '')
   where grp = p_grp and status <> 'resolved';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.ppic_list(p_since date) returns setof ppic_flags language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not ppic_can() then raise exception 'Only PPIC or the Supply Chain Manager can see this.'; end if;
  return query select * from ppic_flags where created_at >= coalesce(p_since, current_date - 30) or status in ('open','seen','disputed') order by created_at desc limit 500;
end $$;

create or replace function public.ppic_info() returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not ppic_can() then return jsonb_build_object('can', false); end if;
  return jsonb_build_object('can', true, 'chat', exists (select 1 from job_notify_channel where channel = 'ppic' and chat_webhook is not null));
end $$;

revoke execute on function public.ppic_info(), public.ppic_can(), public.ppic_staff(), public.ppic_flag(text,text,text,uuid,uuid,uuid,text,text,text,uuid[],boolean,boolean,jsonb,boolean,text),
  public.ppic_mine(), public.ppic_reply(uuid,text,text), public.ppic_resolve(uuid,text), public.ppic_list(date) from public, anon;
grant execute on function public.ppic_info(), public.ppic_can(), public.ppic_staff(), public.ppic_flag(text,text,text,uuid,uuid,uuid,text,text,text,uuid[],boolean,boolean,jsonb,boolean,text),
  public.ppic_mine(), public.ppic_reply(uuid,text,text), public.ppic_resolve(uuid,text), public.ppic_list(date) to authenticated;
