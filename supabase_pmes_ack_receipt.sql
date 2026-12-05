-- Acknowledgement Receipt (FO-ADMN-07) for client-supplied materials (Rommel, 2026-12-05).
-- Content comes from the quotation's client-supplied list (pmes_client_materials, seeded at release).
-- The PMES material receiver or PPIC (staff) has the client sign it in the app, or prints it for a paper
-- signature. Each signing is its own receipt (a client may deliver in several trips) and keeps a copy of
-- the lines as they were received at that moment. Control numbers are temporary (AR-TMP-…) until the
-- paper booklet's series is confirmed.

create sequence if not exists public.pmes_ack_seq;

create table if not exists public.pmes_ack_receipts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.pmes_production_jobs(id) on delete cascade,
  control_no text not null,
  client_name text,
  signed_name text,               -- the client's representative who signed
  signature_path text,            -- pmes-receipts/ack/<job>/... ; null = printed for a paper signature
  lines jsonb not null default '[]'::jsonb,
  received_by text,               -- PMES person who received the materials
  received_by_email text,
  signed_at timestamptz not null default now()
);
alter table public.pmes_ack_receipts enable row level security;
drop policy if exists "pmes read ack receipts" on public.pmes_ack_receipts;
create policy "pmes read ack receipts" on public.pmes_ack_receipts for select to authenticated
  using (public.pmes_rank() > 0 or public.ks_role() is not null or public.app_is_admin_tier());
revoke insert, update, delete on public.pmes_ack_receipts from anon, authenticated;

drop policy if exists "pmes upload ack signatures" on storage.objects;
create policy "pmes upload ack signatures" on storage.objects for insert to authenticated
  with check (bucket_id = 'pmes-receipts' and name like 'ack/%'
              and (coalesce(public.pmes_role(),'') in ('materials','staff') or public.pmes_rank() >= 20));

create or replace function public.pmes_ack_sign(p_job uuid, p_signed_name text, p_signature_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me text := public.app_current_email(); nm text; j public.pmes_production_jobs%rowtype; ln jsonb; cno text; cl text;
        sig text := nullif(btrim(coalesce(p_signature_path,'')),''); who text := nullif(btrim(coalesce(p_signed_name,'')),'');
begin
  if not (coalesce(public.pmes_role(),'') in ('materials','staff') or public.pmes_rank() >= 20) then
    raise exception 'Only the material receiver, PPIC or a supervisor can issue the Acknowledgement Receipt.'; end if;
  select * into j from public.pmes_production_jobs where id = p_job;
  if not found then raise exception 'Job not found.'; end if;
  if sig is not null then
    if who is null then raise exception 'Type the name of the person signing for the client.'; end if;
    if sig not like 'ack/' || p_job::text || '/%' or not exists (select 1 from storage.objects o where o.bucket_id = 'pmes-receipts' and o.name = sig) then
      raise exception 'The signature was not uploaded.'; end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('item', x.item, 'unit', x.unit, 'expected', x.qty_expected, 'received', x.qty_received,
           'condition', x.condition, 'note', x.note) order by x.line_no), '[]'::jsonb)
    into ln from public.pmes_client_materials x where x.job_id = p_job and x.condition is not null;
  if jsonb_array_length(ln) = 0 then raise exception 'Check the client materials first (nothing has been received yet).'; end if;
  select name into nm from public.pmes_users where email = me;
  select q.client_name into cl from public.quotations q where q.serial = j.quotation_serial;
  cno := 'AR-TMP-' || lpad(nextval('public.pmes_ack_seq')::text, 4, '0');
  insert into public.pmes_ack_receipts(job_id, control_no, client_name, signed_name, signature_path, lines, received_by, received_by_email)
  values (p_job, cno, cl, who, sig, ln, coalesce(nm, me), me);
  return jsonb_build_object('ok', true, 'control_no', cno);
end $$;
revoke all on function public.pmes_ack_sign(uuid, text, text) from public, anon;
grant execute on function public.pmes_ack_sign(uuid, text, text) to authenticated;
