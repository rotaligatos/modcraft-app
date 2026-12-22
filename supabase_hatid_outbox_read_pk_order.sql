-- HATID Messages: "permission denied for table job_outbox" (Rommel 2026-12-22). Applied.
-- Since 18 Dec the page also selects pk_order_id, but job_outbox is readable column by column and that column was never granted.
-- Rows stay limited by the outbox_read policy; recipient, created_by, external_id and pk_key stay unreadable.
grant select (pk_order_id) on public.job_outbox to authenticated;
