-- Store the real role on the employee profile. Map it only when evaluating work permissions.
alter table public.users
  drop constraint users_role_check,
  add constraint users_role_check check (role in (
    'admin', 'manager', 'superintendent', 'team_leader', 'technician',
    'shift_technician', 'stock_keeper', 'contractor_engineer'
  ));

create function maintflow_work_orders.permission_role(actual_role text)
returns text language sql immutable strict parallel safe set search_path = '' as $$
  select case when actual_role = 'contractor_engineer' then 'technician' else actual_role end;
$$;
revoke all on function maintflow_work_orders.permission_role(text) from public, anon, authenticated, service_role;
grant usage on schema maintflow_work_orders to service_role;
grant execute on function maintflow_work_orders.permission_role(text) to authenticated, service_role;

alter policy wo_read on public.work_orders using (
  maintflow_work_orders.permission_role(public.get_user_role()) not in ('technician', 'shift_technician')
  or assigned_to = auth.uid() or maintflow_work_orders.is_assigned(id)
);
alter policy wo_upd on public.work_orders using (
  public.get_user_role() in ('admin', 'superintendent', 'team_leader')
  or (maintflow_work_orders.permission_role(public.get_user_role()) in ('technician', 'shift_technician')
    and (assigned_to = auth.uid() or maintflow_work_orders.is_assigned(id)))
) with check (
  public.get_user_role() in ('admin', 'superintendent', 'team_leader')
  or (maintflow_work_orders.permission_role(public.get_user_role()) in ('technician', 'shift_technician')
    and (assigned_to = auth.uid() or maintflow_work_orders.is_assigned(id)))
);

CREATE OR REPLACE FUNCTION maintflow_work_orders.replace_technicians(p_order_id uuid, p_previous_ids uuid[], p_technician_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        where coalesce(maintflow_work_orders.permission_role(u.role), '') not in ('technician', 'stock_keeper')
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
$function$;

CREATE OR REPLACE FUNCTION maintflow_work_orders.sync_legacy_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
              and maintflow_work_orders.permission_role(u.role) not in ('technician', 'stock_keeper')
              and not (u.role = 'shift_technician' and a.technician_id = new.assigned_to)
        ) then
            raise exception 'An assigned employee is no longer in the Technician category' using errcode = '23514';
        end if;
        update public.work_order_technicians set active = is_active
        where work_order_id = new.id and active is distinct from is_active;
    end if;
    return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.guard_technician_work_order_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$

DECLARE
    v_actor_role text;

BEGIN

    -- Identify the authenticated user's role
    SELECT u.role
    INTO v_actor_role
    FROM public.users AS u
    WHERE u.id = auth.uid();

    -- Apply restrictions to Technicians and Shift Technicians
    IF maintflow_work_orders.permission_role(v_actor_role) IN (
        'technician',
        'shift_technician'
    ) THEN

        -- Only these fields may be changed
        IF (
            to_jsonb(NEW)
            - ARRAY[
                'status',
                'outcome_notes',
                'completed_at',
                'updated_at'
            ]::text[]
        ) IS DISTINCT FROM (
            to_jsonb(OLD)
            - ARRAY[
                'status',
                'outcome_notes',
                'completed_at',
                'updated_at'
            ]::text[]
        ) THEN

            RAISE EXCEPTION
                'Forbidden: Technicians cannot modify administrative work order fields. Only status, outcome_notes and completed_at may be updated.'
                USING ERRCODE = '42501';

        END IF;

    END IF;

    RETURN NEW;

