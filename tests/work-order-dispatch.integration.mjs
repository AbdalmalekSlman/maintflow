import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const activeStatuses = ['assigned', 'in_progress']
function result(reply) {
  assert.ifError(reply.error)
  return reply.data
}

export async function verifyDispatch({ newClient, anon, seedLegacy, fixturePassword, adminEmail, appUrl, login }) {
  async function session(email) {
    const client = newClient(anon)
    const { user } = result(await client.auth.signInWithPassword({ email, password: fixturePassword }))
    return { client, id: user.id }
  }
  const fixtures = [
    ['manager', '89102'], ['superintendent', '89103'], ['stock_keeper', '89104'],
    ['shift_technician', '89105'], ['technician', '89106'],
  ]
  const people = Object.fromEntries(await Promise.all(fixtures.map(async ([role, number]) => {
    const email = `dispatch-${role}@example.test`
    await seedLegacy(number, email, role, `Dispatch ${role}`)
    return [role, await session(email)]
  })))
  const owner = await session(adminEmail)
  const leader = await session('dispatch-leader@example.test')
  const originalTech = await session('legacy-tech@example.com')
  const db = owner.client
  const asset = result(await db.from('equipment').insert({ name: 'Pressure transmitter', asset_tag: 'PT-11', location: 'Unit A' }).select('id').single())
  assert.equal((await db.from('equipment').insert({ name: 'Duplicate tag', asset_tag: ' pt-11 ' })).error.code, '23505')
  assert.equal((await db.from('equipment').insert({ name: 'Untagged sensor' })).error.code, '23502')
  assert.equal((await db.from('equipment').insert({ asset_tag: '\t \n' })).error.code, '23514')
  const nameless = result(await db.from('equipment').insert([
    { asset_tag: 'UNNAMED-FIXTURE-1' },
    { asset_tag: 'UNNAMED-FIXTURE-2', name: '' },
    { asset_tag: 'UNNAMED-FIXTURE-3', name: ' \t\n ' },
  ]).select('id,name,asset_tag'))
  assert.deepEqual(nameless.map(({ name }) => name), [null, null, null])
  assert.equal((await people.shift_technician.client.from('equipment').insert({ asset_tag: 'UNAUTHORIZED' })).error.code, '42501')

  const titles = result(await db.from('work_order_task_titles').select('title'))
  assert.ok(titles.some(({ title }) => title === 'Calibrate pressure transmitter'))
  assert.ok(titles.some(({ title }) => title === 'Historical loop test'))
  const catalogTitle = 'Calibrate fixture differential transmitter'
  result(await leader.client.from('work_order_task_titles').insert({ title: catalogTitle }))
  assert.equal((await db.from('work_order_task_titles').insert({ title: ` ${catalogTitle.toUpperCase().replaceAll(' ', '  ')} ` })).error.code, '23505')
  assert.equal((await db.from('work_order_task_titles').insert({ title: '\t  ' })).error.code, '23514')
  for (const [role, actor] of Object.entries({ ...people, admin: owner, team_leader: leader })) {
    const dispatch = ['admin', 'superintendent', 'team_leader', 'shift_technician'].includes(role)
    const catalog = result(await actor.client.from('work_order_task_titles').select('title'))
    assert.equal(catalog.some(({ title }) => title === catalogTitle), dispatch, `${role} catalog read`)
    if (!dispatch) assert.equal((await actor.client.from('work_order_task_titles').insert({ title: `Forbidden ${role}` })).error.code, '42501')
  }
  assert.ok((await newClient(anon).from('work_order_task_titles').select('title')).error)

  const order = { title: catalogTitle, created_by: owner.id, team_leader_id: owner.id, assigned_to: people.stock_keeper.id, equipment_id: asset.id }
  assert.equal((await db.from('work_orders').insert({ ...order, equipment_id: null })).error.code, '23514')
  assert.equal((await db.from('work_orders').insert({ ...order, equipment_id: '00000000-0000-0000-0000-000000000000' })).error.code, '23503')
  assert.equal((await db.from('work_orders').insert({ ...order, team_leader_id: people.manager.id })).error.code, '23514')
  assert.equal((await db.from('work_orders').insert({ ...order, assigned_to: people.shift_technician.id })).error.code, '23514')
  const race = await Promise.all([1, 2].map(() => db.from('work_orders').insert(order).select('id').single()))
  const won = race.find((reply) => !reply.error)
  assert.ok(won)
  assert.deepEqual(race.filter((reply) => reply.error).map((reply) => reply.error.code), ['23505'])
  const workOrderId = won.data.id
  const historical = result(await db.from('work_orders').select('id,title,equipment_id,status').eq('status', 'verified_closed').single())
  assert.equal(historical.title, ' Historical  loop test ')
  assert.equal(historical.equipment_id, null)
  assert.deepEqual(result(await db.from('work_order_technicians').select('technician_id,active').eq('work_order_id', historical.id)),
    [{ technician_id: originalTech.id, active: false }])
  result(await db.from('work_orders').update({ description: 'Historical record editable by admin' }).eq('id', historical.id))

  const visible = async (actor, id) => result(await actor.client.from('work_orders').select('id').eq('id', id)).length === 1
  assert.equal(await visible(people.manager, workOrderId), true)
  assert.equal(await visible(people.technician, workOrderId), false)
  assert.equal(await visible(people.stock_keeper, workOrderId), true)
  result(await db.from('work_orders').update({ assigned_to: originalTech.id }).eq('id', workOrderId))
  const released = result(await db.from('work_orders').insert(order).select('id').single())
  result(await db.from('work_orders').update({ assigned_to: null }).eq('id', released.id))
  const reassigned = result(await db.from('work_orders').insert(order).select('id').single())
  result(await db.from('work_orders').update({ status: 'verified_closed' }).eq('id', reassigned.id))
  result(await originalTech.client.from('work_orders').update({ status: 'in_progress' }).eq('id', workOrderId))
  const spare = result(await leader.client.from('inventory').insert({ part_name: 'Fixture spare', part_number: 'FIXTURE-01', stock_quantity: 5 }).select('id').single())
  result(await originalTech.client.rpc('log_work_order_part', { p_work_order_id: workOrderId, p_part_id: spare.id, p_quantity_used: 2 }))
  assert.equal(result(await db.from('inventory').select('stock_quantity').eq('id', spare.id).single()).stock_quantity, 3)
  result(await originalTech.client.from('work_orders').update({ status: 'completed_pending_review' }).eq('id', workOrderId))
  const afterComplete = result(await db.from('work_orders').insert({ ...order, assigned_to: originalTech.id }).select('id').single())
  assert.equal((await leader.client.from('work_orders').update({ status: 'in_progress' }).eq('id', workOrderId)).error.code, '23505')
  result(await db.from('work_orders').update({ assigned_to: null }).eq('id', afterComplete.id))
  result(await leader.client.from('work_orders').update({ status: 'in_progress' }).eq('id', workOrderId))
  result(await leader.client.from('work_orders').update({ status: 'verified_closed' }).eq('id', workOrderId))

  const pm = result(await leader.client.from('pm_schedules').insert({ title: 'Dispatch PM fixture', equipment_id: nameless[0].id,
    frequency: 'monthly', next_due_date: '2030-01-01', status: 'pending_approval' }).select('id').single())
  result(await db.from('pm_schedules').update({ status: 'active' }).eq('id', pm.id))
  const busy = result(await db.from('work_orders').insert({ ...order, title: 'PM: Dispatch PM fixture' }).select('id').single())
  result(await people.shift_technician.client.from('work_orders').insert({ ...order, title: 'Shift self dispatch',
    created_by: people.shift_technician.id, assigned_to: people.shift_technician.id }))
  await verifyTechnicianGroup({ asset, busy, db, leader, owner, people, originalTech, spare, session, seedLegacy, visible })
  const smoke = process.env.MAINTFLOW_PLAYWRIGHT_MODULE
  if (smoke) {
    await verifyDispatchBrowser({ smoke, appUrl, login, fixturePassword, people, db, busy, pm, asset: nameless[0], catalogTitle })
  }
  console.log('Passed work-order, role/RLS, catalog, equipment, concurrency, lifecycle, PM, and inventory fixture checks.')
}

