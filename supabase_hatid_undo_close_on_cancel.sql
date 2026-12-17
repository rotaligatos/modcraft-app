-- HATID: a cancelled queue number or delivery closes its waiting undo/correction request (2026-12-17, P1-004 case:
-- cancelled 2 minutes after the undo was asked, so the approver got "Only a pick-up that has moved past waiting
-- (and is not cancelled) can be undone").
create or replace function ticket_undo_close_on_cancel() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update ticket_undo_requests set status = 'withdrawn', decided_at = now(), decided_name = 'HATID',
           decide_note = 'Closed: the ' || case when tg_table_name = 'jobs' then 'delivery' else 'queue number' end || ' was cancelled.'
     where status = 'pending' and (case when tg_table_name = 'jobs' then job_id else visit_id end) = new.id;
  end if;
  return new;
end $$;
create trigger pk_visits_undo_close after update of status on pk_visits for each row execute function ticket_undo_close_on_cancel();
create trigger jobs_undo_close after update of status on jobs for each row execute function ticket_undo_close_on_cancel();

update ticket_undo_requests r set status = 'withdrawn', decided_at = now(), decided_name = 'HATID',
       decide_note = 'Closed: the queue number was cancelled.'
  from pk_visits v where v.id = r.visit_id and r.status = 'pending' and v.status = 'cancelled';
