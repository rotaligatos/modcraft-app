-- HATID: positions per person + delegations (Rommel 2026-12-02)
-- One person can hold several positions, each for some companies (e.g. Michael: Admin · Logistics Manager ·
-- Warehouse Manager for CWLI only). job_staff.positions is the list; a trigger works out the older columns
-- every screen and database rule already uses (role, companies, pickup_roles, can_approve_undo) plus
-- duty_cos — the companies a duty applies to when narrower than the person's companies.
-- Anyone can hand one of their own positions to someone else (job_delegations) until switched off or an
-- end date; the delegate's columns are recomputed at once, and the cron below ends expired ones.
-- positions IS NULL = an older row: nothing is derived (kept so nothing breaks mid-rollout).

create table if not exists public.job_positions (
  key text primary key,
  label text not null,
  tier text not null check (tier in ('admin','manager','dispatcher','viewer','pickup','field')),
  duties text[] not null default '{}',
  costs boolean not null default false,       -- this position always sees costs
  delegable boolean not null default true,
  sort int not null default 0,
  hint text
);
alter table public.job_positions enable row level security;
drop policy if exists job_positions_read on public.job_positions;
create policy job_positions_read on public.job_positions for select using (true);
insert into public.job_positions (key, label, tier, duties, costs, delegable, sort, hint) values
  ('admin',         'Admin',                 'admin',      '{}',              true,  false, 1,  'Everything, including Settings'),
  ('log_manager',   'Logistics Manager',     'manager',    '{}',              true,  true,  2,  'Approves delivery plans and requests'),
  ('wh_manager',    'Warehouse Manager',     'manager',    '{wh_manager}',    true,  true,  3,  'Late tickets, undo approvals, warehouse requests'),
  ('manager',       'Manager (other)',       'manager',    '{}',              true,  true,  4,  'Everything except Settings'),
  ('supervisor',    'Logistics Supervisor',  'dispatcher', '{}',              true,  true,  5,  'Scheduler work + supervisor approvals; sees costs'),
  ('wh_supervisor', 'Warehouse Supervisor',  'dispatcher', '{warehouse}',     true,  true,  6,  'Confirms prepared items; office tools; sees costs'),
  ('scheduler',     'Scheduler',             'dispatcher', '{}',              false, true,  7,  'Tickets, Day planner, delivery schedules, trips'),
  ('load_checker',  'Load Checker',          'dispatcher', '{}',              false, true,  8,  'Checks each truck load against the approved schedule and locks it'),
  ('sales_support', 'Sales Support',         'pickup',     '{sales_support}', false, true,  9,  'Pick-up tickets and client arrival'),
  ('warehouse',     'Warehouse (outbound)',  'pickup',     '{warehouse}',     false, true,  10, 'Confirms prepared items for pick-ups and deliveries'),
  ('pk_logistics',  'Pick-up Logistics',     'pickup',     '{logistics}',     false, true,  11, 'Loads pick-ups and takes the photos'),
  ('driver',        'Driver',                'field',      '{}',              false, false, 12, 'My truck, checklist, deliveries'),
  ('view_only',     'View only',             'viewer',     '{}',              false, false, 13, 'Looks only, changes nothing')
on conflict (key) do update set label = excluded.label, tier = excluded.tier, duties = excluded.duties, costs = excluded.costs,
  delegable = excluded.delegable, sort = excluded.sort, hint = excluded.hint;

alter table public.job_staff add column if not exists positions jsonb;
alter table public.job_staff add column if not exists duty_cos jsonb;
-- the Command Center's own "Sees costs" tick, kept apart from costs that come with a position
alter table public.job_staff add column if not exists costs_own boolean;

create table if not exists public.job_delegations (
  id uuid primary key default gen_random_uuid(),
  from_id uuid not null references public.job_staff(id),
  to_id uuid not null references public.job_staff(id),
  position text not null references public.job_positions(key),
  companies text[],                     -- null = all the companies the position covers
  until timestamptz,                    -- null = until switched off
  note text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  ended_at timestamptz,
  ended_by uuid,
  ended_name text,
  check (from_id <> to_id)
);
create index if not exists job_delegations_to on public.job_delegations (to_id) where active;
create index if not exists job_delegations_from on public.job_delegations (from_id) where active;
alter table public.job_delegations enable row level security;   -- RPCs only

