import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'

export async function verifyWorkOrderPhotos({ admin, api, login, seedLegacy, newClient, anon, adminEmail, fixturePassword,
  appUrl, unavailableStoragePaths, service, supabaseUrl }) {
  const identities = [
    ['89200', 'photo-leader', 'team_leader'],
    ['89201', 'photo-first', 'technician'],
    ['89202', 'photo-second', process.env.MAINTFLOW_TEST_CONTRACTORS === '1' ? 'contractor_engineer' : 'technician'],
    ['89203', 'photo-unassigned', process.env.MAINTFLOW_TEST_CONTRACTORS === '1' ? 'contractor_engineer' : 'technician'],
    ['89204', 'photo-other-leader', 'team_leader'],
    ['89205', 'photo-manager', 'manager'],
    ['89206', 'photo-stock', 'stock_keeper'],
    ['89207', 'photo-superintendent', 'superintendent'],
    ['89208', 'photo-shift', 'shift_technician'],
  ]
  const actors = {}
  for (const [number, key, role] of identities) {
    const email = key + '@example.test'
    const id = await seedLegacy(number, email, role, key)
    actors[key] = { id, email, cookie: await login(number, fixturePassword) }
  }
  const owner = newClient(anon)
  assert.ifError((await owner.auth.signInWithPassword({ email: adminEmail, password: fixturePassword })).error)
  const adminCookie = await login('7698', fixturePassword)
  const asset = await owner.from('equipment').insert({ asset_tag: 'PHOTO-FIXTURE' }).select('id').single()
  assert.ifError(asset.error)
  const created = await owner.rpc('create_work_order_with_technicians', {
    p_title: 'Disposable photo fixture', p_description: null, p_equipment_id: asset.data.id,
    p_team_leader_id: actors['photo-leader'].id, p_priority: 'medium',
    p_technician_ids: [actors['photo-first'].id, actors['photo-second'].id],
  })
  assert.ifError(created.error)
  const orderQuery = await owner.from('work_orders').select('id').eq('equipment_id', asset.data.id).single()
  assert.ifError(orderQuery.error)
  const order = orderQuery.data.id
  const base = '/api/work-orders/' + order + '/photos'
  const path = (photo, query = '') => base + '?photo=' + photo + query
  const list = async (cookie, status = 200) => (await api(base, { headers: { cookie } }, status)).json()
  const original = sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#448877' } })
  const jpeg = await original.clone().withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const png = await original.clone().png().toBuffer()
  const webp = await original.clone().webp().toBuffer()
  const first = actors['photo-first'].cookie
  const second = actors['photo-second'].cookie
  const leader = actors['photo-leader'].cookie
  const upload = (cookie, body, status, id = randomUUID(), extra = {}) =>
    api(path(id), { method: 'POST', headers: { cookie, origin: appUrl, ...extra }, body }, status)
  const change = (cookie, id, method, status, body) => api(path(id), {
    method, headers: { cookie, origin: appUrl, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }, status)

  assert.equal((await list(first)).photos.length, 0)
  await list('', 404)
  await list(actors['photo-unassigned'].cookie, 404)
  for (const key of ['photo-unassigned', 'photo-shift']) await upload(actors[key].cookie, jpeg, 404)
  for (const key of ['photo-other-leader', 'photo-manager', 'photo-stock']) await upload(actors[key].cookie, jpeg, 403)
  await upload(first, jpeg, 403, randomUUID(), { origin: 'https://example.invalid' })
  await upload(first, Buffer.from('<svg/>'), 422)
  await upload(first, jpeg.subarray(0, 100), 422)
  await upload(first, Buffer.alloc(1_000_001), 413)
  await upload(first, png, 400, randomUUID(), { 'x-photo-category': 'unknown' })
  const id = randomUUID()
  unavailableStoragePaths.add(id + '.webp')
  await upload(first, jpeg, 503, id)
  assert.equal((await list(first)).photos.length, 0)
  await api(path(id), { headers: { cookie: first } }, 404)
  unavailableStoragePaths.delete(id + '.webp')
  await upload(first, jpeg, 201, id)
  await upload(first, jpeg, 200, id)
  const secondPhoto = randomUUID()
  await upload(second, png, 201, secondPhoto, { 'x-photo-category': 'fault', 'x-photo-description': 'Fixture' })
  await upload(leader, webp, 201)
  await upload(actors['photo-superintendent'].cookie, webp, 201)
  await upload(adminCookie, webp, 201)
  const photos = (await list(actors['photo-stock'].cookie)).photos
  assert.equal(photos.length, 5)
  assert.equal(photos.find((row) => row.id === id).category, 'other')
  assert.equal(photos.find((row) => row.id === secondPhoto).uploaded_by, actors['photo-second'].id)
  const downloaded = await api(path(id), { headers: { cookie: second } }, 200)
  assert.equal(downloaded.headers.get('cache-control'), 'private, no-store')
  const metadata = await sharp(await downloaded.arrayBuffer()).metadata()
  assert.deepEqual([metadata.format, metadata.width, metadata.height, metadata.exif], ['webp', 960, 1920, undefined])
  const thumbnail = await api(path(id, '&thumbnail=1'), { headers: { cookie: leader } }, 200)
  assert.equal((await sharp(await thumbnail.arrayBuffer()).metadata()).height, 480)
  await api(path(id), { headers: { cookie: actors['photo-unassigned'].cookie } }, 404)

  const authenticated = newClient(anon)
  assert.ifError((await authenticated.auth.signInWithPassword({ email: actors['photo-first'].email, password: fixturePassword })).error)
  const object = 'work-orders/' + order + '/' + id + '.webp'
  assert.ok((await authenticated.storage.from('work-order-photos').download(object)).error)
  assert.ok((await authenticated.storage.from('work-order-photos').createSignedUrl(object, 60)).error)
  assert.ok((await authenticated.storage.from('work-order-photos').upload(object + '.forged', webp, { contentType: 'image/webp' })).error)
  assert.ok((await authenticated.rpc('work_order_photo_write', {
    actor: actors['photo-leader'].id, order_id: order, photo_id: id, operation: 'remove',
  })).error)

  await change(second, id, 'PATCH', 403, { category: 'after', description: 'Forbidden' })
  await change(first, id, 'PATCH', 200, { category: 'after', description: 'Verified fixture' })
  await change(second, id, 'DELETE', 403)
  await change(leader, secondPhoto, 'DELETE', 200)
  await api(path(secondPhoto), { headers: { cookie: first } }, 404)
  const audit = await admin.from('work_order_photos').select('state,deleted_at,deleted_by').eq('id', secondPhoto).single()
  assert.ifError(audit.error)
  assert.equal(audit.data.state, 'deleted')
  assert.equal(audit.data.deleted_by, actors['photo-leader'].id)
  assert.ok(audit.data.deleted_at)

  if (process.env.MAINTFLOW_PHOTO_EVIDENCE) {
    const scratch = await mkdtemp(join(tmpdir(), 'maintflow-photo-recovery-'))
    try {
      const rows = await admin.from('work_order_photos').select('id,work_order_id,bytes,digest,state')
      assert.ifError(rows.error)
      const inventory = join(scratch, 'photo-inventory.json')
      await writeFile(inventory, JSON.stringify({
        bucket: { public: false, limit: 1_000_000, types: ['image/webp'] },
        other_object_count: 0, orphan_count: 0,
        photos: rows.data.map(({ id, work_order_id, bytes, digest, state }) => ({
          path: 'work-orders/' + work_order_id + '/' + id + '.webp', bytes, digest, state, present: true,
        })),
      }))
      for (const mode of ['export', 'verify']) {
        await new Promise((resolve, reject) => {
          const job = spawn('python3', ['deployment/pull/work-order-photo-backup.py', mode, inventory, join(scratch, 'photos'),
            '--endpoint', supabaseUrl], { stdio: ['pipe', 'inherit', 'inherit'] })
          job.stdin.end(service + '\n')
          job.on('error', reject)
          job.on('exit', (code) => code === 0 ? resolve() : reject(new Error('Fixture photo recovery failed: ' + mode)))
        })
      }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  if (process.env.MAINTFLOW_PLAYWRIGHT_MODULE) {
    const { chromium } = await import(process.env.MAINTFLOW_PLAYWRIGHT_MODULE)
    const browser = await chromium.launch()
    const evidence = process.env.MAINTFLOW_PHOTO_EVIDENCE
    if (evidence) await mkdir(evidence, { recursive: true })
    const capture = async (surface, name) => {
      if (evidence) await surface.screenshot({ path: join(evidence, name + '.png') })
    }
    try {
      for (const [viewport, label] of [[{ width: 1366, height: 900 }, 'desktop'], [{ width: 390, height: 844 }, 'mobile']]) {
        const context = await browser.newContext({ viewport, isMobile: label === 'mobile', hasTouch: label === 'mobile' })
        await context.addCookies(first.split('; ').map((cookie) => ({
          name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: appUrl,
        })))
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', (error) => errors.push(error.message))
        await page.goto(appUrl + '/dashboard/work-orders/' + order)
        const section = page.getByRole('region', { name: /Work Order Photos/ })
        await section.getByRole('button', { name: 'Add Photos' }).click()
        assert.equal(await section.locator('input[capture]').getAttribute('capture'), 'environment')
        await section.locator('input[multiple]').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: png })
        await section.getByAltText('Selected photo preview').waitFor()
        await capture(section, 'photo-upload-' + label)
        await section.getByRole('button', { name: 'Upload Photos' }).click()
        await section.getByAltText('Selected photo preview').waitFor({ state: 'detached' })
        assert.equal((await list(first)).photos.length, label === 'desktop' ? 5 : 6)
        const firstPhoto = section.getByRole('button', { name: /Open photo/ }).first()
        await firstPhoto.scrollIntoViewIfNeeded()
        await firstPhoto.locator('img').evaluate((image) => image.decode())
        await capture(section, 'photo-gallery-' + label)
        await firstPhoto.click()
        const viewer = page.getByRole('dialog', { name: 'Work order photo viewer' })
        await viewer.getByRole('link', { name: 'Download' }).waitFor()
        const originalHref = await viewer.getByRole('link', { name: 'Download' }).getAttribute('href')
        await page.keyboard.press('ArrowRight')
        assert.notEqual(await viewer.getByRole('link', { name: 'Download' }).getAttribute('href'), originalHref)
        await viewer.getByRole('img').evaluate((image) => image.decode())
        await capture(viewer, 'photo-viewer-' + label)
        await page.keyboard.press('Escape')
        await viewer.waitFor({ state: 'hidden' })
        assert.deepEqual(errors, [])
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
        await context.close()
      }
      const context = await browser.newContext({ viewport: { width: 1024, height: 550 } })
      const unauthorized = actors['photo-unassigned'].cookie
      await context.addCookies(unauthorized.split('; ').map((cookie) => ({
        name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: appUrl,
      })))
      const page = await context.newPage()
      assert.equal((await page.goto(appUrl + path(id))).status(), 404)
      await capture(page, 'photo-access-denied')
      await context.close()
    } finally {
      await browser.close()
    }
    console.log('Passed desktop and touch-viewport upload, preview, gallery, and keyboard viewer.')
  }

  const closed = await owner.from('work_orders').update({ status: 'verified_closed' }).eq('id', order)
  assert.ifError(closed.error)
  await upload(leader, jpeg, 409)
  await change(adminCookie, id, 'DELETE', 409)
  await api(path(id), { headers: { cookie: leader } }, 200)
  assert.equal((await list(leader)).photos.length, process.env.MAINTFLOW_PLAYWRIGHT_MODULE ? 6 : 4)
  console.log('Passed authorized photo uploads, retry identity, JPEG orientation, PNG/WebP, private thumbnails, attachment RLS, deletion audit, and closed-order protection.')
}
