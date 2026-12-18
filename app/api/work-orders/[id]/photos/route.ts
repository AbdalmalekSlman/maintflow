import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { createAdminClient } from '@/utils/supabase/admin'
import { verifyUserRole } from '@/utils/supabase/auth-guard'
import { isTrustedRequestOrigin } from '@/utils/auth/request-origin'
import { optimizeWorkOrderPhoto } from '@/lib/optimize-work-order-photo'
import { PHOTO_CATEGORIES, PHOTO_LIMIT, PHOTO_UPLOAD_BYTES } from '@/lib/work-order-photos'

type Context = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BUCKET = 'work-order-photos'
const PRIVATE = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const columns = 'id, uploaded_by, uploader_name, created_at, category, description'
let processing = false

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: PRIVATE })
}

function failure(error: string, status: number) {
  return json({ error }, status)
}

function objectPath(order: string, photo: string) {
  return `work-orders/${order}/${photo}.webp`
}

async function access({ params }: Context) {
  const { id } = await params
  if (process.env.MAINTFLOW_WORK_ORDER_PHOTOS_ENABLED === '0' || !UUID.test(id)) return null
  const session = await verifyUserRole(['admin', 'manager', 'superintendent', 'team_leader', 'shift_technician', 'stock_keeper', 'technician'])
    .catch(() => null)
  if (!session) return null
  const { data } = await session.supabase.from('work_orders').select('id').eq('id', id).maybeSingle()
  return data ? { ...session, id, admin: createAdminClient() } : null
}

function outcome(state: string | null) {
  if (state === 'denied') return failure('You cannot change photos on this work order.', 403)
  if (state === 'locked') return failure('Photos are locked while this work order is under review or closed.', 409)
  if (state === 'paused') return failure('Changes to work order photos are temporarily paused.', 503)
  if (state === 'limit') return failure('This work order has reached the 20-photo limit.', 409)
  if (state === 'capacity') return failure('Work order photo storage has reached its limit.', 409)
  if (state === 'conflict') return failure('This upload ID already belongs to a different attachment.', 409)
  return failure('Unable to save the photo. Retry the same attachment.', 503)
}

function validMetadata(category: string, description: string) {
  return Object.hasOwn(PHOTO_CATEGORIES, category) && description.length <= 500
}

