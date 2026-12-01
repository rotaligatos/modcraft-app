-- HATID: which signatures a pool's delivery schedule needs (Rommel 2026-12-01).
-- CWLI logistics is 3 people (Hannah prepares, Michael approves), so its schedule goes
-- prepare -> approve. MSSI-WCLI keeps prepare -> review -> confirm -> approve.
-- Applied to the Social-Content-Manager project (nssviuuagtlvxjvvvagt).

alter table logistics_pools add column if not exists schedule_steps text[] not null default array['review','confirm','approve'];
alter table logistics_pools drop constraint if exists logistics_pools_schedule_steps_ok;
alter table logistics_pools add constraint logistics_pools_schedule_steps_ok
  check (schedule_steps <@ array['review','confirm','approve'] and 'approve' = any(schedule_steps));
update logistics_pools set schedule_steps = array['approve'] where name = 'CWLI';

-- status a schedule moves to after step p_after ('prepare' | 'review' | 'confirm') in this pool
create or replace function job_sched_status_after(p_pool uuid, p_after text) returns text
language sql stable security definer set search_path to 'public' as $$
  select case coalesce((select u.s from logistics_pools pl, unnest(array['review','confirm','approve']) with ordinality u(s, n)
                         where pl.id = p_pool and u.s = any(pl.schedule_steps)
                           and u.n > case p_after when 'prepare' then 0 when 'review' then 1 when 'confirm' then 2 else 3 end
                         order by u.n limit 1), 'approve')
    when 'review' then 'for_review' when 'confirm' then 'for_confirmation' else 'for_approval' end $$;

create or replace function job_sched_step_of(p_status text) returns text
language sql immutable as $$
  select case p_status when 'for_review' then 'review' when 'for_confirmation' then 'confirm' when 'for_approval' then 'approve' end $$;

-- job_schedule_action: follow the pool's steps (four exact text swaps; fails if any is not found)
do $do$
declare d text := pg_get_functiondef('public.job_schedule_action'::regproc::oid); o text;
  sw text[][] := array[
    array[$a$status = case when change_mode then 'for_change_approval' else 'for_review' end,$a$,
          $a$status = case when change_mode then 'for_change_approval' else job_sched_status_after(p_pool, 'prepare') end,$a$],
    array[$a$nxt_step := case when s.change_mode then 'change' else 'review' end;$a$,
          $a$nxt_step := case when s.change_mode then 'change' else job_sched_step_of(s.status) end;$a$],
    array[$a$update delivery_schedules set status = case p_action when 'review' then 'for_confirmation' when 'confirm' then 'for_approval' else 'approved' end,$a$,
          $a$update delivery_schedules set status = case when p_action = 'approve' then 'approved' else job_sched_status_after(p_pool, p_action) end,$a$],
    array[$a$nxt_step := case p_action when 'review' then 'confirm' when 'confirm' then 'approve' end;$a$,
          $a$nxt_step := case when p_action <> 'approve' then job_sched_step_of(s.status) end;$a$]];
  i int;
begin
  for i in 1 .. array_length(sw, 1) loop
    o := d; d := replace(d, sw[i][1], sw[i][2]);
    if d = o then raise exception 'job_schedule_action: text % not found', i; end if;
  end loop;
  execute d;
end $do$;
