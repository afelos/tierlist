import path from 'node:path'
import express from 'express'
import { z } from 'zod'
import { DEFAULT_TIERS, type Summary, type Template } from '../shared/types.ts'
import type { AI } from './ai.ts'
import { config } from './config.ts'
import { boards, newId, templates, usage, users, type User } from './db.ts'
import { imageDir, download } from './images.ts'
import { rename, setPicture, split } from './items.ts'
import { createJobs, UserError } from './jobs.ts'

const COOKIE = 'tierlist_session'
const text = (max: number) => z.string().trim().min(1).max(max)

export function createApp(ai: AI | undefined) {
  const jobs = createJobs(ai)
  const app = express()
  app.disable('x-powered-by')

  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    next()
  })

  // A custom header can't be sent cross-site without CORS, which this server never grants.
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET' && req.get('x-tierlist') !== '1') throw new UserError('Bad request', 403)
    next()
  })
  app.use('/api', express.json({ limit: '200kb' }))

  const token = (req: express.Request) =>
    req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? ''
  const cookie = { httpOnly: true, sameSite: 'lax' as const, secure: config.publicUrl.startsWith('https:'), path: '/' }

  app.post('/api/login', (req, res) => {
    const { code } = z.object({ code: text(200) }).parse(req.body)
    const session = users.login(code)
    if (!session) throw new UserError("That invite doesn't work. Ask for a new one.", 401)
    res.cookie(COOKIE, session, { ...cookie, maxAge: 365 * 86_400_000 }).json({ ok: true })
  })

  app.use(['/api', '/img'], (req, res, next) => {
    const user = users.bySession(token(req))
    if (!user) throw new UserError('You need an invite to use this app.', 401)
    res.locals.user = user
    next()
  })
  const me = (res: express.Response): User => res.locals.user

  app.use('/img', express.static(imageDir, { immutable: true, maxAge: '365d', index: false }))

  app.post('/api/logout', (req, res) => {
    users.logout(token(req))
    res.clearCookie(COOKIE, cookie).json({ ok: true })
  })

  app.get('/api/me', (_req, res) => {
    const { id, name, admin, limit } = me(res)
    res.json({ id, name, admin, limit, aiReady: !!ai, spent: usage.spent(id) })
  })

  function find(req: express.Request): Template {
    const t = templates.get(String(req.params.id))
    if (!t) throw new UserError("That list doesn't exist.", 404)
    return t
  }
  function editable(req: express.Request) {
    const t = find(req)
    jobs.ensureFree(t.id)
    return t
  }
  function ownerOnly(t: Template, res: express.Response) {
    if (t.ownerId !== me(res).id && !me(res).admin) throw new UserError('Only the person who made this list can do that.', 403)
  }

  app.get('/api/templates', (_req, res) => {
    const list: Summary[] = templates.all().map(({ id, title, status, ownerName, updatedAt, items }) => ({
      id, title, status, ownerName, updatedAt,
      count: items.length,
      covers: items.flatMap((i) => i.image ?? []).slice(0, 6),
    }))
    res.json(list)
  })

  app.post('/api/templates', (req, res) => {
    const { prompt } = z.object({ prompt: text(1500) }).parse(req.body)
    jobs.ensureCanStart(me(res))
    const t: Template = {
      id: newId(), ownerId: me(res).id, ownerName: me(res).name,
      prompt, title: prompt.slice(0, 80), status: 'planning',
      groups: [], items: [], tiers: DEFAULT_TIERS, slideSize: 24,
      messages: [], nextItem: 1, createdAt: Date.now(), updatedAt: Date.now(),
    }
    jobs.plan(t, me(res))
    res.json({ id: t.id })
  })

  app.get('/api/templates/:id', (req, res) => void res.json(jobs.view(find(req))))

  app.delete('/api/templates/:id', (req, res) => {
    const t = find(req)
    ownerOnly(t, res)
    jobs.forget(t.id)
    templates.remove(t.id)
    res.json({ ok: true })
  })

  app.post('/api/templates/:id/replan', (req, res) => {
    const { note } = z.object({ note: z.string().trim().max(800).default('') }).parse(req.body)
    const t = editable(req)
    ownerOnly(t, res)
    if (t.status !== 'confirm' && t.status !== 'error') throw new UserError('This list is already built. Use Fix it.', 409)
    jobs.plan(t, me(res), note)
    res.json(jobs.view(t))
  })

  app.post('/api/templates/:id/confirm', (req, res) => {
    const confirmation = z.object({
      included: z.array(z.string()).max(100),
      answers: z.record(z.string(), z.string().max(300)),
      note: z.string().trim().max(800),
    }).parse(req.body)
    const t = editable(req)
    ownerOnly(t, res)
    if (t.status !== 'confirm') throw new UserError('There is nothing to confirm.', 409)
    if (t.plan!.groups.length && !confirmation.included.length) throw new UserError('Pick at least one.')
    jobs.build(t, me(res), confirmation)
    res.json(jobs.view(t))
  })

  app.post('/api/templates/:id/fix', (req, res) => {
    const { request } = z.object({ request: text(1500) }).parse(req.body)
    const t = editable(req)
    if (t.status !== 'ready') throw new UserError('This list is not ready yet.', 409)
    jobs.edit(t, me(res), request)
    res.json(jobs.view(t))
  })

  app.post('/api/templates/:id/cancel', (req, res) => {
    jobs.cancel(find(req).id)
    res.json({ ok: true })
  })

  app.post('/api/templates/:id/undo', (req, res) => {
    editable(req)
    const restored = templates.undo(String(req.params.id))
    if (!restored) throw new UserError('Nothing to undo.')
    res.json(jobs.view(restored))
  })

  // Quick fixes that need no AI, so they cost nothing.
  app.post('/api/templates/:id/items/:item', async (req, res) => {
    const change = z.union([
      z.object({ action: z.literal('rename'), name: text(100) }),
      z.object({ action: z.literal('remove') }),
      z.object({ action: z.literal('next_picture') }),
      z.object({ action: z.literal('split'), name: text(100) }),
    ]).parse(req.body)
    const itemId = String(req.params.item)
    const before = editable(req).items.find((i) => i.id === itemId)
    if (!before) throw new UserError("That item doesn't exist.", 404)

    let image: string | undefined
    let splitImage: string | undefined
    const src = before.alts[0]
    if (change.action === 'split') {
      if (!before.aka.includes(change.name)) throw new UserError('That name is not merged into this item.')
      const picture = before.akaSrc?.[change.name]
      if (picture) splitImage = await download(picture).catch(() => undefined)
    }
    if (change.action === 'next_picture') {
      if (!src) throw new UserError('There is no other picture stored. Ask the AI for one.')
      try {
        image = await download(src)
      } catch {
        throw new UserError("The other picture didn't load. Ask the AI for one.")
      }
    }

    // Re-read: the download above gave other requests time to change the template.
    const t = editable(req)
    const item = t.items.find((i) => i.id === itemId)
    if (!item) throw new UserError("That item doesn't exist.", 404)
    templates.snapshot(t)
    if (change.action === 'rename') rename(item, change.name)
    if (change.action === 'split') {
      const created = split(t, item, change.name)
      if (created) Object.assign(created, { image: splitImage, checked: !!splitImage })
    }
    if (change.action === 'remove') t.items = t.items.filter((i) => i !== item)
    if (change.action === 'next_picture') {
      setPicture(item, src)
      item.image = image
      item.checked = true
    }
    templates.save(t)
    res.json(jobs.view(t))
  })

  app.get('/api/templates/:id/board', (req, res) => void res.json(boards.get(find(req).id, me(res).id)))
  app.put('/api/templates/:id/board', (req, res) => {
    const board = z.object({
      rows: z.record(z.string(), z.array(z.string().max(20)).max(1000)),
      updatedAt: z.number(),
    }).parse(req.body)
    boards.save(find(req).id, me(res).id, { ...board, updatedAt: Math.min(board.updatedAt, Date.now()) })
    res.json({ ok: true })
  })

  app.use('/api/friends', (_req, res, next) => {
    if (!me(res).admin) throw new UserError('Admins only.', 403)
    next()
  })
  app.get('/api/friends', (_req, res) => {
    res.json({ friends: users.list(), spent: usage.spent(), limit: config.monthlyLimit })
  })
  app.post('/api/friends', (req, res) => {
    const { name } = z.object({ name: text(40) }).parse(req.body)
    res.json({ link: `${config.publicUrl}/#invite=${users.create(name, false).code}` })
  })
  app.post('/api/friends/:id', (req, res) => {
    const change = z.object({ limit: z.number().min(0).max(10_000).optional(), revoke: z.boolean().optional() }).parse(req.body)
    if (change.limit !== undefined) users.setLimit(String(req.params.id), change.limit)
    if (change.revoke) users.revoke(String(req.params.id))
    res.json({ ok: true })
  })

  app.use('/api', () => {
    throw new UserError('Not found.', 404)
  })

  const dist = path.resolve(import.meta.dirname, '../dist')
  app.use(express.static(dist, {
    setHeaders(res, file) {
      if (/sw\.js$|\.html$/.test(file)) res.setHeader('Cache-Control', 'no-cache')
    },
  }))

  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof UserError) return void res.status(error.status).json({ error: error.message })
    if (error instanceof z.ZodError) return void res.status(400).json({ error: 'Check what you entered and try again.' })
    const status = error.status >= 400 && error.status < 500 ? error.status : 500
    if (status === 500) console.error(error)
    res.status(status).json({ error: status === 500 ? 'Something broke on the server.' : 'Bad request.' })
  })

  return app
}
