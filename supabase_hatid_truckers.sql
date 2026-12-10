-- HATID: outside truckers (owners and their drivers) — records, sign-in and limits. 2026-12-10, HATID project.
-- Outside people get NO Supabase login: this project also holds other apps whose tables trust any signed-in user.
-- They sign in with a mobile number or email + 6-digit passcode through tk_login, get a session token, and can only
-- call the tk_* functions below. The tables themselves are closed to everyone (RLS on, no policies, no grants).
--   owner  → his own trucks, and for each delivery only the destination and status
--   driver → only his own drops today and tomorrow, with client name, address and contact number
-- ⚠ Never let an outside person into job_staff or auth.users. Any new tk_* function must start from tk_session().

create table if not exists public.truckers (
  id uuid primary key default gen_random_uuid(),
  pool_id uuid not null references public.logistics_pools(id),
  name text not null check (btrim(name) <> ''),
  contact_name text, notes text,
  active boolean not null default true,
  created_at timestamptz not null default now());
create unique index if not exists truckers_name_key on public.truckers (pool_id, lower(btrim(name)));

create table if not exists public.trucker_trucks (          -- whose truck it is (separate from the rate card)
  truck_id uuid primary key references public.trucks(id) on delete cascade,
  trucker_id uuid not null references public.truckers(id) on delete cascade);
create index if not exists trucker_trucks_trucker on public.trucker_trucks (trucker_id);

create table if not exists public.trucker_users (
  id uuid primary key default gen_random_uuid(),
  trucker_id uuid not null references public.truckers(id) on delete cascade,
  kind text not null check (kind in ('owner','driver')),
  name text not null check (btrim(name) <> ''),
  phone text unique, email text,
  pass_hash text not null, must_change boolean not null default true,
  active boolean not null default true,
  fails int not null default 0, locked_until timestamptz, last_login timestamptz,
  created_at timestamptz not null default now(),
  check (phone is not null or email is not null));
create unique index if not exists trucker_users_email_key on public.trucker_users (lower(email));
create index if not exists trucker_users_trucker on public.trucker_users (trucker_id);

create table if not exists public.trucker_sessions (
  token_hash text primary key,
  user_id uuid not null references public.trucker_users(id) on delete cascade,
  expires_at timestamptz not null, created_at timestamptz not null default now());
create index if not exists trucker_sessions_user on public.trucker_sessions (user_id);

create table if not exists public.trucker_log (
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  trucker_id uuid, user_id uuid, staff_id uuid, who text, action text not null, detail jsonb);

do $$ declare t text; begin
  foreach t in array array['truckers','trucker_trucks','trucker_users','trucker_sessions','trucker_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop; end $$;

-- 0917 123 4567 / 917… / +63 917… → 639171234567; anything else → null
create or replace function public.tk_phone(p text) returns text language sql immutable set search_path = public as $$
  select case when d ~ '^09[0-9]{9}$' then '63' || substr(d, 2) when d ~ '^9[0-9]{9}$' then '63' || d when d ~ '^639[0-9]{9}$' then d end
  from (select regexp_replace(coalesce(p,''), '[^0-9]', '', 'g') d) x $$;
create or replace function public.tk_hash(p text) returns text language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(coalesce(p,''), 'UTF8')), 'hex') $$;
create or replace function public.tk_new_pass() returns text language sql volatile set search_path = public, extensions as $$
  select lpad((('x' || encode(extensions.gen_random_bytes(6), 'hex'))::bit(48)::bigint % 1000000)::text, 6, '0') $$;

-- The person behind a token, or nothing. Switching off the person or the trucker ends access at once.
create or replace function public.tk_session(p_token text) returns public.trucker_users
language sql stable security definer set search_path = public as $$
  select u.* from trucker_sessions s join trucker_users u on u.id = s.user_id join truckers t on t.id = u.trucker_id
  where s.token_hash = tk_hash(p_token) and s.expires_at > now() and u.active and t.active $$;

