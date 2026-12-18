-- Run against the approved backup source and again after restoring the object bytes.
with photos as (
  select p.*,
    'work-orders/' || p.work_order_id || '/' || p.id || '.webp' as path
  from public.work_order_photos p
), objects as (
  select name from storage.objects where bucket_id = 'work-order-photos'
)
select jsonb_build_object(
  'bucket', (select jsonb_build_object('public', public, 'limit', file_size_limit,
    'types', to_jsonb(allowed_mime_types)) from storage.buckets where id = 'work-order-photos'),
  'writes_enabled', (select writes_enabled from public.work_order_photo_settings where singleton),
  'other_object_count', (select count(*) from storage.objects where bucket_id <> 'work-order-photos'),
  'orphan_count', (select count(*) from objects o where not exists (select from photos p where p.path = o.name)),
  'photos', coalesce((select jsonb_agg(jsonb_build_object(
    'path', p.path, 'bytes', p.bytes, 'digest', p.digest, 'state', p.state,
    'present', exists (select from objects o where o.name = p.path)
  ) order by p.path) from photos p), '[]'::jsonb)
);
