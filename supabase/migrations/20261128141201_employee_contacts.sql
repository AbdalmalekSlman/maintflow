begin;

-- public.users.email remains the Auth sign-in identity for old and new releases.
create table public.employee_contacts (
    user_id uuid primary key references public.users(id) on delete cascade,
    email text,
    phone text,
    constraint employee_contacts_present check (email is not null or phone is not null),
    constraint employee_contacts_email_format check (email is null or (
        char_length(email) <= 254
        and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        and email !~* '\.(invalid|localhost|test|example)$'
    )),
    constraint employee_contacts_phone_format check (phone is null or phone ~ '^\+?[0-9]{7,15}$')
);

alter table public.employee_contacts enable row level security;
revoke all on table public.employee_contacts from public, anon, authenticated, service_role;
grant select, insert on table public.employee_contacts to service_role;

create function public.provision_employee_profile(
    p_actor_id uuid,
    p_user_id uuid,
    p_employee_number text,
    p_auth_email text,
    p_full_name text,
    p_role text,
    p_email text,
    p_phone text
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
    perform 1 from public.users
    where id = p_actor_id and role = 'admin' and not must_change_password
    for share;

    if not found then
        raise insufficient_privilege using message = 'Password-ready administrator required';
    end if;

    if p_employee_number is null or p_employee_number !~ '^[1-9][0-9]{0,19}$' then
        raise invalid_parameter_value using message = 'Invalid employee number';
    end if;

    if p_auth_email is null or p_auth_email !~ '^employee-[a-f0-9]{48}@maintflow\.invalid$' then
        raise invalid_parameter_value using message = 'Invalid internal identity';
    end if;

    insert into public.users (id, employee_number, email, full_name, role, must_change_password)
    values (p_user_id, p_employee_number, p_auth_email,
        p_full_name, p_role, true);

    if p_email is not null or p_phone is not null then
        insert into public.employee_contacts (user_id, email, phone)
        values (p_user_id, p_email, p_phone);
    end if;
end;
$$;

revoke all on function public.provision_employee_profile(uuid, uuid, text, text, text, text, text, text)
    from public, anon, authenticated, service_role;
grant execute on function public.provision_employee_profile(uuid, uuid, text, text, text, text, text, text)
    to service_role;

commit;
