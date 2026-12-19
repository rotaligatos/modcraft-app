-- Quotation attachments (2026-12-19). The FILES live in Google Drive, in the quotation's own folder
-- (Modcraft Quotations/<serial>/Attachments). This table keeps only a small record of each one, so
-- Supabase stores almost nothing and serves no file data.
--   serial          the quotation's base serial (options and revisions share one set)
--   drive_id        the Google Drive file id; the link is https://drive.google.com/file/d/<id>/view
--   for_production  goes with the Job Order to KEYSTONE and PMES
-- Rules (Rommel): anyone on Modcraft may add; the person who added a file may remove it the same day
-- (Philippine date), after that only an Admin; a removed file is kept and only an Admin restores it.
-- Nothing is ever deleted.

create table if not exists public.quotation_files (
  id              uuid primary key default gen_random_uuid(),
  serial          text not null,
  drive_id        text not null,
  name            text not null,
  label           text not null default '',
  mime            text not null default '',
  size            bigint not null default 0,
  for_production  boolean not null default false,
  added_by        text not null,
  added_by_name   text not null default '',
  added_at        timestamptz not null default now(),
  removed_at      timestamptz,
  removed_by      text,
  removed_reason  text,
  updated_at      timestamptz not null default now()
);
create index if not exists quotation_files_serial on public.quotation_files (serial);

alter table public.quotation_files enable row level security;
revoke all on public.quotation_files from anon;
grant select, insert, update on public.quotation_files to authenticated;

-- Read: every staff list (Modcraft, PMES, KEYSTONE ...). Clients signing in to the website never.
create policy "quotation files read" on public.quotation_files for select to authenticated
  using (app_is_internal());
-- Add: Modcraft users only, as themselves.
create policy "quotation files add" on public.quotation_files for insert to authenticated
  with check (app_current_role() is not null and lower(btrim(added_by)) = app_current_email() and removed_at is null);
-- Change: Modcraft users; the trigger below decides what may change.
create policy "quotation files change" on public.quotation_files for update to authenticated
  using (app_current_role() is not null) with check (app_current_role() is not null);
-- No delete policy: nothing is ever deleted.

create or replace function public.quotation_files_guard() returns trigger language plpgsql as $$
declare me text := app_current_email(); is_admin boolean := coalesce(app_current_role() = 'Admin', false);
begin
  if me is null or me = '' then new.updated_at := now(); return new; end if;   -- service role / maintenance
  if new.serial is distinct from old.serial or new.drive_id is distinct from old.drive_id
     or new.name is distinct from old.name or new.added_by is distinct from old.added_by
     or new.added_at is distinct from old.added_at or new.mime is distinct from old.mime
     or new.size is distinct from old.size then
    raise exception 'This file record cannot be changed, only its label, production tick or removal.';
  end if;
  if old.removed_at is null and new.removed_at is not null then
    if not (is_admin or (lower(btrim(old.added_by)) = me
                         and (old.added_at at time zone 'Asia/Manila')::date = app_today_ph())) then
      raise exception 'Only the person who added this file can remove it, on the day it was added. After that, ask an Admin.';
    end if;
    new.removed_by := me;
  elsif old.removed_at is not null and new.removed_at is null then
    if not is_admin then raise exception 'Only an Admin can restore a removed file.'; end if;
    new.removed_by := null; new.removed_reason := null;
  elsif old.removed_at is not null then
    raise exception 'This file was removed. An Admin can restore it first.';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists quotation_files_guard on public.quotation_files;
create trigger quotation_files_guard before update on public.quotation_files
  for each row execute function public.quotation_files_guard();