async function verifyTechnicianGroup({ asset, busy, db, leader, owner, people, originalTech, spare, session, seedLegacy, visible }) {
  await seedLegacy('89107', 'dispatch-third@example.test', 'technician', 'Third technician')
  const third = await session('dispatch-third@example.test')
  const stock = people.stock_keeper
  const tech = people.technician
  const base = { p_description: null, p_equipment_id: asset.id, p_team_leader_id: owner.id, p_priority: 'medium' }
  const create = (title, ids, client = db) => client.rpc('create_work_order_with_technicians',
    { ...base, p_title: title, p_technician_ids: ids })
  const edit = (id, previous, ids, client = db) => client.rpc('set_work_order_technicians',
    { p_order_id: id, p_previous_ids: previous, p_technician_ids: ids })
  const orderId = async (title) => result(await db.from('work_orders').select('id').eq('title', title).single()).id
  const members = async (id) => result(await db.from('work_order_technicians').select('technician_id,active').eq('work_order_id', id))
  const status = (id, value, client = db) => client.from('work_orders').update({ status: value }).eq('id', id)
  assert.equal((await create('Duplicate group', [tech.id, tech.id])).error.code, '23514')
  assert.equal((await create('Ineligible group', [tech.id, people.shift_technician.id])).error.code, '23514')
  assert.equal((await create('Busy secondary', [tech.id, stock.id])).error.code, '23505')
  assert.equal(result(await db.from('work_orders').select('id').in('title', ['Duplicate group', 'Ineligible group', 'Busy secondary'])).length, 0)
  result(await status(busy.id, 'verified_closed'))
  result(await create('Group one', [third.id]))
  const one = await orderId('Group one')
  result(await status(one, 'verified_closed'))

  // Different primary technicians race for the same secondary technician.
  const contenders = [['Group race A', [tech.id, third.id]], ['Group race B', [stock.id, third.id]]]
  const results = await Promise.all(contenders.map(([title, ids]) => create(title, ids)))
  assert.deepEqual(results.map((reply) => reply.error?.code ?? 'ok').sort(), ['23505', 'ok'])
  const [title, initial] = contenders[results.findIndex((reply) => !reply.error)]
  const id = await orderId(title)
  assert.equal(result(await db.from('work_orders').select('id').in('title', contenders.map(([name]) => name))).length, 1)
  assert.equal((await members(id)).length, 2)
  assert.equal(await visible(third, id), true)
  assert.equal(await visible(originalTech, id), false)
  assert.equal((await originalTech.client.from('work_order_technicians').select('technician_id').eq('work_order_id', id)).data.length, 0)
  assert.equal((await third.client.from('work_order_technicians').delete().eq('work_order_id', id)).error.code, '42501')
  for (const actor of [tech, people.manager, people.stock_keeper, people.shift_technician]) {
    assert.equal((await edit(id, initial, [], actor.client)).error.code, '42501')
  }
  assert.equal((await people.superintendent.client.rpc('set_work_order_technicians',
    { p_order_id: id, p_previous_ids: [], p_technician_ids: [third.id] })).error.code, 'PT409')
  result(await edit(id, initial, [...initial, originalTech.id], leader.client))
  assert.equal((await members(id)).length, 3)
  result(await third.client.rpc('log_work_order_part', { p_work_order_id: id, p_part_id: spare.id, p_quantity_used: 1 }))
  assert.equal(result(await db.from('inventory').select('stock_quantity').eq('id', spare.id).single()).stock_quantity, 2)
  assert.equal((await edit(id, [...initial, originalTech.id], [third.id, people.manager.id])).error.code, '23514')
  assert.equal((await members(id)).length, 3)
  result(await edit(id, [...initial, originalTech.id], initial))
  assert.equal((await members(id)).length, 2)
  result(await create('Released by edit', [originalTech.id]))
  result(await status(await orderId('Released by edit'), 'verified_closed'))
  result(await status(id, 'completed_pending_review', third.client))
  assert.ok((await members(id)).every((entry) => !entry.active))
  result(await create('Busy on reopening', [third.id]))
  assert.equal((await status(id, 'in_progress', leader.client)).error.code, '23505')
  assert.equal(result(await db.from('work_orders').select('status').eq('id', id).single()).status, 'completed_pending_review')
  result(await status(await orderId('Busy on reopening'), 'verified_closed'))
  result(await status(id, 'in_progress', leader.client))
  assert.ok((await members(id)).every((entry) => entry.active))
  result(await status(id, 'verified_closed'))
  const group = [tech.id, stock.id, third.id, originalTech.id]
  result(await create('Group four', group))
  const four = await orderId('Group four')
  assert.equal((await members(four)).length, 4)
  result(await status(four, 'verified_closed'))
  // Restore the availability setup used by the browser fixture.
  result(await status(busy.id, 'in_progress'))
  console.log('Passed group creation, edit and replay protection, assignment RLS, concurrent secondary conflicts, and lifecycle release checks.')
}

