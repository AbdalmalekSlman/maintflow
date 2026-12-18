insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('work-order-photos', 'work-order-photos', false, 1000000, array['image/webp']);

-- This bucket is accessed exclusively by the authorized application routes.
-- Restrictive policies also exclude it from any broader policies added later.
create policy work_order_photos_private on storage.objects as restrictive for all
to anon, authenticated
using (bucket_id <> 'work-order-photos') with check (bucket_id <> 'work-order-photos');

-- A database operator can pause mutations during a verified snapshot without restarting the app.
create table public.work_order_photo_settings (
  singleton boolean primary key default true check (singleton),
  writes_enabled boolean not null default false
);
insert into public.work_order_photo_settings default values;
alter table public.work_order_photo_settings enable row level security;
revoke all on public.work_order_photo_settings from public, anon, authenticated, service_role;
grant select on public.work_order_photo_settings to service_role;

create table public.work_order_photos (
  id uuid primary key,
  work_order_id uuid not null references public.work_orders(id) on delete restrict,
  uploaded_by uuid references public.users(id) on delete set null,
  uploader_name text not null,
  state text not null default 'pending' check (state in ('pending', 'ready', 'deleted', 'abandoned')),
  bytes integer not null check (bytes between 1 and 1000000),
  width integer not null check (width between 1 and 1920),
  height integer not null check (height between 1 and 1920),
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  category text not null check (category in ('before','fault','during','after','testing','other')),
  description text not null check (length(description) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid
);
create index work_order_photos_order_state on public.work_order_photos(work_order_id, state, created_at);
create index work_order_photos_uploader on public.work_order_photos(uploaded_by);
alter table public.work_order_photos enable row level security;
revoke all on public.work_order_photos from public, anon, authenticated, service_role;
grant select (id, work_order_id, uploaded_by, uploader_name, bytes, width, height, category, description, created_at)
on public.work_order_photos to authenticated;
grant select, insert, update on public.work_order_photos to service_role;
create policy work_order_photos_read on public.work_order_photos for select to authenticated
using (state = 'ready' and exists (select from public.work_orders wo where wo.id = work_order_id));

create function public.work_order_photo_write(
  actor uuid, order_id uuid, photo_id uuid, operation text,
  photo_category text default 'other', photo_description text default '',
  photo_bytes integer default null, photo_width integer default null, photo_height integer default null,
  photo_digest text default null
) returns text language plpgsql security invoker set search_path = '' as $$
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
    person.role in ('technician','shift_technician') and (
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
$$;
revoke all on function public.work_order_photo_write(uuid,uuid,uuid,text,text,text,integer,integer,integer,text) from public, anon, authenticated;
grant execute on function public.work_order_photo_write(uuid,uuid,uuid,text,text,text,integer,integer,integer,text) to service_role;
