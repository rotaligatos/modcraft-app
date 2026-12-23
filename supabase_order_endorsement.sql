-- CWLI orders: the CWLI manager endorses them to WCLI / MSSI before anybody works on them (Rommel, 2026-12-23).
-- Endorse: users.can_endorse_orders (set in Settings > Users by Admin/Director), their active delegate, Admin/Director.
-- Receive: active MSSI / WCLI people who can see CWLI and assign orders (Managers, or "Can assign orders": PPIC).
alter table public.users add column if not exists can_endorse_orders boolean not null default false;
alter table public.pending_orders
  add column if not exists endorsed_at timestamptz, add column if not exists endorsed_by text,
  add column if not exists endorsed_by_email text, add column if not exists endorsed_to text,
  add column if not exists endorsed_to_email text, add column if not exists endorse_note text;

create or replace function public.order_needs_endorsement(p_company text, p_kind text) returns boolean
language sql immutable set search_path to 'public' as $$
  select coalesce(public.app_normalize_company(p_company) = 'cwl', false) and coalesce(p_kind,'Wufoo') = 'Wufoo' $$;

create or replace function public.order_can_endorse() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select public.app_is_admin_tier() or exists(select 1 from public.users u where u.active and u.can_endorse_orders
    and (lower(btrim(u.email)) = public.app_current_email() or public.app_is_delegate_of(u.email))) $$;

create or replace function public.order_endorse_people() returns table(email text, name text, role text, company text)
language sql stable security definer set search_path to 'public' as $$
  select lower(btrim(u.email)), u.name, u.role, u.company from public.users u
   where public.order_can_endorse() and u.active and not u.can_endorse_orders
     and public.app_normalize_company(u.company) in ('mssi','wcl')
     and (u.role = 'Manager' or u.can_assign_orders)
     and (coalesce(u.receive_all,false) or 'cwl' = any(coalesce(u.access_companies,'{}')))
   order by u.name $$;

