-- HATID Messages: "permission denied for table job_outbox" (Rommel 2026-12-22). Applied.
-- Since 18 Dec the page also selects pk_order_id, which staff could not read. job_outbox is guarded by the column_access register
-- (event trigger column_access_guard): a plain GRANT is taken back at once, so the register row must change first.
-- Rows stay limited by the outbox_read policy; recipient, created_by, external_id and pk_key stay unreadable.
update public.column_access set readable = true, note = 'Messages page links a sent message to its pick-up order (Rommel 2026-12-22)'
 where table_name = 'job_outbox' and column_name = 'pk_order_id';
grant select (pk_order_id) on public.job_outbox to authenticated;
