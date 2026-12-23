-- HATID: number coding by city (Rommel 2026-12-23). Project nssviuuagtlvxjvvvagt, migration hatid_city_coding.
-- Before: only Metro Manila coding was known, and a one-city advisory was saved for every truck.
create table if not exists public.coding_areas (
  id text primary key check (id ~ '^[a-z0-9_]{2,30}$'),
  name text not null,
  match text[] not null default '{}',              -- words found in a HATID destination's name (lower case)
  digits jsonb not null default '{"1":"12","2":"34","3":"56","4":"78","5":"90"}',   -- weekday (1 = Mon) -> last plate digits
  windows jsonb not null default '[["07:00","19:00"]]',
  holidays text not null default 'off' check (holidays in ('off','on','confirm')),  -- off = no coding on holidays; on = still coded; confirm = the city announces it itself
  notes text, active boolean not null default true, sort_order int not null default 50,
  updated_by uuid, updated_at timestamptz not null default now());
alter table public.coding_areas enable row level security;
revoke all on public.coding_areas from anon, authenticated;
grant select, insert, update on public.coding_areas to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'coding_areas') then
    create policy coding_areas_read on public.coding_areas for select to authenticated using (job_is_active_staff());
    create policy coding_areas_add on public.coding_areas for insert to authenticated with check (job_settings_editor());
    create policy coding_areas_edit on public.coding_areas for update to authenticated using (job_settings_editor()) with check (job_settings_editor());
  end if; end $$;
insert into public.coding_areas (id, name, match, windows, holidays, notes, sort_order) values
  ('mm', 'Metro Manila (MMDA)', '{}', '[["07:00","10:00"],["17:00","20:00"]]', 'off', 'Applies to every truck of a pool that checks Metro Manila coding, wherever it delivers.', 1),
  ('makati', 'Makati City', '{makati}', '[["07:00","19:00"]]', 'confirm', 'No window hours. Makati announces its own suspensions.', 2),
  ('baguio', 'Baguio City', '{baguio}', '[["07:00","19:00"]]', 'on', 'Main roads of the central business district. Stays in force on holidays unless the city suspends it.', 3)
on conflict (id) do nothing;

alter table public.job_calendar add column if not exists area text references public.coding_areas(id);
alter table public.job_coding_notices add column if not exists area text references public.coding_areas(id);
alter table public.job_coding_notices add column if not exists place text;     -- a city named in the news that has no coding rule here
alter table public.job_coding_notices add column if not exists effect text not null default 'suspended' check (effect in ('suspended','continues'));

-- what is already on file: the one Makati day belongs to Makati, the rest are MMDA's
update public.job_calendar set area = 'makati', name = 'Makati City: number coding suspended' where kind = 'coding_suspension' and area is null and source_url ilike '%makati%';
update public.job_calendar set area = 'mm' where kind = 'coding_suspension' and area is null and name ilike 'mmda%';
update public.job_coding_notices set area = case when title ilike '%baguio%' then 'baguio' when title ilike '%makati%' then 'makati' else 'mm' end where area is null and place is null;
update public.job_coding_notices set effect = 'continues' where title ~* '^no suspension';

-- a truck is "coded" (leaves at 10) by Metro Manila's rule only; a one-city suspension must not lift it
do $$ declare d text; n text;
begin
  d := pg_get_functiondef('public.job_is_coded(uuid,date)'::regprocedure);
  n := replace(d, 'c.coding_suspended and c.suspension_scope = ''all''', 'c.coding_suspended and c.suspension_scope = ''all'' and (c.area is null or c.area = ''mm'')');
  if n = d then raise exception 'job_is_coded not patched'; end if; execute n;
  -- a one-city holiday does not make every delivery a special trip
  d := pg_get_functiondef('public.job_set_derived()'::regprocedure);
  n := replace(d, 'c.kind = ''holiday'' and c.day', 'c.kind = ''holiday'' and c.area is null and c.day');
  if n = d then raise exception 'job_set_derived not patched'; end if; execute n;
end $$;

-- Apply (or note) an advisory once, for everyone. Two people tapping at the same time: the second is told who did it.
create or replace function public.coding_notice_handle(p_notice uuid, p_action text, p_area text default null, p_days date[] default null, p_scope text default 'all', p_name text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare n job_coding_notices; v_who text; a coding_areas; v_added int := 0;
begin
  if not job_is_office() then raise exception 'Only dispatch, supervisors and managers can apply a coding advisory.'; end if;
  if p_action not in ('apply','note','dismiss') then raise exception 'Unknown action.'; end if;
  select * into n from job_coding_notices where id = p_notice for update;
  if n.id is null then raise exception 'Advisory not found.'; end if;
  if n.status <> 'new' then
    select name into v_who from job_staff where id = n.handled_by;
    return jsonb_build_object('ok', false, 'already', true, 'status', n.status, 'by', coalesce(v_who, 'someone else'));
  end if;
  if p_action = 'apply' then
    select * into a from coding_areas where id = p_area and active;
    if a.id is null then raise exception 'Choose the city.'; end if;
    if coalesce(array_length(p_days, 1), 0) = 0 then raise exception 'Choose at least one date.'; end if;
    if p_scope not in ('all','am','pm','none') then raise exception 'Choose what happens to coding that day.'; end if;
    insert into job_calendar (day, kind, name, area, coding_suspended, suspension_scope, source, source_url, created_by)
    select distinct d, 'coding_suspension', coalesce(nullif(btrim(p_name), ''), a.name || ': number coding ' || case when p_scope = 'none' then 'still in force' else 'suspended' end),
           a.id, p_scope <> 'none', case when p_scope = 'none' then 'all' else p_scope end, n.source, n.url, auth.uid()
      from unnest(p_days) d
     where not exists (select 1 from job_calendar c where c.day = d and c.kind = 'coding_suspension' and c.area = a.id and c.coding_suspended = (p_scope <> 'none')
                        and (p_scope = 'none' or c.suspension_scope in ('all', p_scope)));
    get diagnostics v_added = row_count;
  end if;
  update job_coding_notices set status = case when p_action = 'dismiss' then 'dismissed' else 'applied' end, area = coalesce(a.id, area),
         handled_by = auth.uid(), handled_at = now() where id = n.id;
  return jsonb_build_object('ok', true, 'added', v_added);
end $fn$;
revoke all on function public.coding_notice_handle(uuid,text,text,date[],text,text) from public, anon;
grant execute on function public.coding_notice_handle(uuid,text,text,date[],text,text) to authenticated;
