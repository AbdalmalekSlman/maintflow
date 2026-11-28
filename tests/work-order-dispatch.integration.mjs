import assert from 'node:assert/strict'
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
  result(await db.from('equipment').insert({ name: 'Untagged sensor', location: 'Line 1' }))
  assert.equal((await db.from('equipment').insert({ name: ' untagged  SENSOR ', location: 'Line  1' })).error.code, '23505')
  assert.ok((await people.shift_technician.client.from('equipment').insert({ name: 'Unauthorized' })).error)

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

  const pm = result(await leader.client.from('pm_schedules').insert({ title: 'Dispatch PM fixture', equipment_id: asset.id,
    frequency: 'monthly', next_due_date: '2030-01-01', status: 'pending_approval' }).select('id').single())
  result(await db.from('pm_schedules').update({ status: 'active' }).eq('id', pm.id))
  const busy = result(await db.from('work_orders').insert({ ...order, title: 'PM: Dispatch PM fixture' }).select('id').single())
  result(await people.shift_technician.client.from('work_orders').insert({ ...order, title: 'Shift self dispatch',
    created_by: people.shift_technician.id, assigned_to: people.shift_technician.id }))
  const smoke = process.env.MAINTFLOW_PLAYWRIGHT_MODULE
  if (smoke) {
    await verifyDispatchBrowser({ smoke, appUrl, login, fixturePassword, people, db, busy, pm, asset, catalogTitle })
  }
  console.log('Passed work-order, role/RLS, catalog, equipment, concurrency, lifecycle, PM, and inventory fixture checks.')
}

async function verifyDispatchBrowser({ smoke, appUrl, login, fixturePassword, people, db, busy, pm, asset, catalogTitle }) {
  const { chromium } = await import(smoke)
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const cookie = await login('7698', fixturePassword)
    await context.addCookies(cookie.split('; ').map((item) => {
      const equals = item.indexOf('=')
      return { url: appUrl, name: item.slice(0, equals), value: item.slice(equals + 1) }
    }))
    const page = await context.newPage()
    await page.goto(`${appUrl}/dashboard/work-orders?pmSchedule=${pm.id}`)
    const title = page.getByLabel('Task Title (Required)', { exact: true })
    const equipment = page.getByLabel('Target Equipment (Required)', { exact: true })
    const leaders = page.getByLabel('Assign Team Leader (Required)', { exact: true })
    const technicians = page.getByLabel('Assign Technician (Required)', { exact: true })
    await leaders.locator('option').filter({ hasText: /7698/ }).waitFor({ state: 'attached' })
    await technicians.locator(`option[value="${people.technician.id}"]`).waitFor({ state: 'attached' })
    assert.equal(await title.inputValue(), 'option:PM: Dispatch PM fixture')
    assert.equal(await equipment.inputValue(), `option:${asset.id}`)
    assert.equal(await technicians.locator(`option[value="${people.stock_keeper.id}"]`).count(), 0)
    assert.equal(await technicians.locator(`option[value="${people.shift_technician.id}"]`).count(), 0)
    result(await db.from('work_orders').update({ status: 'verified_closed' }).eq('id', busy.id))
    await technicians.focus()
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
    await page.getByLabel('Equipment name', { exact: true }).fill('Browser fixture transmitter')
    await page.getByLabel('Asset tag (optional)', { exact: true }).fill('BROWSER-PT-FIXTURE')
    await page.getByRole('button', { name: 'Save Equipment' }).click()
    await page.getByRole('group', { name: 'New Equipment' }).waitFor({ state: 'detached' })
    const selectedAsset = result(await db.from('equipment').select('id').eq('asset_tag', 'BROWSER-PT-FIXTURE').single())
    assert.equal(await equipment.inputValue(), `option:${selectedAsset.id}`)
    await leaders.selectOption({ label: 'Legacy fixture (7698)' })
    await technicians.selectOption(people.stock_keeper.id)
    const dispatch = page.getByRole('button', { name: 'Dispatch Work Order' })
    await dispatch.evaluate((button) => { button.click(); button.click() })
    await page.getByRole('heading', { name: 'Browser instrument calibration fixture' }).waitFor()
    const created = result(await db.from('work_orders').select('id, equipment_id').eq('title', 'Browser instrument calibration fixture').in('status', activeStatuses))
    assert.deepEqual(created.map((entry) => entry.equipment_id), [selectedAsset.id])
    await page.getByRole('heading', { name: 'Browser instrument calibration fixture' }).click()
    await page.getByRole('button', { name: 'Change technician assignment' }).click()
    const editor = page.getByLabel('Technician', { exact: true })
    await editor.locator(`option[value="${people.technician.id}"]`).waitFor({ state: 'attached' })
    assert.equal(await editor.inputValue(), people.stock_keeper.id)
    await editor.selectOption(people.technician.id)
    await page.getByRole('button', { name: 'Save assignment' }).click()
    await page.getByRole('button', { name: 'Change technician assignment' }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${appUrl}/dashboard/work-orders`)
    await technicians.locator(`option[value="${people.stock_keeper.id}"]`).waitFor({ state: 'attached' })
    await title.locator('option').filter({ hasText: 'Browser instrument calibration fixture' }).waitFor({ state: 'attached' })
    assert.equal(await technicians.locator(`option[value="${people.technician.id}"]`).count(), 0)
    await delay(50)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    console.log('Passed desktop and mobile browser dispatch, searchable options, inline creation, auto-selection, duplicate-click protection, and reassignment.')
  } finally {
    await browser.close()
  }
}