/* Positions → the columns every rule reads. Runs before the other job_staff triggers (alphabetical). */
create or replace function public.job_staff_apply_positions() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare
  v_all jsonb; e jsonb; p public.job_positions; v_rank int := 0; v_role text := null; v_c text[];
  v_cos text[] := '{}'; v_cos_all boolean := false; v_any boolean := false;
  v_duty jsonb := '{}'; v_costs boolean := false; d text; v_list text[]; v_dc jsonb := '{}'; k text;
  rk constant jsonb := '{"admin":6,"manager":5,"dispatcher":4,"viewer":3,"pickup":2,"field":1}';
begin
  if new.positions is null then return new; end if;
  if jsonb_typeof(new.positions) <> 'array' then raise exception 'positions must be a list'; end if;
  v_all := new.positions || coalesce((select jsonb_agg(jsonb_build_object('p', g.position, 'co', to_jsonb(g.companies), 'dg', true))
             from public.job_delegations g where g.to_id = new.id and g.active and (g.until is null or g.until > now())), '[]');
  for e in select * from jsonb_array_elements(v_all) loop
    select * into p from public.job_positions where key = e->>'p';
    if p.key is null then continue; end if;
    v_any := true;
    v_c := case when jsonb_typeof(e->'co') = 'array' and jsonb_array_length(e->'co') > 0
                then array(select jsonb_array_elements_text(e->'co')) end;
    if p.tier = 'admin' then v_c := null; end if;
    -- a delegated job never lifts someone above office-staff level (no Settings for a temporary cover)
    if e ? 'dg' and (rk->>p.tier)::int > 4 then p.tier := 'dispatcher'; end if;
    if (rk->>p.tier)::int > v_rank then v_rank := (rk->>p.tier)::int; v_role := p.tier; end if;
    if v_c is null then v_cos_all := true; else v_cos := v_cos || v_c; end if;
    if p.costs then v_costs := true; end if;
    foreach d in array p.duties loop
      if v_c is null or v_duty->d = '"all"'::jsonb then v_duty := v_duty || jsonb_build_object(d, 'all');
      else v_duty := v_duty || jsonb_build_object(d, coalesce(v_duty->d, '[]'::jsonb) || to_jsonb(v_c)); end if;
    end loop;
  end loop;
  if not v_any then
    -- nothing held and nothing delegated (e.g. temporary staff waiting for a delegation): sees nothing
    new.role := 'pickup'; new.pickup_roles := null; new.pickup_role := null; new.duty_cos := null; new.can_approve_undo := false;
    new.can_see_costs := coalesce(new.costs_own, false);
    return new;
  end if;
  new.role := v_role;
  new.companies := case when v_cos_all or v_role = 'admin' then null
                        else (select array_agg(distinct c order by c) from unnest(v_cos) c) end;
  new.company := case when new.companies is null then null else new.companies[1] end;
  select array_agg(x order by x) into v_list from jsonb_object_keys(v_duty) x;
  new.pickup_roles := v_list;
  if v_list is null then new.pickup_role := null;
  elsif new.pickup_role is null or not new.pickup_role = any(v_list) then
    new.pickup_role := (select r from unnest(array['sales_support','warehouse','wh_manager','logistics']) r where r = any(v_list) limit 1);
  end if;
  if v_role = 'field' then new.schedule_steps := '{}'; end if;
  -- duty companies only where narrower than the person's own companies
  for k in select * from jsonb_object_keys(v_duty) loop
    if v_duty->>k <> 'all' then
      v_c := (select array_agg(distinct x order by x) from jsonb_array_elements_text(v_duty->k) x);
      if new.companies is null or not (new.companies <@ v_c) then v_dc := v_dc || jsonb_build_object(k, to_jsonb(v_c)); end if;
    end if;
  end loop;
  new.duty_cos := nullif(v_dc, '{}'::jsonb);
  new.can_approve_undo := coalesce('wh_manager' = any(v_list), false);
  new.can_see_costs := coalesce(new.costs_own, false) or v_costs;
  return new;
end $$;
drop trigger if exists job_staff_apply_positions on public.job_staff;
create trigger job_staff_apply_positions before insert or update on public.job_staff
  for each row execute function public.job_staff_apply_positions();

/* Does this person hold this duty for this company (own position or delegation)? */
create or replace function public.job_duty_ok(s public.job_staff, p_duty text, p_company text) returns boolean
language sql stable set search_path to 'public' as $$
  select s.active and p_duty = any(coalesce(s.pickup_roles, '{}'))
     and (p_company is null or s.companies is null or p_company = any(s.companies))
     and (p_company is null or s.duty_cos is null or not (s.duty_cos ? p_duty) or (s.duty_cos->p_duty) ? p_company);
$$;

