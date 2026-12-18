import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

export async function verifyContractorEngineer({ admin, api, login, newClient, anon, adminEmail, fixturePassword, appUrl, post, expectedAuthEmail }) {
  const owner = newClient(anon)
  assert.ifError((await owner.auth.signInWithPassword({ email: adminEmail, password: fixturePassword })).error)
  const ownerId = (await owner.auth.getUser()).data.user.id
  const ownerCookie = await login('7698', fixturePassword)
  const password = 'Permanent-contractor-fixture-51!'
  const members = {}
  for (const [label, number, role] of [
    ['contractor', '89300', 'contractor_engineer'],
    ['technician', '89301', 'technician'],
    ['unassigned', '89302', 'contractor_engineer'],
  ]) {
    const input = { employee_number: number, password: fixturePassword, role, full_name: 'Fixture ' + label }
    const { userId } = await (await post('/api/users', input, 200, ownerCookie)).json()
    const temporaryCookie = await login(number, fixturePassword)
    await api('/dashboard/work-orders', { headers: { cookie: temporaryCookie } }, 307)
    await post('/api/auth/change-password', { currentPassword: fixturePassword, newPassword: password, confirmPassword: password }, 200, temporaryCookie)
    const cookie = await login(number, password)
    const client = newClient(anon)
    assert.ifError((await client.auth.signInWithPassword({ email: expectedAuthEmail(number), password })).error)
    assert.equal((await client.rpc('get_user_role')).data, role)
    await post('/api/users', input, 403, cookie)
    const promote = await client.from('users').update({ role: 'admin' }).eq('id', userId).select('role')
    assert.ok(promote.error || promote.data.length === 0)
    assert.equal((await client.rpc('get_user_role')).data, role)
    const dashboard = await api('/dashboard', { headers: { cookie } }, 200)
    if (label === 'contractor') assert.match(await dashboard.text(), /Contractor Engineer/)
    members[label] = { id: userId, client, cookie }
  }

  const equipment = await owner.from('equipment').insert({ asset_tag: 'CONTRACTOR-FIXTURE' }).select('id').single()
  assert.ifError(equipment.error)
  const part = await owner.from('inventory').insert({
    part_number: 'CONTRACTOR-FIXTURE', part_name: 'Contractor fixture part', stock_quantity: 5,
  }).select('id').single()
  assert.ifError(part.error)
  const { contractor, technician, unassigned } = members
  const create = (title, ids, client = owner, leader = ownerId) => client.rpc('create_work_order_with_technicians', {
    p_title: title, p_equipment_id: equipment.data.id, p_team_leader_id: leader,
    p_description: null, p_priority: 'medium', p_technician_ids: ids,
  })
  assert.ok((await create('Unauthorised dispatch', [unassigned.id], contractor.client)).error)
  assert.ok((await create('Invalid leader', [technician.id], owner, contractor.id)).error)
  assert.ifError((await create('Contractor shared fixture', [technician.id, contractor.id])).error)
  const shared = await owner.from('work_orders').select('id').eq('title', 'Contractor shared fixture').single()
  assert.ifError(shared.error)
  const id = shared.data.id
  for (const { client } of [contractor, technician]) {
    const own = await client.from('work_orders').select('id, assignments:work_order_technicians(technician_id)').eq('id', id).single()
    assert.ifError(own.error)
    assert.deepEqual(new Set(own.data.assignments.map((row) => row.technician_id)), new Set([technician.id, contractor.id]))
    for (const table of ['equipment', 'pm_schedules', 'inventory']) assert.ifError((await client.from(table).select('id').limit(1)).error)
    const forbiddenEdit = await client.from('work_orders').update({ title: 'Should not change' }).eq('id', id).select('id')
    assert.ok(forbiddenEdit.error || forbiddenEdit.data.length === 0)
    const inventory = await client.from('inventory').update({ stock_quantity: 12 }).eq('id', part.data.id).select('id')
    assert.ok(inventory.error || inventory.data.length === 0)
    assert.ifError((await client.rpc('log_work_order_part', { p_work_order_id: id, p_part_id: part.data.id, p_quantity_used: 1 })).error)
  }
  assert.equal((await owner.from('inventory').select('stock_quantity').eq('id', part.data.id).single()).data.stock_quantity, 3)
  assert.deepEqual((await unassigned.client.from('work_orders').select('id').eq('id', id)).data, [])
  assert.equal((await create('Busy contractor fixture', [contractor.id])).error?.code, '23505')
  assert.ok((await create('Duplicate contractor fixture', [unassigned.id, unassigned.id])).error)
  assert.ifError((await owner.from('users').update({ role: 'technician' }).eq('id', contractor.id)).error)
  assert.ifError((await owner.from('users').update({ role: 'contractor_engineer' }).eq('id', contractor.id)).error)
  const progressed = await contractor.client.from('work_orders').update({ status: 'in_progress' }).eq('id', id).select('status').single()
  assert.ifError(progressed.error)
  const completed = await contractor.client.from('work_orders').update({ status: 'completed_pending_review', outcome_notes: 'Fixture complete' })
    .eq('id', id).select('status').single()
  assert.ifError(completed.error)
  assert.equal(completed.data.status, 'completed_pending_review')

  const race = await Promise.all([
    create('Contractor available A', [contractor.id]), create('Contractor available B', [contractor.id]),
  ])
  assert.equal(race.filter(({ error }) => !error).length, 1)
  assert.equal(race.find(({ error }) => error).error.code, '23505')
  const reopen = await owner.from('work_orders').update({ status: 'assigned' }).eq('id', id).select('id')
  assert.equal(reopen.error?.code, '23505')
  const audit = await admin.from('users').select('role').eq('id', contractor.id).single()
  assert.ifError(audit.error)
  assert.equal(audit.data.role, 'contractor_engineer')
  console.log('Passed contractor provisioning, employee login, password change, role identity, assignment visibility, execution and concurrent availability.')
  if (process.env.MAINTFLOW_PLAYWRIGHT_MODULE) await verifyContractorBrowser({
    appUrl, contractorCookie: contractor.cookie, technicianCookie: technician.cookie, ownerCookie, unassignedId: unassigned.id,
  })
}