async function readBody(request: Request, limit: number) {
  if (Number(request.headers.get('content-length')) > limit || !request.body) return null
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

export async function GET(request: Request, context: Context) {
  const session = await access(context)
  if (!session) return failure('Work order photos are unavailable.', 404)
  const query = new URL(request.url).searchParams
  const photo = query.get('photo')
  if (!photo) {
    const [list, permission] = await Promise.all([
      session.supabase.from('work_order_photos').select(columns).eq('work_order_id', session.id)
        .order('created_at').order('id').limit(PHOTO_LIMIT),
      session.admin.rpc('work_order_photo_write', {
        actor: session.user.id, order_id: session.id, photo_id: session.id, operation: 'capability',
      }),
    ])
    if (list.error || permission.error) return failure('Unable to load work order photos.', 503)
    return json({ photos: list.data, permission: permission.data, viewer: session.user.id })
  }
  if (!UUID.test(photo)) return failure('Photo unavailable.', 404)
  const { data: visible } = await session.supabase.from('work_order_photos').select('id')
    .eq('work_order_id', session.id).eq('id', photo).maybeSingle()
  if (!visible) return failure('Photo unavailable.', 404)
  const { data } = await session.admin.storage.from(BUCKET).download(objectPath(session.id, photo))
  if (!data) return failure('Photo unavailable.', 404)
  const preview = query.get('thumbnail') === '1'
  const headers = { ...PRIVATE, 'Content-Type': 'image/webp' }
  if (!preview) return new Response(data, { headers })
  try {
    const resized = await sharp(await data.arrayBuffer(), { limitInputPixels: 1920 ** 2 })
      .resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer()
    return new Response(new Uint8Array(resized), { headers })
  } catch {
    return failure('Photo preview unavailable.', 404)
  }
}

export async function POST(request: Request, context: Context) {
  if (!isTrustedRequestOrigin(request)) return failure('Invalid request origin.', 403)
  const session = await access(context)
  if (!session) return failure('Work order photos are unavailable.', 404)
  const query = new URL(request.url).searchParams
  const photo = query.get('photo')
  const category = request.headers.get('x-photo-category') ?? 'other'
  let description: string
  try { description = decodeURIComponent(request.headers.get('x-photo-description') ?? '').trim() }
  catch { return failure('Invalid photo description.', 400) }
  if (!photo || !UUID.test(photo) || !validMetadata(category, description)) return failure('Invalid photo details.', 400)
  const args = { actor: session.user.id, order_id: session.id, photo_id: photo }
  const permission = await session.admin.rpc('work_order_photo_write', { ...args, operation: 'capability' })
  if (permission.data !== 'manage' && permission.data !== 'own') return outcome(permission.data)
  if (processing) return failure('The image processor is busy. Retry in a moment.', 429)
  processing = true
  try {
    const content = await readBody(request, PHOTO_UPLOAD_BYTES)
    if (!content) return failure('The upload exceeds 1 MB.', 413)
    let image
    try { image = await optimizeWorkOrderPhoto(content) }
    catch { return failure('Choose a readable, still JPEG, PNG or WebP within the photo limits. Convert HEIC photos to JPEG first.', 422) }
    const photo_digest = createHash('sha256').update(image.data).digest('hex')
    const reserved = await session.admin.rpc('work_order_photo_write', {
      ...args, operation: 'reserve', photo_digest, photo_category: category, photo_description: description,
      photo_bytes: image.data.length, photo_width: image.info.width, photo_height: image.info.height,
    })
    if (reserved.data === 'ready') return json({ id: photo })
    if (reserved.data !== 'pending') return outcome(reserved.data)
    const bucket = session.admin.storage.from(BUCKET)
    const path = objectPath(session.id, photo)
    const stored = await bucket.upload(path, image.data, { contentType: 'image/webp', upsert: false, cacheControl: '0' })
    if (stored.error) {
      // An interrupted request may already have written the immutable object.
      const prior = await bucket.download(path)
      if (!prior.data || createHash('sha256').update(Buffer.from(await prior.data.arrayBuffer())).digest('hex') !== photo_digest) {
        return outcome(null)
      }
    }
    const finished = await session.admin.rpc('work_order_photo_write', { ...args, operation: 'finish', photo_digest })
    return finished.data === 'ready' ? json({ id: photo }, 201) : outcome(finished.data)
  } catch {
    return outcome(null)
  } finally {
    processing = false
  }
}

async function change(request: Request, context: Context, operation: 'edit' | 'remove') {
  if (!isTrustedRequestOrigin(request)) return failure('Invalid request origin.', 403)
  const session = await access(context)
  if (!session) return failure('Work order photos are unavailable.', 404)
  const photo_id = new URL(request.url).searchParams.get('photo')
  if (!photo_id || !UUID.test(photo_id)) return failure('Invalid photo.', 400)
  let photo_category = 'other'
  let photo_description = ''
  if (operation === 'edit') {
    try {
      const content = await readBody(request, 4096)
      if (!content) return failure('Invalid photo details.', 400)
      const body = JSON.parse(content.toString('utf8'))
      if (typeof body.category !== 'string' || typeof body.description !== 'string') return failure('Invalid photo details.', 400)
      photo_category = body.category
      photo_description = body.description.trim()
      if (!validMetadata(photo_category, photo_description)) return failure('Invalid photo details.', 400)
    } catch { return failure('Invalid photo details.', 400) }
  }
  const result = await session.admin.rpc('work_order_photo_write', {
    actor: session.user.id, order_id: session.id, photo_id, operation, photo_category, photo_description,
  })
  return result.data === 'ok' ? json({ id: photo_id }) : outcome(result.data)
}

export function PATCH(request: Request, context: Context) { return change(request, context, 'edit') }
export function DELETE(request: Request, context: Context) { return change(request, context, 'remove') }
