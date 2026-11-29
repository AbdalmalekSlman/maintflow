begin;
set local lock_timeout = '5s';

-- Serialize the backfill with legacy writers. Leave assigned_to as the
-- compatibility projection for the currently deployed application.
lock table public.work_orders in share row exclusive mode;

create schema if not exists maintflow_work_orders;
revoke all on schema maintflow_work_orders from public, anon, authenticated;
grant usage on schema maintflow_work_orders to authenticated;

create table public.work_order_technicians (
    work_order_id uuid not null references public.work_orders(id) on delete cascade,
    technician_id uuid not null references public.users(id) on delete cascade,
    active boolean not null,
    primary key (work_order_id, technician_id)
);

create index work_order_technicians_technician_idx
    on public.work_order_technicians (technician_id, work_order_id);
create unique index work_order_technicians_one_active_order_idx
    on public.work_order_technicians (technician_id) where active;

insert into public.work_order_technicians (work_order_id, technician_id, active)
select id, assigned_to, coalesce(status in ('assigned', 'in_progress'), false)
from public.work_orders where assigned_to is not null;

alter table public.work_order_technicians enable row level security;
revoke all on public.work_order_technicians from public, anon, authenticated, service_role;
grant select on public.work_order_technicians to authenticated, service_role;

create function maintflow_work_orders.is_assigned(p_work_order_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (
        select 1 from public.work_order_technicians
        where work_order_id = p_work_order_id and technician_id = auth.uid()
    );
$$;
revoke all on function maintflow_work_orders.is_assigned(uuid) from public, anon, authenticated, service_role;
grant execute on function maintflow_work_orders.is_assigned(uuid) to authenticated;

alter policy wo_read on public.work_orders using (
    public.get_user_role() not in ('technician', 'shift_technician')
    or assigned_to = auth.uid() or maintflow_work_orders.is_assigned(id)
);
alter policy wo_upd on public.work_orders
using (
    public.get_user_role() in ('admin', 'superintendent', 'team_leader')
    or (public.get_user_role() in ('technician', 'shift_technician') and (assigned_to = auth.uid() or maintflow_work_orders.is_assigned(id)))
)
with check (
    public.get_user_role() in ('admin', 'superintendent', 'team_leader')
    or (public.get_user_role() in ('technician', 'shift_technician') and (assigned_to = auth.uid() or maintflow_work_orders.is_assigned(id)))
);

create policy work_order_technicians_read on public.work_order_technicians
    for select to authenticated using (
        exists (select 1 from public.work_orders where id = work_order_id)
    );

create function maintflow_work_orders.sync_legacy_assignment()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    is_active boolean := coalesce(new.status in ('assigned', 'in_progress'), false);
begin
    if tg_op = 'UPDATE' and old.assigned_to is distinct from new.assigned_to then
        delete from public.work_order_technicians
        where work_order_id = new.id and technician_id = old.assigned_to;
    end if;
    if new.assigned_to is not null then
        insert into public.work_order_technicians (work_order_id, technician_id, active)
        values (new.id, new.assigned_to, is_active)
        on conflict (work_order_id, technician_id) do nothing;
    end if;
    if tg_op = 'UPDATE' and old.status is distinct from new.status then
        if is_active and exists (
            select 1 from public.work_order_technicians as a
            join public.users as u on u.id = a.technician_id
            where a.work_order_id = new.id
              and u.role not in ('technician', 'stock_keeper')
              and not (u.role = 'shift_technician' and a.technician_id = new.assigned_to)
        ) then
            raise exception 'An assigned employee is no longer in the Technician category' using errcode = '23514';
        end if;
        update public.work_order_technicians set active = is_active
        where work_order_id = new.id and active is distinct from is_active;
    end if;
    return null;
end;
$$;
revoke all on function maintflow_work_orders.sync_legacy_assignment() from public, anon, authenticated, service_role;

create trigger trg_sync_work_order_technicians
after insert or update of assigned_to, status on public.work_orders
for each row execute function maintflow_work_orders.sync_legacy_assignment();

create function maintflow_work_orders.replace_technicians(
    p_order_id uuid, p_previous_ids uuid[], p_technician_ids uuid[]
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
    current_order public.work_orders%rowtype;
    current_ids uuid[];
    requested_ids uuid[];
    primary_id uuid;
begin
    if not public.is_account_password_ready()
       or coalesce(public.get_user_role(), '') not in ('admin', 'superintendent', 'team_leader') then
        raise exception 'You are not permitted to edit technician assignments' using errcode = '42501';
    end if;
    if p_technician_ids is null or cardinality(p_technician_ids) <>
       (select count(distinct id) from unnest(p_technician_ids) as ids(id)) then
        raise exception 'Technician selections must be unique and valid' using errcode = '23514';
    end if;

    select * into current_order from public.work_orders where id = p_order_id for update;
    if not found or coalesce(current_order.status, '') not in ('assigned', 'in_progress') then
        raise exception 'This work order changed or is no longer active. Refresh and try again.' using errcode = 'PT409';
    end if;
    select array(select technician_id from public.work_order_technicians
                 where work_order_id = p_order_id order by technician_id) into current_ids;
    select array(select id from unnest(p_technician_ids) as ids(id) order by id) into requested_ids;
    if current_ids = requested_ids then
        return;
    end if;
    if current_ids is distinct from array(select id from unnest(p_previous_ids) as ids(id) order by id) or p_previous_ids is null then
        raise exception 'This assignment changed. Refresh and try again.' using errcode = 'PT409';
    end if;

    if exists (
        select 1 from unnest(requested_ids) as ids(id)
        left join public.users as u on u.id = ids.id
        where coalesce(u.role, '') not in ('technician', 'stock_keeper')
          and not (coalesce(u.role, '') = 'shift_technician' and ids.id = any(current_ids))
    ) then
        raise exception 'Select employees in the Technician category' using errcode = '23514';
    end if;

    primary_id := case when current_order.assigned_to = any(requested_ids)
                       then current_order.assigned_to else requested_ids[1] end;
    if current_order.assigned_to is distinct from primary_id then
        update public.work_orders set assigned_to = primary_id where id = p_order_id;
    end if;
    delete from public.work_order_technicians
    where work_order_id = p_order_id and not (technician_id = any(requested_ids));
    insert into public.work_order_technicians (work_order_id, technician_id, active)
    select p_order_id, id, true from unnest(requested_ids) as ids(id)
    on conflict (work_order_id, technician_id) do nothing;
end;
$$;
revoke all on function maintflow_work_orders.replace_technicians(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;
grant execute on function maintflow_work_orders.replace_technicians(uuid, uuid[], uuid[]) to authenticated;

create function public.set_work_order_technicians(p_order_id uuid, p_previous_ids uuid[], p_technician_ids uuid[])
returns void language sql security invoker set search_path = ''
as $$
    select maintflow_work_orders.replace_technicians(p_order_id, p_previous_ids, p_technician_ids);
$$;

create function public.create_work_order_with_technicians(
    p_title text, p_description text, p_equipment_id uuid, p_team_leader_id uuid,
    p_priority text, p_technician_ids uuid[]
)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
    order_id uuid;
    primary_id uuid := p_technician_ids[1];
begin
    if coalesce(cardinality(p_technician_ids), 0) < 1 then
        raise exception 'Select at least one technician' using errcode = '23514';
    end if;
    insert into public.work_orders (title, description, equipment_id, team_leader_id, priority, assigned_to, status, created_by)
    values (p_title, p_description, p_equipment_id, p_team_leader_id, p_priority, primary_id, 'assigned', auth.uid())
    returning id into order_id;

    if cardinality(p_technician_ids) > 1 then
        perform maintflow_work_orders.replace_technicians(order_id, array[primary_id], p_technician_ids);
    end if;
end;
$$;

revoke all on function public.set_work_order_technicians(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.create_work_order_with_technicians(text, text, uuid, uuid, text, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.set_work_order_technicians(uuid, uuid[], uuid[]) to authenticated;
grant execute on function public.create_work_order_with_technicians(text, text, uuid, uuid, text, uuid[]) to authenticated;

CREATE OR REPLACE FUNCTION public.log_work_order_part(p_work_order_id uuid, p_part_id uuid, p_quantity_used integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$

DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_wo_status text;
  v_current_stock integer;

BEGIN

  -- Authentication
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION
      'Unauthorized: authentication required';
  END IF;

  -- Validate inputs
  IF p_work_order_id IS NULL
     OR p_part_id IS NULL
     OR p_quantity_used IS NULL
     OR p_quantity_used <= 0 THEN

    RAISE EXCEPTION
      'Work order, spare part, and a positive whole-number quantity are required';

  END IF;

  -- Get the actual user role
  SELECT u.role
  INTO v_actor_role
  FROM public.users AS u
  WHERE u.id = v_actor_id;

  -- Authorize spare-part consumption
  IF COALESCE(v_actor_role, '') NOT IN (
    'admin',
    'superintendent',
    'team_leader',
    'technician',
    'shift_technician'
  ) THEN

    RAISE EXCEPTION
      'Forbidden: role is not allowed to log spare parts';

  END IF;

  -- Lock work order
  SELECT wo.status
  INTO v_wo_status
  FROM public.work_orders AS wo
  WHERE wo.id = p_work_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Work order not found';
  END IF;

  -- Technicians may only log parts against their own work orders
  IF v_actor_role IN (
    'technician',
    'shift_technician'
  )
  AND NOT maintflow_work_orders.is_assigned(p_work_order_id) THEN

    RAISE EXCEPTION
      'Forbidden: you can only log parts against your assigned work orders';

  END IF;

  -- Prevent usage on verified closed work orders
  IF v_wo_status = 'verified_closed' THEN
    RAISE EXCEPTION
      'Cannot log parts on a verified and closed work order';
  END IF;

  -- Lock inventory row
  SELECT i.stock_quantity
  INTO v_current_stock
  FROM public.inventory AS i
  WHERE i.id = p_part_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Spare part not found';
  END IF;

  -- Verify sufficient stock
  IF v_current_stock IS NULL
     OR v_current_stock < p_quantity_used THEN

    RAISE EXCEPTION
      'Insufficient stock: available %, requested %',
      COALESCE(v_current_stock, 0),
      p_quantity_used;

  END IF;

  -- Deduct inventory
  UPDATE public.inventory

  SET
    stock_quantity = stock_quantity - p_quantity_used,
    updated_at = now()

  WHERE id = p_part_id
    AND stock_quantity >= p_quantity_used;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Insufficient stock or spare part not found';
  END IF;

  -- Record spare-part usage
  INSERT INTO public.work_order_parts (
    work_order_id,
    part_id,
    quantity_used,
    logged_by
  )

  VALUES (
    p_work_order_id,
    p_part_id,
    p_quantity_used,
    v_actor_id
  );

END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_user_deletion_with_active_work_orders()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_assigned_count integer;
    v_leader_count integer;
BEGIN

    SELECT COUNT(*)
    INTO v_assigned_count
    FROM public.work_order_technicians AS a JOIN public.work_orders AS wo ON wo.id = a.work_order_id
    WHERE a.technician_id = OLD.id
      AND wo.status IS DISTINCT FROM 'verified_closed';

    SELECT COUNT(*)
    INTO v_leader_count
    FROM public.work_orders
    WHERE team_leader_id = OLD.id
      AND status IS DISTINCT FROM 'verified_closed';

    IF v_assigned_count > 0 OR v_leader_count > 0 THEN
        RAISE EXCEPTION
            'Forbidden: Reassign or close all active work orders before deleting this user'
            USING ERRCODE = '42501';
    END IF;

    RETURN OLD;
END;
$function$;

commit;
