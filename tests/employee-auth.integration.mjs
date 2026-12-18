import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import { verifyDispatch } from './work-order-dispatch.integration.mjs'
import { verifyWorkOrderPhotos } from './work-order-photos.integration.mjs'
import { verifyContractorEngineer } from './contractor-engineer.integration.mjs'

// These endpoints and credentials are exclusively for the disposable stack.
const supabaseUrl = 'http://127.0.0.1:55452'
const appUrl = 'http://127.0.0.1:55453'
const fixturePassword = 'Temporary-fixture-081!'
const adminEmail = 'legacy-admin@example.com'
const fixtureJwtSecret = 'maintflow-local-fixture-jwt-only-2026'
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function token(role) {
  const body = [b64({ alg: 'HS256', typ: 'JWT' }), b64({ role, exp: Math.floor(Date.now() / 1000) + 3600 })].join('.')
  return body + '.' + createHmac('sha256', fixtureJwtSecret).update(body).digest('base64url')
}
function expectedAuthEmail(number) {
  const digest = createHmac('sha256', fixtureJwtSecret).update(`employee-auth-identity:v1:${number}`).digest('hex')
  return `employee-${digest.slice(0, 48)}@maintflow.invalid`
}
const anon = token('anon')
const service = token('service_role')
const newClient = (key) => createClient(supabaseUrl, key, { auth: { persistSession: false, autoRefreshToken: false } })
const admin = newClient(service)
const unavailableStoragePaths = new Set()

const gateway = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, supabaseUrl)
    const match = /^\/(auth|rest|storage)\/v1(\/.*)?$/.exec(url.pathname)
    if (!match) { response.writeHead(404).end(); return }
    if (match[1] === 'storage' && unavailableStoragePaths.has(url.pathname.split('/').at(-1))) {
      response.writeHead(503, { 'content-type': 'application/json' }).end('{"message":"Disposable Storage outage"}')
      return
    }
    if (request.headers.origin === appUrl) {
      response.setHeader('Access-Control-Allow-Origin', appUrl)
      response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] || '*')
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
      if (request.method === 'OPTIONS') { response.writeHead(204).end(); return }
    }
    const port = { auth: 55450, rest: 55451, storage: 55454 }[match[1]]
    const body = []
    for await (const chunk of request) body.push(chunk)
    const headers = { ...request.headers }
    delete headers.host
    const upstream = await fetch('http://127.0.0.1:' + port + (match[2] || '/') + url.search, {
      method: request.method, headers, body: body.length ? Buffer.concat(body) : undefined,
    })
    const forwarded = Object.fromEntries(upstream.headers)
    delete forwarded['content-length']
    delete forwarded['content-encoding']
    delete forwarded['access-control-allow-origin']
    response.writeHead(upstream.status, forwarded)
    response.end(Buffer.from(await upstream.arrayBuffer()))
  } catch {
    response.writeHead(502).end()
  }
})

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(SUPABASE_|NEXT_PUBLIC_SUPABASE_|AUTH_)/.test(key),
))
let app
let appLog = ''

async function api(path, options, expected) {
  const response = await fetch(appUrl + path, { ...options, redirect: 'manual' })
  if (response.status !== expected) {
    assert.fail(path + ' returned ' + response.status + ' instead of ' + expected + ': ' + await response.text())
  }
  return response
}

function post(path, data, status, cookie = '', origin = appUrl) {
  return api(path, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(data),
  }, status)
}

async function login(employeeNumber, password, status = 200) {
  const result = await post('/api/auth/login', { employeeNumber, password }, status)
  return result.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ')
}

async function seedLegacy(number, email, role, name = 'Legacy fixture') {
  const { data, error } = await admin.auth.admin.createUser({ email, password: fixturePassword, email_confirm: true })
  assert.ifError(error)
  const { error: writeError } = await admin.from('users').insert({
    id: data.user.id, email, role, employee_number: number, full_name: name,
  })
  assert.ifError(writeError)
  return data.user.id
}

