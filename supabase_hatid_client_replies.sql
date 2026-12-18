-- HATID: client replies pop up for everyone except drivers (Rommel 2026-12-18). Project nssviuuagtlvxjvvvagt.
-- A reply stays "waiting" until someone answers the client, or marks it "no reply needed".
-- Office, viewer and pick-up staff of that company see it; drivers (role field) never do.
-- Pick-up clients have no delivery, so a text from their number is now linked to their pick-up order.

alter table job_inbox
  add column if not exists pk_order_id uuid references pk_orders(id) on delete set null,
  add column if not exists replied_at timestamptz,
  add column if not exists replied_by uuid,
  add column if not exists replied_by_name text,
  add column if not exists replied_how text check (replied_how in ('reply','none')),
  add column if not exists seen_by uuid[] not null default '{}';
create index if not exists job_inbox_waiting_idx on job_inbox (received_at desc) where replied_at is null;

-- From the client's side: the client's own number/email, or someone else writing about a known delivery.
create or replace function job_inbox_from_client(p_role text, p_job uuid, p_pk uuid) returns boolean
language sql immutable set search_path to 'public' as $$
  select p_role = 'client' or (p_role = 'other' and (p_job is not null or p_pk is not null));
$$;

-- Older replies: closed, so the first day does not start with weeks-old pop-ups
update job_inbox set replied_at = now(), replied_how = 'none', replied_by_name = 'HATID (before this was tracked)'
 where replied_at is null and received_at < now() - interval '1 day' and job_inbox_from_client(from_role, job_id, pk_order_id);

-- Pick-up staff may read what clients of their companies wrote (not agents' or unknown senders' messages)
alter policy inbox_read on job_inbox using (
  exists (select 1 from job_staff s where s.id = auth.uid() and s.active and s.role in ('admin','manager','dispatcher')
            and (s.companies is null or job_inbox.company is null or job_inbox.company = any(s.companies)))
  or (job_inbox.company is not null and job_inbox_from_client(job_inbox.from_role, job_inbox.job_id, job_inbox.pk_order_id) and job_my_company_ok(job_inbox.company)));

-- May the signed-in person see / answer this client message?
create or replace function job_inbox_can(p_id uuid) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from job_inbox i where i.id = p_id and i.company is not null
    and job_inbox_from_client(i.from_role, i.job_id, i.pk_order_id) and job_my_company_ok(i.company));
$$;

-- Replies still waiting that this person has not closed on their own screen (last 3 days)
create or replace function job_client_waiting() returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'job_id', i.job_id, 'pk_order_id', i.pk_order_id, 'company', i.company, 'channel', i.channel,
      'body', left(i.body, 400), 'at', i.received_at, 'client', coalesce(nullif(btrim(j.client_name), ''), nullif(btrim(p.client_name), ''), i.sender_label, i.sender),
      'so', coalesce((select string_agg(r->>'ref', ', ') from jsonb_array_elements(case when jsonb_typeof(j.doc_refs) = 'array' then j.doc_refs else '[]' end) r where coalesce(r->>'ref', '') <> ''), p.so_no, j.quotation_serial)
    ) order by i.received_at), '[]')
  from job_inbox i left join jobs j on j.id = i.job_id left join pk_orders p on p.id = i.pk_order_id
  where i.replied_at is null and i.received_at > now() - interval '3 days' and i.company is not null
    and job_inbox_from_client(i.from_role, i.job_id, i.pk_order_id) and job_my_company_ok(i.company) and not (auth.uid() = any(i.seen_by));
$$;

-- "Got it": closes the pop-up for this person only
create or replace function job_inbox_seen(p_ids uuid[]) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  update job_inbox i set seen_by = array_append(i.seen_by, auth.uid())
   where i.id = any(p_ids) and job_inbox_can(i.id) and not (auth.uid() = any(i.seen_by));
  get diagnostics n = row_count; return n;
end $$;

-- "No reply needed": closes it for everyone, with the name of who decided
create or replace function job_inbox_no_reply(p_ids uuid[]) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n int; who text;
begin
  select coalesce(name, email) into who from job_staff where id = auth.uid();
  update job_inbox i set replied_at = now(), replied_by = auth.uid(), replied_by_name = who, replied_how = 'none', read_at = coalesce(i.read_at, now()), read_by = coalesce(i.read_by, auth.uid())
   where i.id = any(p_ids) and i.replied_at is null and job_inbox_can(i.id);
  get diagnostics n = row_count; return n;
end $$;