/* ---------- delegations ---------- */
create or replace function public.job_staff_refresh(p_id uuid) returns void
language sql security definer set search_path to 'public' as $$
  update public.job_staff set positions = positions where id = p_id and positions is not null;
$$;

create or replace function public.job_deleg_name(p_id uuid) returns text
language sql stable security definer set search_path to 'public' as $$
  select coalesce(nullif(btrim(name), ''), email) from public.job_staff where id = p_id;
$$;

create or replace function public.job_deleg_label(p_pos text, p_cos text[]) returns text
language sql stable security definer set search_path to 'public' as $$
  select coalesce((select label from public.job_positions where key = p_pos), p_pos)
         || case when p_cos is null then '' else ' (' || array_to_string(p_cos, ', ') || ')' end;
$$;

create or replace function public.job_deleg_info() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare me public.job_staff;
begin
  select * into me from public.job_staff where id = auth.uid() and active;
  if me.id is null then return null; end if;
  return jsonb_build_object(
    'is_admin', me.role = 'admin',
    'positions', (select coalesce(jsonb_agg(jsonb_build_object('p', e->>'p', 'co', e->'co', 'label', p.label, 'delegable', p.delegable) order by p.sort), '[]')
                    from jsonb_array_elements(coalesce(me.positions, '[]')) e join public.job_positions p on p.key = e->>'p'),
    'out', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'position', g.position, 'label', job_deleg_label(g.position, g.companies), 'companies', g.companies,
              'to', g.to_id, 'to_name', job_deleg_name(g.to_id), 'until', g.until, 'note', g.note, 'since', g.created_at) order by g.created_at desc), '[]')
            from public.job_delegations g where g.from_id = me.id and g.active and (g.until is null or g.until > now())),
    'in', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'position', g.position, 'label', job_deleg_label(g.position, g.companies), 'companies', g.companies,
              'from', g.from_id, 'from_name', job_deleg_name(g.from_id), 'until', g.until, 'note', g.note, 'since', g.created_at) order by g.created_at desc), '[]')
            from public.job_delegations g where g.to_id = me.id and g.active and (g.until is null or g.until > now())),
    'all', case when me.role = 'admin' then (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'label', job_deleg_label(g.position, g.companies),
              'from_name', job_deleg_name(g.from_id), 'to_name', job_deleg_name(g.to_id), 'until', g.until, 'since', g.created_at) order by g.created_at desc), '[]')
            from public.job_delegations g where g.active and (g.until is null or g.until > now())) end,
    'history', (select coalesce(jsonb_agg(h order by h->>'at' desc), '[]') from (
              select jsonb_build_object('label', job_deleg_label(g.position, g.companies), 'from_name', job_deleg_name(g.from_id), 'to_name', job_deleg_name(g.to_id),
                'at', coalesce(g.ended_at, g.until), 'ended_name', g.ended_name) h
              from public.job_delegations g where (g.from_id = me.id or g.to_id = me.id) and (not g.active or g.until <= now())
              order by coalesce(g.ended_at, g.until) desc limit 10) x),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', coalesce(nullif(btrim(s.name), ''), s.email), 'title', s.title,
                'companies', s.companies) order by coalesce(nullif(btrim(s.name), ''), s.email)), '[]')
               from public.job_staff s where s.active and s.id <> me.id and s.role <> 'field'));
end $$;