async function verifyFixtures() {
  const legacy = await admin.from('users').select('id,email,role,must_change_password').eq('employee_number', '7698').single()
  assert.ifError(legacy.error)
  assert.equal(legacy.data.email, adminEmail)
  assert.equal(legacy.data.role, 'admin')
  assert.equal(legacy.data.must_change_password, false)
  const legacySession = newClient(anon)
  assert.ifError((await legacySession.auth.signInWithPassword({ email: adminEmail, password: fixturePassword })).error)
  const ownProfile = await legacySession.from('users').select('role').eq('id', legacy.data.id).single()
  assert.ifError(ownProfile.error)
  assert.equal(ownProfile.data.role, 'admin')
  const ownerCookie = await login('7698', fixturePassword)
  const input = { employee_number: '89001', password: fixturePassword, role: 'technician', full_name: 'Fixture Tech' }
  const rollbackIdentity = await admin.auth.admin.createUser({
    email: expectedAuthEmail('89004'), password: fixturePassword, email_confirm: true,
  })
  assert.ifError(rollbackIdentity.error)
  const rolledBack = await admin.rpc('provision_employee_profile', {
    p_actor_id: legacy.data.id, p_user_id: rollbackIdentity.data.user.id, p_employee_number: '89004',
    p_auth_email: expectedAuthEmail('89004'), p_full_name: 'Rollback fixture', p_role: 'technician',
    p_email: null, p_phone: 'not-a-number',
  })
  assert.equal(rolledBack.error?.code, '23514')
  const missing = await admin.from('users').select('id').eq('employee_number', '89004').maybeSingle()
  assert.ifError(missing.error)
  assert.equal(missing.data, null)
  assert.ifError((await admin.auth.admin.deleteUser(rollbackIdentity.data.user.id)).error)
  await post('/api/users', input, 401)
  await post('/api/users', input, 403, ownerCookie, 'http://127.0.0.1:55499')
  await post('/api/users', input, 403, await login('89003', fixturePassword))
  await post('/api/users', { ...input, employee_number: '7698' }, 409, ownerCookie)
  await post('/api/users', { ...input, email: 'employee-89001@maintflow.invalid' }, 400, ownerCookie)
  await post('/api/users', { ...input, email: 'contact@example.com' }, 400, ownerCookie)
  await post('/api/users', { ...input, phone: 'invalid' }, 400, ownerCookie)

  const bare = await (await post('/api/users', input, 200, ownerCookie)).json()
  const withContact = await (await post('/api/users', {
    ...input, employee_number: '89002', role: 'admin', phone: '+962 (79) 123-4567',
  }, 200, ownerCookie)).json()
  await post('/api/users', input, 409, ownerCookie)
  const authRecord = await admin.auth.admin.getUserById(withContact.userId)
  assert.ifError(authRecord.error)
  assert.equal(authRecord.data.user.email, expectedAuthEmail('89002'))
  const stored = await admin.from('employee_contacts').select('user_id,email,phone').in('user_id', [bare.userId, withContact.userId])
  assert.ifError(stored.error)
  assert.deepEqual(stored.data, [{ user_id: withContact.userId, email: null, phone: '+962791234567' }])
  await post('/api/users', { ...input, employee_number: '89004' }, 403, await login('89002', fixturePassword))
  await login('89001', 'Wrong-password-fixture!', 401)
  const employeeCookie = await login('89001', fixturePassword)
  const account = newClient(anon)
  const signIn = await account.auth.signInWithPassword({ email: expectedAuthEmail('89001'), password: fixturePassword })
  assert.ifError(signIn.error)
  assert.equal((await account.rpc('is_account_password_ready')).data, false)
  assert.ok((await account.from('employee_contacts').select('email')).error)
  assert.ok((await account.rpc('provision_employee_profile', {
    p_actor_id: legacy.data.id, p_user_id: bare.userId, p_employee_number: '89004',
    p_auth_email: expectedAuthEmail('89004'),
    p_full_name: 'Unprivileged fixture', p_role: 'admin', p_email: null, p_phone: null,
  })).error)
  const restricted = await api('/dashboard/work-orders', { headers: { cookie: employeeCookie } }, 307)
  assert.match(restricted.headers.get('location'), /\/dashboard\/account\?passwordChange=required$/)
  const newPassword = 'Permanent-fixture-991!'
  await post('/api/auth/change-password', {
    currentPassword: fixturePassword, newPassword, confirmPassword: newPassword,
  }, 200, employeeCookie)
  await login('89001', fixturePassword, 401)
  const readyCookie = await login('89001', newPassword)
  await api('/dashboard/work-orders', { headers: { cookie: readyCookie } }, 200)
  assert.equal((await account.rpc('is_account_password_ready')).data, true)
  await post('/api/auth/password-reset-request', { employeeNumber: '89001' }, 200)
  const reset = await admin.from('password_reset_requests').select('id').eq('user_id', bare.userId).single()
  assert.ifError(reset.error)
  const requestId = reset.data.id
  await api('/api/admin/password-reset-requests', {
    method: 'PATCH', headers: { 'content-type': 'application/json', origin: appUrl, cookie: ownerCookie },
    body: JSON.stringify({ requestId, decision: 'approved' }),
  }, 200)
  const resetResult = await (await post('/api/admin/password-reset-requests/reset', { requestId }, 200, ownerCookie)).json()
  assert.equal(resetResult.employeeNumber, '89001')
  assert.ok(resetResult.temporaryPassword?.length >= 12)
  await login('89001', newPassword, 401)
  const resetCookie = await login('89001', resetResult.temporaryPassword)
  await api('/dashboard/work-orders', { headers: { cookie: resetCookie } }, 307)
  console.log('Passed creation, contact privacy, duplicate protection, role and origin gates, login, password readiness, and admin-assisted reset.')
}