-- Sign in. Always the same answer for an unknown person, a wrong passcode and a locked sign-in.
create or replace function public.tk_login(p_login text, p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions as $$
declare u trucker_users; v_tok text; v_ok boolean;
  bad jsonb := '{"ok":false,"error":"Wrong mobile number, email or passcode. After 5 wrong tries, wait 15 minutes."}';
begin
  select x.* into u from trucker_users x join truckers t on t.id = x.trucker_id
    where x.active and t.active and (x.phone = tk_phone(p_login) or lower(x.email) = lower(btrim(p_login))) limit 1 for update of x;
  if u.id is null then perform extensions.crypt(coalesce(p_pass,''), extensions.gen_salt('bf', 8)); return bad; end if;
  if u.locked_until > now() then return bad; end if;
  v_ok := coalesce(extensions.crypt(coalesce(p_pass,''), u.pass_hash) = u.pass_hash, false);
  if not v_ok then
    update trucker_users set fails = case when fails + 1 >= 5 then 0 else fails + 1 end,
      locked_until = case when fails + 1 >= 5 then now() + interval '15 minutes' end where id = u.id;
    if u.fails + 1 >= 5 then insert into trucker_log (trucker_id, user_id, who, action) values (u.trucker_id, u.id, u.name, 'locked'); end if;
    return bad;
  end if;
  v_tok := encode(extensions.gen_random_bytes(32), 'hex');
  delete from trucker_sessions where user_id = u.id and expires_at < now();
  insert into trucker_sessions (token_hash, user_id, expires_at) values (tk_hash(v_tok), u.id, now() + interval '30 days');
  update trucker_users set fails = 0, locked_until = null, last_login = now() where id = u.id;
  insert into trucker_log (trucker_id, user_id, who, action) values (u.trucker_id, u.id, u.name, 'signed_in');
  return jsonb_build_object('ok', true, 'token', v_tok, 'must_change', u.must_change);
end $$;

create or replace function public.tk_logout(p_token text) returns void
language sql volatile security definer set search_path = public as $$
  delete from trucker_sessions where token_hash = tk_hash(p_token) $$;

create or replace function public.tk_set_pass(p_token text, p_old text, p_new text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions as $$
declare u trucker_users;
begin
  u := tk_session(p_token);
  if u.id is null then return '{"ok":false,"signed_out":true}'; end if;
  perform 1 from trucker_users where id = u.id for update;
  select * into u from trucker_users where id = u.id;
  if u.locked_until > now() then return '{"ok":false,"error":"Too many wrong tries. Wait 15 minutes."}'; end if;
  if extensions.crypt(coalesce(p_old,''), u.pass_hash) <> u.pass_hash then
    update trucker_users set fails = case when fails + 1 >= 5 then 0 else fails + 1 end,
      locked_until = case when fails + 1 >= 5 then now() + interval '15 minutes' end where id = u.id;
    return '{"ok":false,"error":"The current passcode is wrong."}';
  end if;
  if coalesce(p_new,'') !~ '^[0-9]{6}$' then return '{"ok":false,"error":"The new passcode must be 6 digits."}'; end if;
  if p_new = p_old then return '{"ok":false,"error":"Choose a passcode different from the current one."}'; end if;
  if p_new ~ '^([0-9])\1{5}$' or position(p_new in '0123456789012') > 0 or position(p_new in '9876543210987') > 0 then
    return '{"ok":false,"error":"That passcode is too easy to guess. Choose another."}'; end if;
  update trucker_users set pass_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 8)), must_change = false, fails = 0 where id = u.id;
  delete from trucker_sessions where user_id = u.id and token_hash <> tk_hash(p_token);
  insert into trucker_log (trucker_id, user_id, who, action) values (u.trucker_id, u.id, u.name, 'changed_passcode');
  return '{"ok":true}';
end $$;