-- The client's conversation around one reply (client messages only: nothing sent to agents, Chat or Drive)
create or replace function job_client_thread(p_inbox uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare i job_inbox;
begin
  if not job_inbox_can(p_inbox) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into i from job_inbox where id = p_inbox;
  return (select coalesce(jsonb_agg(q.m order by q.m->>'at'), '[]') from (
    select jsonb_build_object('dir', 'in', 'id', x.id, 'at', x.received_at, 'body', x.body, 'channel', x.channel, 'by', coalesce(x.sender_label, x.sender),
             'waiting', x.replied_at is null, 'replied_by', x.replied_by_name, 'how', x.replied_how) m
      from job_inbox x where x.received_at > now() - interval '60 days' and job_inbox_from_client(x.from_role, x.job_id, x.pk_order_id)
       and ((i.job_id is not null and x.job_id = i.job_id) or (i.pk_order_id is not null and x.pk_order_id = i.pk_order_id))
    union all
    select jsonb_build_object('dir', 'out', 'id', o.id, 'at', o.created_at, 'body', o.body, 'channel', o.channel, 'by', o.created_by_name, 'kind', o.kind, 'status', o.status) m
      from job_outbox o where o.created_at > now() - interval '60 days' and (o.kind like '%\_client' or (o.kind = 'manual' and o.to_role = 'client'))
       and ((i.job_id is not null and o.job_id = i.job_id) or (i.pk_order_id is not null and o.pk_order_id = i.pk_order_id))) q);
end $$;

-- Answer the client on the same number / email they wrote from
create or replace function job_client_reply(p_inbox uuid, p_body text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare me job_staff; i job_inbox; ns record; oid uuid;
begin
  if not job_inbox_can(p_inbox) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into me from job_staff where id = auth.uid(); select * into i from job_inbox where id = p_inbox; select * into ns from job_notify_settings where id;
  if coalesce(btrim(p_body), '') = '' then raise exception 'Write the message' using errcode = 'P0001'; end if;
  if length(p_body) > 1500 then raise exception 'Message is too long (1,500 characters max)' using errcode = 'P0001'; end if;
  if (i.channel = 'sms' and not ns.sms_enabled) or (i.channel = 'email' and not ns.email_enabled) then
    raise exception '% sending is not switched on', case when i.channel = 'sms' then 'SMS' else 'Email' end using errcode = 'P0001'; end if;
  insert into job_outbox (job_id, pk_order_id, company, ref_date, kind, channel, recipient, recipient_label, subject, body, created_by, created_by_name, to_role)
  values (i.job_id, i.pk_order_id, i.company, (now() at time zone 'Asia/Manila')::date, 'manual', i.channel, i.sender, coalesce(i.sender_label, i.sender),
    left(coalesce('Re: ' || nullif(regexp_replace(coalesce(i.subject, ''), '^\s*re:\s*', '', 'i'), ''), job_company_name(i.company) || ' Logistics'), 200),
    btrim(p_body), me.id, coalesce(me.name, me.email), 'client') returning id into oid;
  perform job_outbox_kick();
  return jsonb_build_object('id', oid);
end $$;

-- Any message a person sends to the client answers what that client is waiting on (the automatic status text does not)
create or replace function job_inbox_answered() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  update job_inbox i set replied_at = now(), replied_by = new.created_by, replied_by_name = new.created_by_name, replied_how = 'reply',
      read_at = coalesce(i.read_at, now()), read_by = coalesce(i.read_by, new.created_by)
   where i.replied_at is null and i.company is not distinct from new.company and job_inbox_from_client(i.from_role, i.job_id, i.pk_order_id)
     and (i.job_id = new.job_id or i.pk_order_id = new.pk_order_id
          or (i.channel = 'sms' and new.channel = 'sms' and length(i.sender) >= 10 and right(i.sender, 10) = right(regexp_replace(new.recipient, '\D', '', 'g'), 10)));
  return null;
end $$;
create or replace trigger job_outbox_answers_client after insert on job_outbox for each row
  when (new.kind = 'manual' and new.to_role = 'client' and new.created_by is not null) execute function job_inbox_answered();

revoke all on function job_inbox_can(uuid), job_client_waiting(), job_inbox_seen(uuid[]), job_inbox_no_reply(uuid[]), job_client_thread(uuid), job_client_reply(uuid, text), job_inbox_answered() from public, anon;
grant execute on function job_client_waiting(), job_inbox_seen(uuid[]), job_inbox_no_reply(uuid[]), job_client_thread(uuid), job_client_reply(uuid, text) to authenticated;

-- Incoming texts: no delivery and no agent on that number -> look for their pick-up order (last 60 days, newest first)
do $do$
declare d text := pg_get_functiondef('public.job_sms_event(jsonb)'::regprocedure);
  a text[] := array[
    'a_id uuid; a_name text; a_co text; ns record; rep jsonb;', 'a_id uuid; a_name text; a_co text; p_id uuid; ns record; rep jsonb;',
    E'    insert into job_inbox (job_id, company, channel,', E'    if j_id is null and a_id is null then\n      select po.id, po.company, po.client_name into p_id, j_co, j_who from pk_orders po\n       where po.status <> ''cancelled'' and right(regexp_replace(coalesce(po.client_phone, ''''), ''\\D'', '''', ''g''), 10) = tail and po.uploaded_at > now() - interval ''60 days''\n       order by po.pickup_date desc nulls last, po.uploaded_at desc limit 1;\n    end if;\n    insert into job_inbox (pk_order_id, job_id, company, channel,',
    'values (j_id, coalesce(j_co, a_co), ''sms''', 'values (p_id, j_id, coalesce(j_co, a_co), ''sms''',
    'case when j_id is not null then ''client'' when a_id is not null then ''agent''', 'case when j_id is not null or p_id is not null then ''client'' when a_id is not null then ''agent''',
    'case when j_id is not null then ''job'' else ''inbox'' end, j_id', 'case when j_id is not null then ''job'' when p_id is not null then ''pkmsg'' else ''inbox'' end, coalesce(j_id, p_id)',
    'elsif not exists (select 1 from job_outbox where kind = ''manual''', 'elsif p_id is null and not exists (select 1 from job_outbox where kind = ''manual'''];
begin
  if position('p_id uuid' in d) > 0 then return; end if;
  for k in 1..array_length(a, 1) by 2 loop
    if (length(d) - length(replace(d, a[k], ''))) / length(a[k]) <> 1 then raise exception 'job_sms_event: pattern % not found once', k; end if;
    d := replace(d, a[k], a[k + 1]);
  end loop;
  execute d;
end $do$;