async function verifyContractorBrowser({ appUrl, contractorCookie, technicianCookie, ownerCookie, unassignedId }) {
  const { chromium } = await import(process.env.MAINTFLOW_PLAYWRIGHT_MODULE)
  const browser = await chromium.launch()
  const evidence = process.env.MAINTFLOW_PHOTO_EVIDENCE
  if (evidence) await mkdir(evidence, { recursive: true })
  async function pageFor(cookie, width) {
    const context = await browser.newContext({ viewport: { width, height: 850 } })
    await context.addCookies(cookie.split('; ').map((entry) => ({
      name: entry.slice(0, entry.indexOf('=')), value: entry.slice(entry.indexOf('=') + 1), url: appUrl,
    })))
    return context.newPage()
  }
  try {
    for (const width of [390, 1366]) {
      const paths = []
      for (const cookie of [contractorCookie, technicianCookie]) {
        const page = await pageFor(cookie, width)
        await page.goto(appUrl + '/dashboard')
        await page.getByRole('heading', { level: 1 }).first().waitFor()
        paths.push(await page.locator('a[href^="/dashboard"]').evaluateAll((links) =>
          [...new Set(links.map((link) => link.getAttribute('href')))].sort()))
        if (evidence && width === 1366 && cookie === contractorCookie) await page.screenshot({ path: join(evidence, 'contractor-dashboard.png') })
        await page.context().close()
      }
      assert.deepEqual(paths[0], paths[1])
      assert.ok(!paths[0].includes('/dashboard/users'))
    }
    const owner = await pageFor(ownerCookie, 1366)
    await owner.goto(appUrl + '/dashboard/users')
    const createRole = owner.getByLabel('Role', { exact: true })
    await createRole.locator('option[value="contractor_engineer"]').waitFor({ state: 'attached' })
    await createRole.selectOption('contractor_engineer')
    if (evidence) await createRole.screenshot({ path: join(evidence, 'contractor-role-selector.png') })
    await owner.goto(appUrl + '/dashboard/work-orders')
    await owner.getByRole('heading', { name: 'Dispatch New Work Order' }).waitFor()
    const picker = owner.getByRole('combobox', { name: 'Add technician' })
    const contractorOption = picker.locator(`option[value="${unassignedId}"]`)
    await contractorOption.waitFor({ state: 'attached' })
    assert.match(await contractorOption.textContent(), /Contractor Engineer/)
    assert.equal(await owner.getByRole('combobox', { name: 'Team Leader' }).locator(`option[value="${unassignedId}"]`).count(), 0)
    await picker.selectOption(unassignedId)
    if (evidence) await owner.screenshot({ path: join(evidence, 'contractor-dispatch.png') })
    console.log('Passed Contractor Engineer navigation parity on mobile and desktop, plus user management and dispatch selector checks.')
  } finally {
    await browser.close()
  }
}
