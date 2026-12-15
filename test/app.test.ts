import './setup.ts'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { AI } from '../server/ai.ts'

const { createApp } = await import('../server/app.ts')
const { users, usage } = await import('../server/db.ts')

let cost = 0.01
let delay = 0
const ai: AI = {
  async plan(prompt, call) {
    await sleep(delay, undefined, { signal: call.signal })
    call.spend(cost)
    return {
      title: prompt.slice(0, 20), understanding: 'x', estimated_items: 2,
      groups: [{ id: 'g', label: 'Group', included: true, note: '' }], questions: [],
    }
  },
  async agent(_system, prompt, tools) {
    const use = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input)
    if (prompt.includes('Requested fix:')) await use('remove_items', { ids: ['i1'] })
    else if (!prompt.includes('no usable picture')) await use('add_items', { items: [{ name: 'One', group: 'Group' }, { name: 'Two', group: 'Group' }] })
    return 'done'
  },
  async check() {
    return []
  },
}

const server = createApp(ai).listen(0, '127.0.0.1')
await new Promise((resolve) => server.once('listening', resolve))
after(() => server.close())
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

async function call(cookie: string, path: string, body?: unknown, method?: string, headers: Record<string, string> = { 'x-tierlist': '1' }) {
  const response = await fetch(base + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', cookie, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, data: await response.json().catch(() => ({})) as any }
}

async function signIn(name: string, admin = false) {
  const { id, code } = users.create(name, admin)
  const response = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tierlist': '1' }, body: JSON.stringify({ code }),
  })
  return { id, cookie: response.headers.get('set-cookie')!.split(';')[0]! }
}

async function settle(cookie: string, id: string) {
  for (let i = 0; i < 100; i++) {
    const { data } = await call(cookie, `/api/templates/${id}`)
    if (!data.job) return data
    await sleep(20)
  }
  throw new Error('job never finished')
}

test('nothing is readable without an invite', async () => {
  for (const path of ['/api/me', '/api/templates', '/api/friends', '/img/x.webp']) assert.equal((await call('', path)).status, 401)
  assert.equal((await call('', '/api/login', { code: 'wrong' })).status, 401)
})

test('cross-site writes are refused', async () => {
  const { cookie } = await signIn('csrf')
  assert.equal((await call(cookie, '/api/templates', { prompt: 'x' }, 'POST', {})).status, 403)
})

test('confirm, build, fix, undo, and private rankings', async () => {
  const owner = await signIn('owner')
  const friend = await signIn('friend')
  const { id } = (await call(owner.cookie, '/api/templates', { prompt: 'things' })).data
  let t = await settle(owner.cookie, id)
  assert.equal(t.status, 'confirm')
  assert.equal(t.items.length, 0, 'nothing is built before confirmation')

  const confirmation = { included: ['g'], answers: {}, note: '' }
  assert.equal((await call(friend.cookie, `/api/templates/${id}/confirm`, confirmation)).status, 403)
  assert.equal((await call(owner.cookie, `/api/templates/${id}/confirm`, confirmation)).status, 200)
  t = await settle(owner.cookie, id)
  assert.equal(t.status, 'ready')
  assert.equal(t.items.length, 2)

  await call(owner.cookie, `/api/templates/${id}/board`, { rows: { s: ['i1'] }, updatedAt: Date.now() }, 'PUT')
  assert.deepEqual((await call(friend.cookie, `/api/templates/${id}/board`)).data.rows, {})

  await call(friend.cookie, `/api/templates/${id}/fix`, { request: 'remove One' })
  assert.equal((await settle(owner.cookie, id)).items.length, 1)
  assert.equal((await call(owner.cookie, `/api/templates/${id}/undo`, {})).data.items.length, 2)
  assert.deepEqual((await call(owner.cookie, `/api/templates/${id}/board`)).data.rows, { s: ['i1'] })

  assert.equal((await call(friend.cookie, `/api/templates/${id}`, undefined, 'DELETE')).status, 403)
})

test('only admins manage friends, and revoking takes effect at once', async () => {
  const admin = await signIn('admin', true)
  const friend = await signIn('leaver')
  assert.equal((await call(friend.cookie, '/api/friends')).status, 403)
  assert.match((await call(admin.cookie, '/api/friends', { name: 'New' })).data.link, /#invite=/)
  await call(admin.cookie, `/api/friends/${friend.id}`, { revoke: true })
  assert.equal((await call(friend.cookie, '/api/me')).status, 401)
})

test('a friend cannot overspend, even with parallel jobs', async () => {
  const friend = await signIn('spender')
  delay = 200
  const results = []
  for (let i = 0; i < 4; i++) results.push((await call(friend.cookie, '/api/templates', { prompt: `list ${i}` })).status)
  // $4 limit and $3 held per job: the second job gets the last $1, the rest are refused.
  assert.deepEqual(results, [200, 200, 402, 402])
  await sleep(350)
  delay = 0
})

test('the app-wide monthly cap stops everyone', async () => {
  const admin = await signIn('admin2', true)
  usage.add('someone', 25)
  assert.equal((await call(admin.cookie, '/api/templates', { prompt: 'x' })).status, 402)
})

test('hitting the spending limit mid-build still finishes a usable list', async () => {
  const { createJobs } = await import('../server/jobs.ts')
  const { BudgetError } = await import('../server/ai.ts')
  const { templates } = await import('../server/db.ts')
  const { config } = await import('../server/config.ts')
  config.monthlyLimit = 1000
  const { id } = users.create('limited', true)
  const jobs = createJobs({
    ...ai,
    async agent(system, prompt, tools, context) {
      await ai.agent(system, prompt, tools, context)
      throw new BudgetError()
    },
  })
  const t = {
    id: 'budget', ownerId: id, ownerName: 'limited', prompt: 'p', title: 'p', status: 'confirm' as const,
    plan: await ai.plan('p', { signal: new AbortController().signal, spend() {}, overBudget: () => false }),
    groups: [], items: [], tiers: [], slideSize: 24, messages: [], nextItem: 1, createdAt: 0, updatedAt: 0,
  }
  jobs.build(t, users.list().find((u) => u.id === id)!, { included: ['g'], answers: {}, note: '' })
  for (let i = 0; i < 100 && jobs.view(t).job; i++) await sleep(20)
  const saved = templates.get('budget')!
  assert.equal(saved.status, 'ready')
  assert.match(saved.messages.at(-1)!.text, /spending limit[\s\S]*no picture/)
})