async function verifyDispatchBrowser({ smoke, appUrl, login, fixturePassword, people, db, busy, pm, asset, catalogTitle }) {
  const { chromium } = await import(smoke)
  const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chromium', headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const cookie = await login('7698', fixturePassword)
    await context.addCookies(cookie.split('; ').map((item) => {
      const equals = item.indexOf('=')
      return { url: appUrl, name: item.slice(0, equals), value: item.slice(equals + 1) }
    }))
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(`${appUrl}/dashboard/work-orders?pmSchedule=${pm.id}`)
    const title = page.getByLabel('Task Title (Required)', { exact: true })
    const equipment = page.getByLabel('Target Equipment (Required)', { exact: true })
    const leaders = page.getByLabel('Assign Team Leader (Required)', { exact: true })
    const technicians = page.getByLabel('Add technician', { exact: true })
    const search = page.getByRole('searchbox', { name: 'Search technicians by name or employee number' })
    await leaders.locator('option').filter({ hasText: /7698/ }).waitFor({ state: 'attached' })
    await technicians.locator(`option[value="${people.technician.id}"]`).waitFor({ state: 'attached' })
    assert.equal(await title.inputValue(), 'option:PM: Dispatch PM fixture')
    assert.equal(await equipment.inputValue(), `option:${asset.id}`)
    assert.equal(await technicians.locator(`option[value="${people.stock_keeper.id}"]`).count(), 0)
    assert.equal(await technicians.locator(`option[value="${people.shift_technician.id}"]`).count(), 0)
    result(await db.from('work_orders').update({ status: 'verified_closed' }).eq('id', busy.id))
    await search.focus()
    await technicians.locator(`option[value="${people.stock_keeper.id}"]`).waitFor({ state: 'attached' })
    await page.getByRole('searchbox', { name: 'Search task title' }).fill('calibrate fixture')
    await title.locator('option').filter({ hasText: catalogTitle }).waitFor({ state: 'attached' })
    await title.selectOption('__add__')
    await page.getByLabel('Title', { exact: true }).fill('Browser instrument calibration fixture')
    await page.getByRole('button', { name: 'Save Task Title' }).click()
    await page.getByRole('group', { name: 'New Task Title' }).waitFor({ state: 'detached' })
    assert.equal(await title.inputValue(), 'option:Browser instrument calibration fixture')
    await equipment.selectOption('')
    assert.equal(await equipment.evaluate((element) => element.checkValidity()), false)
    await equipment.selectOption('__add__')
    await page.getByLabel('Asset tag', { exact: true }).fill('BROWSER-PT-FIXTURE')
    await page.getByLabel('Location (optional)', { exact: true }).fill('Browser Bay')
    await page.getByRole('button', { name: 'Save Equipment' }).click()
    await page.getByRole('group', { name: 'New Equipment' }).waitFor({ state: 'detached' })
    const selectedAsset = result(await db.from('equipment').select('id,name').eq('asset_tag', 'BROWSER-PT-FIXTURE').single())
    assert.equal(selectedAsset.name, null)
    assert.equal(await equipment.inputValue(), `option:${selectedAsset.id}`)
    await leaders.selectOption({ label: 'Legacy fixture (7698)' })
    await search.fill('89104')
    await technicians.selectOption(people.stock_keeper.id)
    assert.equal(await technicians.locator(`option[value="${people.stock_keeper.id}"]`).count(), 0)
    await technicians.selectOption(people.technician.id)
    await page.getByText('2 selected', { exact: true }).waitFor()
    const dispatch = page.getByRole('button', { name: 'Dispatch Work Order' })
    await dispatch.evaluate((button) => { button.click(); button.click() })
    await page.getByRole('heading', { name: 'Browser instrument calibration fixture' }).waitFor()
    const created = result(await db.from('work_orders').select('id, equipment_id').eq('title', 'Browser instrument calibration fixture').in('status', activeStatuses))
    assert.deepEqual(created.map((entry) => entry.equipment_id), [selectedAsset.id])
    await page.getByRole('heading', { name: 'Browser instrument calibration fixture' }).click()
    await page.waitForURL(appUrl + '/dashboard/work-orders/' + created[0].id)
    await page.getByRole('paragraph').filter({ hasText: 'BROWSER-PT-FIXTURE — Unnamed Equipment' }).waitFor()
    await page.getByRole('button', { name: 'Change assigned technicians' }).click()
    await page.getByRole('button', { name: 'Remove Dispatch stock_keeper (89104)' }).click()
    await page.getByRole('button', { name: 'Save assignment' }).click()
    await page.getByRole('button', { name: 'Change assigned technicians' }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${appUrl}/dashboard/work-orders`)
    await technicians.locator(`option[value="${people.stock_keeper.id}"]`).waitFor({ state: 'attached' })
    await title.locator('option').filter({ hasText: 'Browser instrument calibration fixture' }).waitFor({ state: 'attached' })
    assert.equal(await technicians.locator(`option[value="${people.technician.id}"]`).count(), 0)
    await page.getByLabel('Filter by technician').selectOption(people.technician.id)
    await page.getByRole('heading', { name: 'Browser instrument calibration fixture' }).waitFor()
    assert.equal(await page.getByRole('heading', { name: 'Shift self dispatch' }).count(), 0)
    await delay(50)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    await page.goto(appUrl + '/dashboard/equipment')
    const registrySearch = page.getByRole('searchbox', { name: 'Search equipment' })
    await registrySearch.fill('  browser-pt-fixture  ')
    await page.getByText('Unnamed Equipment', { exact: true }).waitFor()
    assert.equal(await page.getByRole('row').count(), 2)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByRole('table').getByRole('textbox', { name: 'Equipment name' }).fill('Browser fixture transmitter')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByText('Browser fixture transmitter', { exact: true }).waitFor()
    assert.equal(result(await db.from('equipment').select('id').eq('asset_tag', 'BROWSER-PT-FIXTURE').single()).id, selectedAsset.id)
    assert.equal(result(await db.from('work_orders').select('equipment_id').eq('id', created[0].id).single()).equipment_id, selectedAsset.id)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByRole('table').getByRole('textbox', { name: 'Equipment name' }).fill('')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByText('Unnamed Equipment', { exact: true }).waitFor()
    const registryFilters = page.getByRole('search', { name: 'Equipment register filters' })
    await registrySearch.fill('  browser-pt-  ')
    await registryFilters.getByRole('combobox', { name: 'Name Status' }).selectOption('missing')
    await registryFilters.getByRole('textbox', { name: 'Location' }).fill('Browser Bay')
    await registryFilters.getByRole('combobox', { name: 'Equipment status' }).selectOption('operational')
    await page.getByText('1 matching equipment record', { exact: true }).waitFor()
    await registryFilters.getByRole('combobox', { name: 'Name Status' }).selectOption('named')
    await page.getByText('No matching equipment found. Try a different term or clear the filters.', { exact: true }).waitFor()
    await registryFilters.getByRole('button', { name: 'Clear all filters' }).click()
    await registrySearch.fill('no-such-equipment-fixture')
    await page.getByText('No matching equipment found. Try a different term or clear the filters.', { exact: true }).waitFor()
    await registrySearch.fill('')
    await page.getByText('Pressure transmitter', { exact: true }).waitFor()
    await page.goto(appUrl + '/dashboard/preventive-maintenance')
    const pmAsset = page.getByLabel('Target Equipment', { exact: true })
    await pmAsset.locator('option').filter({ hasText: 'UNNAMED-FIXTURE-1 — Unnamed Equipment' }).waitFor({ state: 'attached' })
    await pmAsset.selectOption(asset.id)
    assert.equal(await pmAsset.inputValue(), asset.id)
    const screenshotDirectory = process.env.MAINTFLOW_SCREENSHOTS
    if (screenshotDirectory) {
      await mkdir(screenshotDirectory, { recursive: true })
      for (const [width, height, size] of [[1440, 1000, 'desktop'], [820, 1100, 'tablet'], [390, 844, 'mobile']]) {
        await page.setViewportSize({ width, height })
        for (const [route, titleText, filename] of [
          ['/dashboard', 'Work Orders', 'dashboard'],
          ['/dashboard/work-orders', 'Browser instrument calibration fixture', 'work-orders'],
          ['/dashboard/equipment', 'BROWSER-PT-FIXTURE', 'equipment'],
        ]) {
          await page.goto(appUrl + route)
          await page.getByText(titleText, { exact: true }).filter({ visible: true }).first().waitFor()
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true,
            `${route} should fit the ${size} viewport`)
          await page.screenshot({
            path: join(screenshotDirectory, `${filename}-${size}.png`),
            animations: 'disabled',
            style: 'nextjs-portal { display: none }',
          })
        }
      }
    }
    await verifyRegistryPagination({ context, appUrl, db, manager: people.manager.client })
    if (process.env.MAINTFLOW_AXE_SCRIPT) {
      await verifyWorkspaceNavigation({ browser, page, appUrl, login, fixturePassword, screenshotDirectory, workOrderId: created[0].id })
    }
    assert.deepEqual(pageErrors, [])
    console.log('Passed desktop and mobile browser dispatch, searchable options, inline creation, auto-selection, duplicate-click protection, and reassignment.')
  } finally {
    await browser.close()
  }
}

async function verifyRegistryPagination({ context, appUrl, db, manager }) {
  const baseline = await db.from('equipment').select('id', { count: 'exact', head: true })
  assert.ifError(baseline.error)
  assert.equal(typeof baseline.count, 'number')
  const assets = Array.from({ length: 1200 }, (_, index) => {
    const number = index + 1
    const suffix = String(number).padStart(4, '0')
    return {
      asset_tag: 'ZZ-PAGE-' + suffix,
      name: number === 1199 ? null : number === 1200 ? 'Pump (A), 50%_* "quoted"' : 'Registry instrument ' + suffix,
      location: number % 2 ? 'Registry Bay A' : 'Registry Bay B',
      status: number % 4 === 0 ? 'under_maintenance' : 'operational',
    }
  })
  for (let index = 0; index < assets.length; index += 100) {
    result(await db.from('equipment').insert(assets.slice(index, index + 100)))
  }
  const fullCount = baseline.count + assets.length
  const managerAsset = result(await manager.from('equipment').select('id').eq('asset_tag', 'ZZ-PAGE-1200').single())
  assert.equal(result(await manager.from('equipment').update({ name: 'Forbidden' }).eq('id', managerAsset.id).select('id')).length, 0)
  assert.equal(result(await manager.from('equipment').delete().eq('id', managerAsset.id).select('id')).length, 0)

  const page = await context.newPage()
  await page.setViewportSize({ width: 1440, height: 900 })
  const ranges = []
  let lastEquipmentResponse
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.pathname === '/rest/v1/equipment') {
      lastEquipmentResponse = { status: response.status(), range: response.headers()['content-range'] }
    }
  })
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && url.pathname === '/rest/v1/equipment') ranges.push(url.searchParams.get('limit'))
  })
  await page.goto(appUrl + '/dashboard/equipment')
  const search = page.getByRole('searchbox', { name: 'Search equipment' })
  const filters = page.getByRole('search', { name: 'Equipment register filters' })
  const pagination = page.getByRole('navigation', { name: 'Equipment pagination' })
  const count = async (number) => {
    try {
      await page.getByText(number + ' matching equipment ' + (number === 1 ? 'record' : 'records'), { exact: true }).waitFor()
    } catch (error) {
      console.error('Registry fixture count failed', { number, lastEquipmentResponse, status: await page.getByRole('status').allTextContents() })
      throw error
    }
  }
  const tags = () => page.locator('tbody tr td:nth-child(2)').allTextContents()
  const previous = pagination.getByRole('button', { name: 'Previous', exact: true })
  const next = pagination.getByRole('button', { name: 'Next', exact: true })
  await search.fill('  zz-page-  ')
  await count(1200)
  assert.equal(await previous.isDisabled(), true)
  const seen = new Set()
  for (let current = 1; current <= 48; current++) {
    await pagination.getByText('Page ' + current + ' of 48', { exact: true }).waitFor()
    await page.getByRole('cell', { name: assets[(current - 1) * 25].asset_tag, exact: true }).waitFor()
    const items = await tags()
    assert.equal(items.length, 25)
    assert.deepEqual(items, assets.slice((current - 1) * 25, current * 25).map(({ asset_tag }) => asset_tag))
    for (const tag of items) seen.add(tag)
    if (current < 48) {
      await next.click()
      await count(1200)
    }
  }
  assert.equal(seen.size, 1200)
  assert.equal(await next.isDisabled(), true)
  assert.equal(await search.inputValue(), '  zz-page-  ')
  await previous.click()
  await count(1200)
  await pagination.getByText('Page 47 of 48', { exact: true }).waitFor()
  await pagination.getByRole('button', { name: 'Page 1', exact: true }).click()
  await count(1200)
  await pagination.getByText('Page 1 of 48', { exact: true }).waitFor()

  await search.fill('  zz-page-1200  ')
  await count(1)
  assert.deepEqual(await tags(), ['ZZ-PAGE-1200'])

  const searchRequests = []
  const delayPreviousSearch = async (route) => {
    const filter = new URL(route.request().url()).searchParams.get('or') ?? ''
    searchRequests.push(filter)
    if (!filter.includes('zz-page-1199')) return route.continue()
    const response = await route.fetch()
    await delay(750)
    await route.fulfill({ response }).catch(() => {})
  }
  await page.route('**/rest/v1/equipment?*', delayPreviousSearch)
  await search.fill('debounce-fixture-absent')
  const previousRequest = page.waitForRequest((request) => request.url().includes('zz-page-1199'))
  await search.fill('zz-page-1199')
  await previousRequest
  await search.fill('zz-page-1200')
  await page.getByRole('cell', { name: 'ZZ-PAGE-1200', exact: true }).waitFor()
  await delay(800)
  assert.deepEqual(await tags(), ['ZZ-PAGE-1200'])
  assert.ok(searchRequests.some((filter) => filter.includes('zz-page-1199')))
  assert.ok(!searchRequests.some((filter) => filter.includes('debounce-fixture-absent')))
  await page.unroute('**/rest/v1/equipment?*', delayPreviousSearch)

  await search.fill('pump (a), 50%_* "quoted"')
  await count(1)
  assert.deepEqual(await tags(), ['ZZ-PAGE-1200'])
  await search.fill('registry bay a')
  await count(600)
  await search.fill('zz-page')
  await filters.getByRole('textbox', { name: 'Location' }).fill('  bAy B  ')
  await filters.getByRole('combobox', { name: 'Equipment status' }).selectOption('under_maintenance')
  await count(300)
  await pagination.getByText('Page 1 of 12', { exact: true }).waitFor()
  await filters.getByRole('button', { name: 'Clear all filters' }).click()
  await count(fullCount)
  assert.equal((await tags()).length, 25)

  await search.fill('zz-page-1200')
  await count(1)
  await filters.getByRole('button', { name: 'Clear search' }).click()
  await count(fullCount)
  await search.fill('zz-page')
  await count(1200)
  await page.getByRole('textbox', { name: 'Equipment Name (Optional)', exact: true }).fill('Registry new item')
  await page.getByRole('textbox', { name: 'Asset Tag', exact: true }).fill('ZZ-PAGE-1201')
  await page.getByRole('textbox', { name: 'Location', exact: true }).first().fill('Registry Bay A')
  await page.getByRole('button', { name: 'Register Equipment' }).click()
  await count(1201)
  await pagination.getByRole('button', { name: 'Page 49', exact: true }).click()
  await count(1201)
  await page.getByRole('cell', { name: 'ZZ-PAGE-1201', exact: true }).waitFor()
  assert.deepEqual(await tags(), ['ZZ-PAGE-1201'])
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('table').getByRole('textbox', { name: 'Equipment name' }).fill('Registry updated item')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Registry updated item', { exact: true }).waitFor()
  result(await db.from('equipment').delete().eq('asset_tag', 'ZZ-PAGE-1201'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await count(1200)
  await pagination.getByText('Page 48 of 48', { exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  assert.ok(ranges.length >= 48 && ranges.every((range) => range === '25'), 'Every registry request must fetch at most 25 rows')
  const pickerLimits = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && url.pathname === '/rest/v1/equipment') pickerLimits.push(url.searchParams.get('limit'))
  })
  const lateAsset = result(await db.from('equipment').select('id').eq('asset_tag', 'ZZ-PAGE-1199').single())
  result(await db.from('equipment').insert({ asset_tag: '00-ZZ-PAGE-1199', name: 'Partial match sorts earlier' }))
  await page.goto(appUrl + '/dashboard/work-orders')
  const picker = page.getByRole('combobox', { name: 'Target Equipment (Required)' })
  const equipmentSearch = page.getByRole('searchbox', { name: 'Search target equipment' })
  const option = (label) => picker.locator('option').filter({ hasText: label })
  await equipmentSearch.fill('zz-page-0001')
  await option('ZZ-PAGE-0001 — Registry instrument 0001').waitFor({ state: 'attached' })
  await equipmentSearch.fill('instrument 0600')
  await option('ZZ-PAGE-0600 — Registry instrument 0600').waitFor({ state: 'attached' })
  await equipmentSearch.fill('registry bay b')
  await option('ZZ-PAGE-0002 — Registry instrument 0002').waitFor({ state: 'attached' })
  await page.getByRole('navigation', { name: 'Target equipment results' }).getByRole('button', { name: 'Next' }).click()
  await option('ZZ-PAGE-0050 — Registry instrument 0050').waitFor({ state: 'attached' })
  await equipmentSearch.fill('  zz-page-1199  ')
  await option('00-ZZ-PAGE-1199 — Partial match sorts earlier').waitFor({ state: 'attached' })
  assert.equal((await picker.locator('option').allTextContents())[1], 'ZZ-PAGE-1199 — Unnamed Equipment')
  await picker.selectOption('option:' + lateAsset.id)
  await equipmentSearch.fill('does-not-match-any-equipment')
  await page.getByText('No equipment matches your search.', { exact: true }).waitFor()
  assert.equal(await picker.inputValue(), 'option:' + lateAsset.id)
  await picker.selectOption('__add__')
  await page.getByLabel('Asset tag', { exact: true }).fill('zz-page-1199')
  await page.getByRole('button', { name: 'Save Equipment', exact: true }).click()
  await page.getByRole('button', { name: 'Select existing equipment' }).click()
  assert.equal(await picker.inputValue(), 'option:' + lateAsset.id)
  assert.equal(result(await db.from('equipment').select('id').eq('asset_tag', 'ZZ-PAGE-1199')).length, 1)
  assert.ok(pickerLimits.length >= 8 && pickerLimits.every((limit) => limit !== null && Number(limit) <= 25))
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await page.close()
  console.log('Passed server-side dispatch equipment search, exact-match ranking, loading and paging, NULL names, duplicate recovery, and mobile layout.')
  console.log('Passed 1200-row registry search, filters, stable 25-row pages, counts, create/edit/delete refresh, and management RLS.')
}

async function verifyWorkspaceNavigation({ browser, page, appUrl, login, fixturePassword, screenshotDirectory, workOrderId }) {
  const cases = [
    ['7698', true, true, true], ['89102', true, true, false], ['89103', true, true, false],
    ['89101', true, false, false], ['89106', false, false, false], ['89105', false, false, false],
    ['89104', false, false, false],
  ]
  for (const [employee, analytics, users, resets] of cases) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    try {
      const cookie = await login(employee, fixturePassword)
      await context.addCookies(cookie.split('; ').map((item) => {
        const equals = item.indexOf('=')
        return { url: appUrl, name: item.slice(0, equals), value: item.slice(equals + 1) }
      }))
      const rolePage = await context.newPage()
      await rolePage.goto(appUrl + '/dashboard')
      const nav = rolePage.getByRole('navigation', { name: 'Main navigation' })
      await nav.getByRole('link', { name: 'Inventory', exact: true }).waitFor()
      for (const [label, expected] of [['Analytics', analytics], ['User Management', users], ['Password Reset Requests', resets]]) {
        assert.equal(await nav.getByRole('link', { name: label, exact: true }).count(), Number(expected), `${employee}: ${label}`)
      }
    } finally {
      await context.close()
    }
  }

  const lockedContext = await browser.newContext()
  try {
    const cookie = await login('89002', fixturePassword)
    await lockedContext.addCookies(cookie.split('; ').map((item) => {
      const equals = item.indexOf('=')
      return { url: appUrl, name: item.slice(0, equals), value: item.slice(equals + 1) }
    }))
    const locked = await lockedContext.newPage()
    await locked.goto(appUrl + '/dashboard/work-orders')
    await locked.getByRole('heading', { name: 'My Account', exact: true }).waitFor()
    assert.match(locked.url(), /passwordChange=required/)
    assert.equal(await locked.getByRole('navigation', { name: 'Main navigation' }).count(), 0)
  } finally {
    await lockedContext.close()
  }

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(appUrl + '/dashboard/work-orders')
  const desktopNav = page.getByRole('navigation', { name: 'Main navigation' })
  await desktopNav.getByRole('link', { name: 'Equipment', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await desktopNav.getByRole('link', { name: 'Equipment', exact: true }).press('Enter')
  await page.getByRole('heading', { name: 'Equipment Registry' }).waitFor()
  assert.equal(await desktopNav.getByRole('link', { name: 'Equipment', exact: true }).getAttribute('aria-current'), 'page')
  assert.equal(await page.getByRole('button', { name: 'Expand sidebar' }).getAttribute('aria-expanded'), 'false')
  await page.getByRole('button', { name: 'Expand sidebar' }).click()

  const routes = [
    ['dashboard', 'Dashboard'], ['dashboard/work-orders', 'Work Orders'], ['dashboard/equipment', 'Equipment Registry'],
    ['dashboard/inventory', 'Spare Parts Inventory'], ['dashboard/preventive-maintenance', 'Preventive Maintenance'],
    ['dashboard/users', 'User Management'], ['dashboard/analytics', 'Plant Performance Analytics'],
    ['dashboard/account', 'My Account'], ['dashboard/password-reset-requests', 'Password Reset Requests'],
    [`dashboard/work-orders/${workOrderId}`, 'Browser instrument calibration fixture'],
  ]
  const accessibilityFindings = []
  async function audit(label) {
    await page.addScriptTag({ path: process.env.MAINTFLOW_AXE_SCRIPT })
    const results = await page.evaluate(async () => window.axe.run({ exclude: [['nextjs-portal']] }, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
    }))
    accessibilityFindings.push(...results.violations.map(({ id, nodes }) =>
      `${label} ${id} ${nodes.map(({ target }) => target.join(' ')).join(', ')}`))
  }

  for (const [path, title] of routes) {
    await page.goto(`${appUrl}/${path}`)
    await page.getByRole('heading', { name: title, exact: true, level: 1 }).waitFor()
    await audit(path)
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(appUrl + '/dashboard/work-orders')
  const menuButton = page.getByRole('button', { name: 'Open navigation' })
  await menuButton.press('Enter')
  const drawer = page.getByRole('dialog', { name: 'MaintFlow navigation' })
  await drawer.waitFor()
  assert.equal(await drawer.getByRole('link', { name: 'Work Orders', exact: true }).getAttribute('aria-current'), 'page')
  if (screenshotDirectory) {
    await page.screenshot({
      path: join(screenshotDirectory, 'navigation-mobile.png'),
      animations: 'disabled',
      style: 'nextjs-portal { display: none }',
    })
  }
  await audit('mobile navigation')
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  assert.equal(await menuButton.evaluate((button) => document.activeElement === button), true)
  await menuButton.click()
  await drawer.getByRole('link', { name: 'Inventory', exact: true }).click()
  await page.getByRole('heading', { name: 'Spare Parts Inventory' }).waitFor()
  await drawer.waitFor({ state: 'hidden' })
  assert.deepEqual(accessibilityFindings, [], accessibilityFindings.join('\n'))
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('heading', { name: 'MaintFlow CMMS' }).waitFor()
  await page.goto(appUrl + '/dashboard/work-orders')
  await page.getByRole('heading', { name: 'MaintFlow CMMS' }).waitFor()
  console.log('Passed navigation for seven roles, direct module links, sidebar persistence, keyboard drawer controls, and axe checks.')
}