-- What an outside person sees. Nothing until he has replaced the passcode the office gave him.
create or replace function public.tk_home(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u trucker_users; v_day date := (now() at time zone 'Asia/Manila')::date; v_trucks jsonb := '[]'; v_drops jsonb;
begin
  u := tk_session(p_token);
  if u.id is null then return '{"ok":false,"signed_out":true}'; end if;
  if u.must_change then return jsonb_build_object('ok', true, 'must_change', true, 'name', u.name); end if;
  if u.kind = 'owner' then
    select coalesce(jsonb_agg(jsonb_build_object('label', k.label, 'plate', k.plate_no,
        'driver', coalesce(c.driver, k.default_driver),
        'off', (select a.reason from truck_availability a where a.truck_id = k.id and v_day between a.date_from and a.date_to limit 1),
        'drops', (select coalesce(jsonb_agg(jsonb_build_object('day', j.scheduled_date, 'trip', j.trip_no, 'dest', d.name, 'status', j.status, 'outcome', j.delivery_outcome)
            order by j.scheduled_date, j.trip_no, j.drop_seq), '[]')
          from jobs j left join delivery_destinations d on d.id = j.destination_id
          where j.truck_id = k.id and j.scheduled_date between v_day and v_day + 1 and j.status in ('scheduled','dispatched','completed'))) order by k.label), '[]')
    into v_trucks from trucker_trucks tt join trucks k on k.id = tt.truck_id left join truck_crews c on c.truck_id = k.id and c.work_date = v_day
    where tt.trucker_id = u.trucker_id and k.removed_at is null;
  end if;
  -- His own drops: the crew of that truck that day is him (same mobile number, or same name), on his trucker's trucks only.
  select coalesce(jsonb_agg(jsonb_build_object('day', j.scheduled_date, 'truck', k.label, 'trip', j.trip_no, 'seq', j.drop_seq, 'so', j.quotation_serial,
      'client', j.client_name, 'address', j.address, 'contact', j.client_contact_name, 'phone', j.client_phone, 'dest', d.name, 'status', j.status, 'outcome', j.delivery_outcome)
      order by j.scheduled_date, j.trip_no, j.drop_seq), '[]') into v_drops
  from jobs j join trucker_trucks tt on tt.truck_id = j.truck_id and tt.trucker_id = u.trucker_id join trucks k on k.id = j.truck_id
    left join truck_crews c on c.truck_id = j.truck_id and c.work_date = j.scheduled_date
    left join delivery_destinations d on d.id = j.destination_id
  where j.scheduled_date between v_day and v_day + 1 and j.status in ('scheduled','dispatched','completed')
    and case when nullif(btrim(c.driver), '') is not null
      then lower(btrim(c.driver)) = lower(btrim(u.name)) or (u.phone is not null and tk_phone(c.contact_no) = u.phone)
      else lower(btrim(k.default_driver)) = lower(btrim(u.name)) or (u.phone is not null and tk_phone(k.contact_no) = u.phone) end;
  return jsonb_build_object('ok', true, 'name', u.name, 'kind', u.kind, 'trucker', (select name from truckers where id = u.trucker_id),
    'today', v_day, 'trucks', v_trucks, 'drops', v_drops);
end $$;

/* ---------- Office side: active admins and managers, for pools they cover ---------- */
create or replace function public.tk_can_manage(p_pool uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(job_settings_editor() and job_can_access_pool(p_pool, true), false) $$;

create or replace function public.tk_admin_list() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'pool_id', t.pool_id, 'name', t.name, 'contact_name', t.contact_name, 'notes', t.notes, 'active', t.active,
    'trucks', (select coalesce(jsonb_agg(truck_id), '[]') from trucker_trucks where trucker_id = t.id),
    'users', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'kind', u.kind, 'name', u.name, 'phone', u.phone, 'email', u.email, 'active', u.active,
        'must_change', u.must_change, 'last_login', u.last_login, 'locked', coalesce(u.locked_until > now(), false)) order by u.kind desc, u.name), '[]')
      from trucker_users u where u.trucker_id = t.id)) order by t.name), '[]')
  from truckers t where tk_can_manage(t.pool_id) $$;

-- Add or edit a trucker and say which trucks are his.
create or replace function public.tk_admin_save(p_id uuid, p_pool uuid, p_name text, p_contact text, p_notes text, p_active boolean, p_trucks uuid[]) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid := p_id; v_pool uuid := p_pool; v_trucks uuid[] := coalesce(p_trucks, '{}');
begin
  if v_id is not null then select pool_id into v_pool from truckers where id = v_id; end if;
  if v_pool is null or not tk_can_manage(v_pool) then raise exception 'Only an admin or manager can set up truckers.'; end if;
  if nullif(btrim(p_name), '') is null then raise exception 'Type the trucker''s name.'; end if;
  if exists (select 1 from truckers where pool_id = v_pool and lower(btrim(name)) = lower(btrim(p_name)) and id is distinct from v_id) then raise exception 'There is already a trucker with that name.'; end if;
  if exists (select 1 from unnest(v_trucks) x left join trucks k on k.id = x where k.pool_id is distinct from v_pool) then raise exception 'One of the trucks belongs to another pool.'; end if;
  if exists (select 1 from trucker_trucks where truck_id = any(v_trucks) and trucker_id is distinct from v_id) then raise exception 'One of the trucks is already under another trucker.'; end if;
  if v_id is null then insert into truckers (pool_id, name, contact_name, notes, active) values (v_pool, btrim(p_name), nullif(btrim(p_contact),''), nullif(btrim(p_notes),''), coalesce(p_active, true)) returning id into v_id;
  else update truckers set name = btrim(p_name), contact_name = nullif(btrim(p_contact),''), notes = nullif(btrim(p_notes),''), active = coalesce(p_active, true) where id = v_id; end if;
  delete from trucker_trucks where trucker_id = v_id and truck_id <> all(v_trucks);
  insert into trucker_trucks (truck_id, trucker_id) select distinct x, v_id from unnest(v_trucks) x on conflict (truck_id) do nothing;
  if not coalesce(p_active, true) then delete from trucker_sessions s using trucker_users u where u.id = s.user_id and u.trucker_id = v_id; end if;
  insert into trucker_log (trucker_id, staff_id, who, action, detail) select v_id, auth.uid(), (select name from job_staff where id = auth.uid()), case when p_id is null then 'added' else 'edited' end,
    jsonb_build_object('name', p_name, 'active', p_active, 'trucks', v_trucks);
  return v_id;