create or replace function public.job_deleg_set(p_position text, p_to uuid, p_companies text[] default null, p_until timestamptz default null, p_note text default null)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare me public.job_staff; t public.job_staff; p public.job_positions; mine jsonb; v_allowed text[]; v_cos text[]; v_id uuid; v_lbl text;
begin
  select * into me from public.job_staff where id = auth.uid() and active;
  if me.id is null then raise exception 'Sign in first.' using errcode = 'P0001'; end if;
  select * into p from public.job_positions where key = p_position;
  if p.key is null then raise exception 'Pick the job to hand over.' using errcode = 'P0001'; end if;
  if not p.delegable then raise exception '% can''t be handed over.', p.label using errcode = 'P0001'; end if;
  select e into mine from jsonb_array_elements(coalesce(me.positions, '[]')) e where e->>'p' = p_position limit 1;
  if mine is null then raise exception 'You can only hand over a job you hold yourself.' using errcode = 'P0001'; end if;
  v_allowed := case when jsonb_typeof(mine->'co') = 'array' and jsonb_array_length(mine->'co') > 0 then array(select jsonb_array_elements_text(mine->'co')) end;
  v_cos := (select array_agg(distinct c order by c) from unnest(p_companies) c where c is not null);
  if v_cos is not null and v_allowed is not null and not (v_cos <@ v_allowed) then
    raise exception 'You hold % only for %.', p.label, array_to_string(v_allowed, ', ') using errcode = 'P0001'; end if;
  v_cos := coalesce(v_cos, v_allowed);
  select * into t from public.job_staff where id = p_to and active;
  if t.id is null or t.id = me.id then raise exception 'Pick someone else.' using errcode = 'P0001'; end if;
  if t.positions is null then raise exception '% has an older HATID setup — ask an admin to save them in the Command Center first.', job_deleg_name(t.id) using errcode = 'P0001'; end if;
  if p_until is not null and p_until <= now() then raise exception 'The end date has already passed.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.job_delegations where from_id = me.id and to_id = t.id and position = p_position and active and (until is null or until > now())) then
    raise exception '% already covers this for you — switch that off first to change it.', job_deleg_name(t.id) using errcode = 'P0001'; end if;
  insert into public.job_delegations (from_id, to_id, position, companies, until, note, created_by)
    values (me.id, t.id, p_position, v_cos, p_until, nullif(btrim(p_note), ''), me.id) returning id into v_id;
  perform public.job_staff_refresh(t.id);
  v_lbl := job_deleg_label(p_position, v_cos);
  insert into public.job_notifications (user_id, kind, title, body, ref_type, ref_id)
    values (t.id, 'deleg', 'You now cover: ' || v_lbl,
            job_deleg_name(me.id) || ' handed this job to you' || coalesce(' until ' || to_char(p_until at time zone 'Asia/Manila', 'Mon DD, HH12:MI AM'), ' until they switch it off')
            || coalesce('. Note: ' || nullif(btrim(p_note), ''), '') || '. Reload HATID if the screens don''t show it yet.', 'deleg', v_id);
  return v_id;
end $$;

create or replace function public.job_deleg_end(p_id uuid) returns void
language plpgsql security definer set search_path to 'public' as $$
declare me public.job_staff; g public.job_delegations; v_lbl text;
begin
  select * into me from public.job_staff where id = auth.uid() and active;
  select * into g from public.job_delegations where id = p_id for update;
  if g.id is null or not g.active then raise exception 'Already switched off.' using errcode = 'P0001'; end if;
  if me.id is null or not (me.id in (g.from_id, g.to_id) or me.role = 'admin') then
    raise exception 'Only the two people involved or an admin can switch this off.' using errcode = 'P0001'; end if;
  update public.job_delegations set active = false, ended_at = now(), ended_by = me.id, ended_name = job_deleg_name(me.id) where id = p_id;
  perform public.job_staff_refresh(g.to_id);
  v_lbl := job_deleg_label(g.position, g.companies);
  insert into public.job_notifications (user_id, kind, title, body, ref_type, ref_id)
    select u, 'deleg', 'Cover ended: ' || v_lbl, job_deleg_name(g.to_id) || ' no longer covers this for ' || job_deleg_name(g.from_id) || ' (switched off by ' || job_deleg_name(me.id) || ').', 'deleg', g.id
      from unnest(array[g.from_id, g.to_id]) u where u <> me.id;
end $$;

create or replace function public.job_deleg_expire() returns int
language plpgsql security definer set search_path to 'public' as $$
declare g record; n int := 0;
begin
  for g in update public.job_delegations set active = false, ended_at = now(), ended_name = 'end date'
            where active and until is not null and until <= now() returning * loop
    perform public.job_staff_refresh(g.to_id);
    insert into public.job_notifications (user_id, kind, title, body, ref_type, ref_id)
      select u, 'deleg', 'Cover ended: ' || job_deleg_label(g.position, g.companies),
             job_deleg_name(g.to_id) || ' no longer covers this for ' || job_deleg_name(g.from_id) || ' — the end date was reached.', 'deleg', g.id
        from unnest(array[g.from_id, g.to_id]) u;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.job_deleg_expire() from public, anon, authenticated;
revoke all on function public.job_staff_refresh(uuid) from public, anon, authenticated;
grant execute on function public.job_deleg_info() to authenticated;
grant execute on function public.job_deleg_set(text, uuid, text[], timestamptz, text) to authenticated;
grant execute on function public.job_deleg_end(uuid) to authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'hatid-deleg-expire';
select cron.schedule('hatid-deleg-expire', '*/5 * * * *', $c$select public.job_deleg_expire()$c$);