create or replace function public.order_endorse(p_order_id text, p_to_email text, p_note text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o public.pending_orders; me text := public.app_current_email(); my_name text; t record;
begin
  if not public.order_can_endorse() then raise exception 'You are not allowed to endorse CWLI orders.'; end if;
  select * into o from public.pending_orders where id = p_order_id for update;
  if not found or not public.app_company_visible(o.source_company) then raise exception 'Order not found.'; end if;
  if not public.order_needs_endorsement(o.source_company, o.order_kind) then raise exception 'This order does not need an endorsement.'; end if;
  if o.status <> 'Pending' then raise exception 'This order is no longer new.'; end if;
  if o.endorsed_at is not null and (o.handled_by_email is not null or o.assigned_to_email is not null) then
    raise exception 'Someone is already working on this order.'; end if;
  select * into t from public.order_endorse_people() p where p.email = lower(btrim(coalesce(p_to_email,'')));
  if not found then raise exception 'Choose a PPIC staff or manager who can see CWLI orders.'; end if;
  select name into my_name from public.users where lower(btrim(email)) = me limit 1;
  perform set_config('app.order_endorse','1',true);
  update public.pending_orders set endorsed_at = coalesce(endorsed_at, now()), endorsed_by = coalesce(my_name,me), endorsed_by_email = me,
    endorsed_to = t.name, endorsed_to_email = t.email, endorse_note = nullif(btrim(coalesce(p_note,'')),'') where id = p_order_id returning * into o;
  perform set_config('app.order_endorse','',true);
  return jsonb_build_object('ok',true,'at',o.endorsed_at,'by',o.endorsed_by,'by_email',me,'to',t.name,'to_email',t.email);
end $$;

create or replace function public.order_set_endorser(p_email text, p_on boolean) returns boolean
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.app_is_admin_tier() then raise exception 'Only a Director or Admin can change this.'; end if;
  update public.users set can_endorse_orders = coalesce(p_on,false) where lower(btrim(email)) = lower(btrim(p_email));
  return found;
end $$;

-- Nobody works on a CWLI order before it is endorsed, whatever screen they use; and the endorsement itself is only
-- written by order_endorse. The Wufoo link (no signed-in person) is not affected.
create or replace function public.pending_orders_endorse_guard() returns trigger
language plpgsql set search_path to 'public' as $$
begin
  if coalesce(public.app_current_email(),'') = '' then return new; end if;
  if coalesce(current_setting('app.order_endorse',true),'') <> '1' then
    new.endorsed_at := old.endorsed_at; new.endorsed_by := old.endorsed_by; new.endorsed_by_email := old.endorsed_by_email;
    new.endorsed_to := old.endorsed_to; new.endorsed_to_email := old.endorsed_to_email; new.endorse_note := old.endorse_note;
  end if;
  if new.endorsed_at is null and public.order_needs_endorsement(old.source_company, old.order_kind)
     and (new.source_company is distinct from old.source_company or new.order_kind is distinct from old.order_kind
       or (new.status is distinct from old.status and new.status in ('In Progress','Done'))
       or (new.handled_by_email is distinct from old.handled_by_email and new.handled_by_email is not null)
       or (new.assigned_to_email is distinct from old.assigned_to_email and new.assigned_to_email is not null)) then
    raise exception 'This CWLI order must be endorsed by the CWLI manager first.';
  end if;
  return new;
end $$;
drop trigger if exists pending_orders_endorse_guard on public.pending_orders;
create trigger pending_orders_endorse_guard before update on public.pending_orders
  for each row execute function public.pending_orders_endorse_guard();

-- Tell the people who endorse that an order is waiting.
create or replace function public.pending_orders_endorse_notify() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if new.endorsed_at is null and new.status = 'Pending' and public.order_needs_endorsement(new.source_company, new.order_kind) then
    insert into public.messages(id,created_at,from_email,from_name,to_email,to_name,message,priority,status,context)
    select 'msg_'||floor(extract(epoch from clock_timestamp())*1000)::bigint||'_'||substr(md5(random()::text),1,6), now(),
      'modcraft', 'Modcraft', lower(btrim(u.email)), u.name,
      'New CWLI order #'||new.id||coalesce(' — '||nullif(new.client_name,''),'')||coalesce(' · '||nullif(new.project_name,''),'')
        ||'. Open Orders to check it and endorse it to WCLI.', 'urgent', 'unread', jsonb_build_object('ctx','order_to_endorse','order',new.id)
    from public.users u where u.active and u.can_endorse_orders;
  end if;
  return null;
exception when others then return null;   -- a message must never stop an order from coming in
end $$;
drop trigger if exists pending_orders_endorse_notify on public.pending_orders;
create trigger pending_orders_endorse_notify after insert on public.pending_orders
  for each row execute function public.pending_orders_endorse_notify();

revoke all on function public.order_can_endorse(), public.order_endorse_people(), public.order_endorse(text,text,text),
  public.order_set_endorser(text,boolean) from public, anon;
grant execute on function public.order_can_endorse(), public.order_endorse_people(), public.order_endorse(text,text,text),
  public.order_set_endorser(text,boolean) to authenticated;

update public.users set can_endorse_orders = true
 where lower(btrim(email)) in ('stiffany.gabut@worldclasslaminate.com.ph','michael.delosreyes@worldclasslaminate.com.ph');

-- Same day (Rommel): endorse to a COMPANY (WCLI or MSSI), not to a person; its PPIC or manager assigns it.
-- order_endorse / order_endorse_people above are no longer used by the app (execute on order_endorse revoked).
create or replace function public.order_endorse_co(p_order_id text, p_company text, p_note text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare o public.pending_orders; me text := public.app_current_email(); my_name text; co text := lower(btrim(coalesce(p_company,''))); ppl jsonb;
begin
  if not public.order_can_endorse() then raise exception 'You are not allowed to endorse CWLI orders.'; end if;
  if co not in ('wcl','mssi') then raise exception 'Choose WCLI or MSSI.'; end if;
  select * into o from public.pending_orders where id = p_order_id for update;
  if not found or not public.app_company_visible(o.source_company) then raise exception 'Order not found.'; end if;
  if not public.order_needs_endorsement(o.source_company, o.order_kind) then raise exception 'This order does not need an endorsement.'; end if;
  if o.status <> 'Pending' then raise exception 'This order is no longer new.'; end if;
  if o.endorsed_at is not null and (o.handled_by_email is not null or o.assigned_to_email is not null) then
    raise exception 'Someone is already working on this order.'; end if;
  select name into my_name from public.users where lower(btrim(email)) = me limit 1;
  perform set_config('app.order_endorse','1',true);
  update public.pending_orders set endorsed_at = coalesce(endorsed_at, now()), endorsed_by = coalesce(my_name,me), endorsed_by_email = me,
    endorsed_to = case co when 'wcl' then 'WCLI' else 'MSSI' end, endorsed_to_email = null,
    endorse_note = nullif(btrim(coalesce(p_note,'')),'') where id = p_order_id returning * into o;
  perform set_config('app.order_endorse','',true);
  -- its PPIC and managers who can see CWLI orders: they are told, and one of them assigns it
  select coalesce(jsonb_agg(jsonb_build_object('email',lower(btrim(u.email)),'name',u.name) order by u.name),'[]') into ppl
    from public.users u where u.active and lower(btrim(u.email)) <> me and public.app_normalize_company(u.company) = co
     and (u.role = 'Manager' or u.can_assign_orders)
     and (coalesce(u.receive_all,false) or 'cwl' = any(coalesce(u.access_companies,'{}')));
  return jsonb_build_object('ok',true,'at',o.endorsed_at,'by',o.endorsed_by,'to',o.endorsed_to,'people',ppl);
end $$;
revoke all on function public.order_endorse_co(text,text,text) from public, anon;
grant execute on function public.order_endorse_co(text,text,text) to authenticated;
revoke all on function public.order_endorse(text,text,text) from authenticated;