await new Promise((resolve, reject) => {
  gateway.once('error', reject)
  gateway.listen(55452, '127.0.0.1', resolve)
})
try {
  app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '55453'], {
    env: { ...cleanEnv, NEXT_PUBLIC_SUPABASE_URL: supabaseUrl, NEXT_PUBLIC_SUPABASE_ANON_KEY: anon,
      SUPABASE_SERVICE_ROLE_KEY: service, AUTH_RATE_LIMIT_SECRET: fixtureJwtSecret, AUTH_TRUSTED_ORIGIN: appUrl,
      MAINTFLOW_WORK_ORDER_PHOTOS_ENABLED: process.env.MAINTFLOW_TEST_PHOTOS === '1' ? '1' : '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => { appLog += chunk })
  for (let attempt = 0; attempt < 90; attempt++) {
    if (app.exitCode !== null) break
    if (await fetch(appUrl).then((response) => response.ok).catch(() => false)) break
    await delay(1000)
  }
  if (process.argv[2] === 'before') {
    const legacyAdmin = await seedLegacy('7698', adminEmail, 'admin')
    const legacyTech = await seedLegacy('89003', 'legacy-tech@example.com', 'technician')
    await login('7698', fixturePassword)
    if (process.argv[3] === 'dispatch') {
      const leader = await seedLegacy('89101', 'dispatch-leader@example.test', 'team_leader', 'Dispatch Leader')
      const client = newClient(anon)
      assert.ifError((await client.auth.signInWithPassword({ email: adminEmail, password: fixturePassword })).error)
      const historical = await client.from('work_orders').insert({ title: ' Historical  loop test ',
        assigned_to: legacyTech, team_leader_id: leader, created_by: legacyAdmin }).select('id').single()
      assert.ifError(historical.error)
      assert.ifError((await client.from('work_orders').update({ status: 'verified_closed' }).eq('id', historical.data.id)).error)
    }
    console.log('Legacy administrator fixture signed in before the migration.')
  } else {
    if (process.argv[3] !== 'photos') await verifyFixtures()
    if (process.argv[3] === 'dispatch') await verifyDispatch({ newClient, anon, seedLegacy, fixturePassword, adminEmail, appUrl, login })
    if (process.env.MAINTFLOW_TEST_CONTRACTORS === '1') {
      await verifyContractorEngineer({ admin, api, login, newClient, anon, adminEmail, fixturePassword, appUrl, post, expectedAuthEmail })
    }
    if (process.env.MAINTFLOW_TEST_PHOTOS === '1') {
      await verifyWorkOrderPhotos({ admin, api, login, seedLegacy, newClient, anon, adminEmail, fixturePassword,
        appUrl, unavailableStoragePaths, service, supabaseUrl })
    }
    if (process.env.MAINTFLOW_AXE_SCRIPT) assert.doesNotMatch(appLog, /Next\.js encountered (?:the unstable value|uncached data)/)
  }
} catch (error) {
  console.error(appLog)
  throw error
} finally {
  app?.kill()
  gateway.closeAllConnections()
  gateway.close()
}