END;
$function$;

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
  IF COALESCE(maintflow_work_orders.permission_role(v_actor_role), '') NOT IN (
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
  IF maintflow_work_orders.permission_role(v_actor_role) IN (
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

CREATE OR REPLACE FUNCTION public.validate_work_order_assignments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    assignee_role text;
    leader_role text;
begin
    if tg_op = 'INSERT' then
        if new.equipment_id is null then
            raise exception 'Target equipment is required' using errcode = '23514';
        end if;
        if new.assigned_to is null then
            raise exception 'A Technician must be assigned' using errcode = '23514';
        end if;
        if new.team_leader_id is null then
            raise exception 'A Team Leader must be assigned' using errcode = '23514';
        end if;
        if new.created_by is null or new.created_by is distinct from auth.uid() then
            raise exception 'Work Order creator must be the authenticated user' using errcode = '42501';
        end if;
    end if;

    if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
        select role into assignee_role from public.users where id = new.assigned_to;
        if coalesce(maintflow_work_orders.permission_role(assignee_role), '') not in ('technician', 'stock_keeper') and not (
            tg_op = 'INSERT' and coalesce(assignee_role, '') = 'shift_technician'
            and new.assigned_to = auth.uid()
        ) then
            raise exception 'Select an employee in the Technician category' using errcode = '23514';
        end if;
    end if;

    if new.team_leader_id is not null and (tg_op = 'INSERT' or new.team_leader_id is distinct from old.team_leader_id) then
        select role into leader_role from public.users where id = new.team_leader_id;
        if coalesce(leader_role, '') not in ('admin', 'team_leader') then
            raise exception 'Select an employee in the Team Leader category' using errcode = '23514';
        end if;
    end if;
    return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.work_order_photo_write(actor uuid, order_id uuid, photo_id uuid, operation text, photo_category text DEFAULT 'other'::text, photo_description text DEFAULT ''::text, photo_bytes integer DEFAULT NULL::integer, photo_width integer DEFAULT NULL::integer, photo_height integer DEFAULT NULL::integer, photo_digest text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  wo public.work_orders%rowtype;
  person public.users%rowtype;
  photo public.work_order_photos%rowtype;
  manages boolean;
  writable boolean;
begin
  -- Work order completion and assignment updates serialize with attachment mutations.
  select * into wo from public.work_orders where id = order_id for update;
  if not found then return 'denied'; end if;
  select * into person from public.users where id = actor;
  if not found or person.must_change_password is distinct from false then return 'denied'; end if;
  manages := person.role in ('admin','superintendent')
    or (person.role = 'team_leader' and wo.team_leader_id is not distinct from actor);
  if manages is not true and (
    maintflow_work_orders.permission_role(person.role) in ('technician','shift_technician') and (
      wo.assigned_to is not distinct from actor or exists (
        select from public.work_order_technicians t where t.work_order_id = order_id and t.technician_id = actor
      )
    )
  ) is not true then return 'denied'; end if;

  select * into photo from public.work_order_photos where id = photo_id and work_order_id = order_id;
  select writes_enabled into writable from public.work_order_photo_settings where singleton;
  if operation = 'capability' then
    return case when writable is not true then 'paused' when wo.status not in ('assigned','in_progress') then 'locked'
      when manages then 'manage' else 'own' end;
  end if;
  if operation in ('reserve','finish') and photo.state = 'ready'
    and photo.uploaded_by = actor and photo.digest = photo_digest then return 'ready'; end if;
  if writable is not true then return 'paused'; end if;
  if wo.status not in ('assigned','in_progress') then return 'locked'; end if;

  if operation = 'reserve' then
    if photo.id is not null then
      if photo.state = 'pending' and photo.uploaded_by = actor and photo.digest = photo_digest then
        update public.work_order_photos set category = photo_category, description = photo_description, updated_at = now() where id = photo_id;
        return 'pending';
      end if;
      return 'conflict';
    end if;
    if (select count(*) from public.work_order_photos where work_order_id = order_id and state in ('pending','ready')) >= 20
      then return 'limit'; end if;
    perform pg_catalog.pg_advisory_xact_lock(20261218, 1);
    if (select coalesce(sum(bytes),0) from public.work_order_photos) + photo_bytes > 786432000 then return 'capacity'; end if;
    insert into public.work_order_photos(id, work_order_id, uploaded_by, uploader_name, bytes, width, height, digest, category, description)
    values (photo_id, order_id, actor, person.full_name, photo_bytes, photo_width, photo_height, photo_digest, photo_category, photo_description)
    on conflict (id) do nothing;
    if not found then return 'conflict'; end if;
    return 'pending';
  end if;

  if photo.id is null then return 'denied'; end if;
  if operation = 'finish' then
    if photo.state <> 'pending' or photo.uploaded_by is distinct from actor or photo.digest <> photo_digest then return 'conflict'; end if;
    if not exists (select from storage.objects where bucket_id = 'work-order-photos'
      and name = 'work-orders/' || order_id::text || '/' || photo_id::text || '.webp') then return 'missing'; end if;
    update public.work_order_photos set state = 'ready', updated_at = now() where id = photo_id;
    return 'ready';
  end if;
  if not manages and photo.uploaded_by is distinct from actor then return 'denied'; end if;
  if photo.state <> 'ready' then return 'denied'; end if;
  if operation = 'edit' then
    update public.work_order_photos set category = photo_category, description = photo_description, updated_at = now() where id = photo_id;
  elsif operation = 'remove' then
    update public.work_order_photos set state = 'deleted', deleted_at = now(), deleted_by = actor, updated_at = now() where id = photo_id;
  else
    return 'denied';
  end if;
  return 'ok';
end;
$function$;
