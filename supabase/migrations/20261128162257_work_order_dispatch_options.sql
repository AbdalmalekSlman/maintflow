-- Existing orders and equipment remain untouched. Uniqueness fails closed if
-- pre-existing data would violate an invariant instead of rewriting assignments.
create unique index work_orders_one_active_assignee_idx
    on public.work_orders (assigned_to)
    where assigned_to is not null and status in ('assigned', 'in_progress');

create unique index equipment_normalized_asset_tag_idx
    on public.equipment (lower(btrim(asset_tag)))
    where nullif(btrim(asset_tag), '') is not null;

create unique index equipment_untagged_name_location_idx
    on public.equipment (
        lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))),
        lower(btrim(regexp_replace(coalesce(location, ''), '[[:space:]]+', ' ', 'g')))
    ) where nullif(btrim(asset_tag), '') is null;

create table public.work_order_task_titles (
    title text not null,
    normalized_title text generated always as (
        lower(btrim(regexp_replace(title, '[[:space:]]+', ' ', 'g')))
    ) stored primary key,
    constraint work_order_task_titles_valid check (char_length(normalized_title) between 1 and 200)
);

insert into public.work_order_task_titles (title)
select title from (
    select btrim(regexp_replace(title, '[[:space:]]+', ' ', 'g')) as title
    from public.work_orders
) existing
where char_length(title) between 1 and 200
order by title
on conflict do nothing;

insert into public.work_order_task_titles (title) values
    ('Calibrate pressure transmitter'),
    ('Verify temperature loop'),
    ('Test instrument alarms and interlocks'),
    ('Inspect control valve and positioner'),
    ('Troubleshoot instrument signal'),
    ('Perform preventive equipment inspection')
on conflict do nothing;

alter table public.work_order_task_titles enable row level security;
revoke all on public.work_order_task_titles from public, anon, authenticated, service_role;
grant select, insert on public.work_order_task_titles to authenticated;

create policy work_order_task_titles_dispatch_read on public.work_order_task_titles
    for select to authenticated using (
        (select public.is_account_password_ready()) and
        (select public.get_user_role()) in ('admin', 'superintendent', 'team_leader', 'shift_technician')
    );
create policy work_order_task_titles_dispatch_insert on public.work_order_task_titles
    for insert to authenticated with check (
        (select public.is_account_password_ready()) and
        (select public.get_user_role()) in ('admin', 'superintendent', 'team_leader', 'shift_technician')
    );

-- Preserve the existing audited trigger and creator checks while expanding the
-- assignment categories. Old shift-technician assignments remain valid and
-- a shift technician can still create a work order assigned to themself.
create or replace function public.validate_work_order_assignments()
returns trigger language plpgsql security definer set search_path = ''
as $$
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
        if coalesce(assignee_role, '') not in ('technician', 'stock_keeper') and not (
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
$$;