end $$;

-- Add or edit a sign-in. A new one comes back with its temporary passcode, shown once.
create or replace function public.tk_admin_user(p_id uuid, p_trucker uuid, p_kind text, p_name text, p_phone text, p_email text, p_active boolean) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions as $$
declare v_id uuid := p_id; v_tr uuid := p_trucker; v_phone text := tk_phone(p_phone); v_email text := nullif(lower(btrim(p_email)), ''); v_pass text;
begin
  if v_id is not null then select trucker_id into v_tr from trucker_users where id = v_id; end if;
  if not coalesce((select tk_can_manage(pool_id) from truckers where id = v_tr), false) then raise exception 'Only an admin or manager can set up truckers.'; end if;
  if p_kind is null or p_kind not in ('owner','driver') then raise exception 'Choose owner or driver.'; end if;
  if nullif(btrim(p_name), '') is null then raise exception 'Type the person''s name.'; end if;
  if nullif(btrim(p_phone), '') is not null and v_phone is null then raise exception 'That mobile number does not look right. Use 09XX XXX XXXX.'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email does not look right.'; end if;
  if v_phone is null and v_email is null then raise exception 'Give a mobile number or an email to sign in with.'; end if;
  if exists (select 1 from trucker_users where phone = v_phone and id is distinct from v_id) then raise exception 'That mobile number already has a sign-in.'; end if;
  if exists (select 1 from trucker_users where lower(email) = v_email and id is distinct from v_id) then raise exception 'That email already has a sign-in.'; end if;
  if v_id is null then
    v_pass := tk_new_pass();
    insert into trucker_users (trucker_id, kind, name, phone, email, active, pass_hash) values (v_tr, p_kind, btrim(p_name), v_phone, v_email, coalesce(p_active, true), extensions.crypt(v_pass, extensions.gen_salt('bf', 8))) returning id into v_id;
  else update trucker_users set kind = p_kind, name = btrim(p_name), phone = v_phone, email = v_email, active = coalesce(p_active, true) where id = v_id; end if;
  if not coalesce(p_active, true) then delete from trucker_sessions where user_id = v_id; end if;
  insert into trucker_log (trucker_id, user_id, staff_id, who, action, detail) select v_tr, v_id, auth.uid(), (select name from job_staff where id = auth.uid()),
    case when p_id is null then 'user_added' else 'user_edited' end, jsonb_build_object('name', p_name, 'kind', p_kind, 'active', p_active);
  return jsonb_build_object('id', v_id, 'passcode', v_pass);
end $$;

-- New temporary passcode; signs him out everywhere and lifts a lock.
create or replace function public.tk_admin_reset(p_user uuid) returns text
language plpgsql volatile security definer set search_path = public, extensions as $$
declare v_tr uuid; v_pass text := tk_new_pass();
begin
  select trucker_id into v_tr from trucker_users where id = p_user;
  if not coalesce((select tk_can_manage(pool_id) from truckers where id = v_tr), false) then raise exception 'Only an admin or manager can set up truckers.'; end if;
  update trucker_users set pass_hash = extensions.crypt(v_pass, extensions.gen_salt('bf', 8)), must_change = true, fails = 0, locked_until = null where id = p_user;
  delete from trucker_sessions where user_id = p_user;
  insert into trucker_log (trucker_id, user_id, staff_id, who, action) select v_tr, p_user, auth.uid(), (select name from job_staff where id = auth.uid()), 'passcode_reset';
  return v_pass;
end $$;

-- New functions are open to everyone by default here, so close them first, then open only what each side needs.
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'tk\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f); end loop; end $$;
grant execute on function public.tk_login(text,text), public.tk_logout(text), public.tk_set_pass(text,text,text), public.tk_home(text) to anon, authenticated;
grant execute on function public.tk_admin_list(), public.tk_admin_save(uuid,uuid,text,text,text,boolean,uuid[]), public.tk_admin_user(uuid,uuid,text,text,text,text,boolean), public.tk_admin_reset(uuid) to authenticated;