/* ---------- existing rules: per-company duties ---------- */
-- Undo approvers: the warehouse manager for that company (or their delegate). Admins are no longer asked /
-- notified, but can still decide as an emergency override (ticket_undo_can) and pass a request on.
create or replace function public.ticket_undo_is_approver(p_user uuid, p_company text) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from job_staff s where s.id = p_user and s.active and s.can_approve_undo
    and (p_company is null or s.companies is null or p_company = any(s.companies))
    and (p_company is null or s.duty_cos is null or not (s.duty_cos ? 'wh_manager') or (s.duty_cos->'wh_manager') ? p_company));
$$;

do $do$
declare d text; n text;
begin
  -- ticket_undo_can: admin override first
  d := pg_get_functiondef('public.ticket_undo_can'::regproc);
  if position('s.role = ''admin'' and s.active) then' in d) = 0 then
    n := replace(d, 'when ticket_undo_is_approver(auth.uid(), p_company) then ''''',
      'when exists (select 1 from job_staff s where s.id = auth.uid() and s.role = ''admin'' and s.active) then ''''
    when ticket_undo_is_approver(auth.uid(), p_company) then ''''');
    if n = d then raise exception 'ticket_undo_can not patched'; end if;
    execute n;
  end if;

  -- admins may still pass a request on
  d := pg_get_functiondef('public.ticket_undo_forward'::regproc);
  n := replace(d, 'not ticket_undo_is_approver(me.id, r.company) then', '(not ticket_undo_is_approver(me.id, r.company) and me.role <> ''admin'') then');
  if n <> d then execute n; end if;
  d := pg_get_functiondef('public.ticket_undo_mine'::regproc);
  n := replace(d, '''can_forward'', x.status = ''pending'' and ticket_undo_is_approver(me.id, x.company),',
                  '''can_forward'', x.status = ''pending'' and (ticket_undo_is_approver(me.id, x.company) or me.role = ''admin''),');
  if n <> d then execute n; end if;

  -- pk_allow_late: the warehouse manager for that ticket's company (or delegate); admin override
  d := pg_get_functiondef('public.pk_allow_late'::regproc);
  n := replace(d, 'if not pk_can(array[''wh_manager'']) then raise exception ''Only the Warehouse Manager (or delegate) can allow a late ticket.''; end if;
  select * into o from pk_orders where id = p_order;',
  'select * into o from pk_orders where id = p_order;
  if not (me.role = ''admin'' or job_duty_ok(me, ''wh_manager'', o.company)) then raise exception ''Only the Warehouse Manager for % (or their delegate) can allow a late ticket.'', coalesce(o.company, ''this company''); end if;');
  if n = d and position('job_duty_ok(me' in d) = 0 then raise exception 'pk_allow_late not patched'; end if;
  if n <> d then execute n; end if;

  -- pk_notify: who is told follows the duty for that company
  d := pg_get_functiondef('public.pk_notify'::regproc);
  n := replace(d, 'and (s.pickup_roles && p_roles or (p_roles is null and (s.pickup_role is not null or s.role in (''admin'',''manager'')))
          or (''wh_manager'' = any(coalesce(s.pickup_roles, ''{}'')) and ''warehouse'' = any(p_roles)));',
  'and ((p_roles is null and (s.pickup_role is not null or s.role in (''admin'',''manager'')))
          or exists (select 1 from unnest(p_roles) r where job_duty_ok(s, r, p_company))
          or (''warehouse'' = any(p_roles) and job_duty_ok(s, ''wh_manager'', p_company)));');
  if n = d and position('job_duty_ok(s' in d) = 0 then raise exception 'pk_notify not patched'; end if;
  if n <> d then execute n; end if;

  -- delivery prep notices (new deliveries to prepare, loading problems): warehouse duty for that company
  d := pg_get_functiondef('public.job_ss_notify'::regproc);
  n := replace(d, 's.pickup_roles && array[''warehouse'',''wh_manager''] and (s.companies is null or r.company = any(s.companies))',
                  '(job_duty_ok(s, ''warehouse'', r.company) or job_duty_ok(s, ''wh_manager'', r.company))');
  if n = d and position('job_duty_ok(s' in d) = 0 then raise exception 'job_ss_notify not patched'; end if;
  if n <> d then execute n; end if;
  d := pg_get_functiondef('public.job_load_problem'::regproc);
  n := replace(d, 's.pickup_roles && array[''warehouse'',''wh_manager''] and (s.companies is null or j.company = any(s.companies))',
                  '(job_duty_ok(s, ''warehouse'', j.company) or job_duty_ok(s, ''wh_manager'', j.company))');
  if n = d and position('job_duty_ok(s' in d) = 0 then raise exception 'job_load_problem not patched'; end if;
  if n <> d then execute n; end if;
end $do$;
