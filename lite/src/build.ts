import { DEFAULT_TIERS, type Tier } from '../../shared/types.ts'
import { AIError, ask, type Part } from './gemini.ts'
import { choose, contactSheets, fetchPictures, findPictures } from './pictures.ts'
import {
  buildPrompt, buildSystem, checkSchema, checkSystem, fixPrompt, fixSchema, fixSystem, itemsSchema, MAX_ITEMS,
  planSchema, planSystem,
} from './prompts.ts'
import { getList, newId, saveList } from './store.ts'
import type { Confirmation, LiteItem, LiteList, Plan } from './types.ts'
import { normalize, searchWikipedia } from './wiki.ts'

// Work runs in the open app. Leaving a list doesn't stop it; closing the app does, and it continues on reopening.
export type Job = { step: string; log: string[]; controller: AbortController }
const jobs = new Map<string, Job>()
const jobListeners = new Set<() => void>()

export const jobOf = (id: string) => jobs.get(id)
export function onJobs(listener: () => void) {
  jobListeners.add(listener)
  return () => void jobListeners.delete(listener)
}
const changed = () => jobListeners.forEach((l) => l())

function report(job: Job, step: string, log?: string) {
  job.step = step
  if (log) job.log = [...job.log.slice(-12), log]
  changed()
}

async function run(id: string, step: string, work: (job: Job) => Promise<void>) {
  if (jobs.has(id)) return
  const job: Job = { step, log: [], controller: new AbortController() }
  jobs.set(id, job)
  changed()
  // Keep the screen on, since a phone that sleeps pauses the work.
  const lock = await navigator.wakeLock?.request('screen').catch(() => undefined)
  try {
    await work(job)
  } finally {
    await lock?.release().catch(() => undefined)
    jobs.delete(id)
    changed()
  }
}

export function stop(id: string) {
  jobs.get(id)?.controller.abort(new DOMException('Stopped', 'AbortError'))
}

const message = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError' ? 'Stopped.' : (error as Error).message || 'Something went wrong.'

async function load(id: string) {
  const list = await getList(id)
  if (!list) throw new Error('This list was deleted.')
  return list
}

// Planning

export async function createList(prompt: string) {
  const now = Date.now()
  const list: LiteList = {
    id: newId(), prompt, title: prompt.slice(0, 60), status: 'planning', groups: [], items: [], tiers: DEFAULT_TIERS,
    slideSize: 30, messages: [], nextItem: 1, done: [], history: [], createdAt: now, updatedAt: now,
  }
  await saveList(list)
  void plan(list.id)
  return list.id
}

export function plan(id: string, note?: string) {
  return run(id, 'Understanding the request', async (job) => {
    let list = await saveList({ ...(await load(id)), status: 'planning', error: undefined })
    try {
      const hints = await searchWikipedia(list.prompt, job.controller.signal)
      const text = [
        `Request: ${list.prompt}`,
        note && list.plan ? `Your earlier reading was: ${JSON.stringify(list.plan)}\nThe person says that's not it: ${note}` : '',
        hints.length ? `English Wikipedia pages that exist and may help:\n${hints.map((h) => `${h.title}: ${h.url}`).join('\n')}` : '',
      ].filter(Boolean).join('\n\n')
      const { value } = await ask<Omit<Plan, 'groups' | 'questions'> & { groups: Omit<Plan['groups'][number], 'id'>[]; questions: Omit<Plan['questions'][number], 'id'>[] }>({
        system: planSystem(), parts: [{ text }], schema: planSchema, maxTokens: 8192,
        signal: job.controller.signal, onWait: (m) => report(job, m),
      })
      const planned: Plan = {
        title: String(value.title || list.prompt).slice(0, 80),
        understanding: String(value.understanding ?? ''),
        groups: (value.groups ?? []).slice(0, 30).map((g, i) => ({
          id: `g${i + 1}`,
          label: String(g.label).slice(0, 40),
          included: g.included !== false,
          note: String(g.note ?? ''),
          sources: (g.sources ?? []).filter((s) => /^https:\/\/\S+$/.test(s)).slice(0, 3),
        })),
        questions: (value.questions ?? []).slice(0, 3).map((q, i) => ({
          id: `q${i + 1}`,
          question: String(q.question),
          options: (q.options ?? []).map(String).slice(0, 4),
          recommended: String(q.recommended ?? q.options?.[0] ?? ''),
        })).filter((q) => q.options.length > 1),
        estimated_items: Math.min(MAX_ITEMS, Math.max(1, Number(value.estimated_items) || 20)),
      }
      if (!planned.groups.length) {
        planned.groups.push({ id: 'g1', label: planned.title.slice(0, 28), included: true, note: '', sources: [] })
      }
      list = await saveList({ ...list, plan: planned, title: planned.title, status: 'confirm' })
    } catch (error) {
      await saveList({ ...(await load(id)), status: 'error', error: message(error) })
    }
  })
}

export async function confirm(id: string, confirmation: Confirmation) {
  const list = await load(id)
  const groups = list.plan!.groups.filter((g) => confirmation.included.includes(g.id)).map((g) => g.label)
  await saveList({ ...list, confirmation, groups, status: 'building', done: [], items: [], nextItem: 1, error: undefined })
  void build(id)
}

// Building

/** One request per group, or per few groups when there are many, so the free daily limit goes further. */
function chunks(list: LiteList) {
  const groups = list.plan!.groups.filter((g) => list.confirmation!.included.includes(g.id))
  const count = Math.min(groups.length, 8)
  const parts: (typeof groups)[] = []
  groups.forEach((g, i) => {
    const at = Math.floor((i * count) / groups.length)
    ;(parts[at] ??= []).push(g)
  })
  return parts.map((part) => ({
    key: `items:${part.map((g) => g.id).join(',')}`,
    labels: part.map((g) => g.label),
    sources: [...new Set(part.flatMap((g) => g.sources))].slice(0, 20),
  }))
}

export const sourcesOf = (list: LiteList) =>
  [...new Set((list.plan?.groups ?? []).filter((g) => list.confirmation?.included.includes(g.id)).flatMap((g) => g.sources))]

type Found = { name: string; group: string; page: string; wiki: string; image: string }

const cleanUrl = (url: unknown) => (typeof url === 'string' && /^https:\/\/\S+$/.test(url) ? url : undefined)

/** Adds found items, merging the same thing found under several groups. Returns the new ones. */
function addItems(list: LiteList, found: Found[], groups: string[]) {
  const byName = new Map(list.items.map((i) => [normalize(i.name), i]))
  const added: LiteItem[] = []
  for (const f of found) {
    const name = String(f.name ?? '').trim().slice(0, 100)
    if (!name || list.items.length >= MAX_ITEMS) continue
    const group = groups.includes(f.group) ? f.group : (groups.find((g) => normalize(g) === normalize(String(f.group))) ?? groups[0] ?? f.group)
    const existing = byName.get(normalize(name))
    if (existing) {
      if (group && !existing.groups.includes(group)) existing.groups.push(group)
      existing.page ??= cleanUrl(f.page)
      existing.wiki ||= String(f.wiki ?? '').trim() || undefined
      existing.hint ??= cleanUrl(f.image)
      continue
    }
    const item: LiteItem = {
      id: `i${list.nextItem++}`, name, groups: group ? [group] : [], page: cleanUrl(f.page),
      wiki: String(f.wiki ?? '').trim() || undefined, hint: cleanUrl(f.image), alts: [], rejected: [],
    }
    list.items.push(item)
    byName.set(normalize(name), item)
    added.push(item)
  }
  return added
}

export function build(id: string) {
  return run(id, 'Making the list', async (job) => {
    const signal = job.controller.signal
    let list = await saveList({ ...(await load(id)), status: 'building', error: undefined })
    const notes: string[] = []
    try {
      for (const chunk of chunks(list)) {
        if (list.done.includes(chunk.key)) continue
        report(job, `Listing ${chunk.labels.join(', ')}`)
        const names: string[] = []
        // A long answer can be cut off; then ask for the rest, at most twice.
        for (let round = 0; round < 3; round++) {
          const { value, truncated } = await ask<{ items: Found[]; note: string }>({
            system: buildSystem(),
            parts: [{ text: buildPrompt(list, chunk.labels, chunk.sources, names) }],
            schema: itemsSchema,
            readUrls: chunk.sources.length > 0,
            signal,
            onWait: (m) => report(job, m),
          })
          const found = value.items ?? []
          addItems(list, found, list.groups)
          names.push(...found.map((f) => f.name))
          if (value.note) notes.push(value.note)
          if (!truncated || !found.length || list.items.length >= MAX_ITEMS) break
        }
        list.done.push(chunk.key)
        list = await saveList(list)
        report(job, `Listing ${chunk.labels.join(', ')}`, `${chunk.labels.join(', ')}: ${new Set(names).size} items`)
      }
      if (!list.items.length) throw new AIError('other', "The AI didn't find anything for this. Try wording it differently.")

      if (!list.done.includes('pictures')) {
        await findPictures(list.items.filter((i) => !i.src), sourcesOf(list), signal, (m) => report(job, m))
        list = await saveList(list)
        await fetchPictures(list.items, signal, (m) => report(job, m))
        list.done.push('pictures')
        list = await saveList(list)
        report(job, 'Pictures', `${list.items.filter((i) => i.src).length} of ${list.items.length} have a picture`)
      }

      if (!list.done.includes('check')) {
        await checkPictures(list, job)
        list.done.push('check')
        list = await saveList(list)
      }

      const note = shortNote(notes)
      const missing = list.items.filter((i) => !i.src).length
      const summary = `${list.items.length} items${missing ? `, ${missing} without a picture` : ''}.${note ? ` ${note}` : ''}`
      await saveList({ ...list, status: 'ready', note: summary, messages: [...list.messages, { role: 'ai', text: summary, at: Date.now() }] })
    } catch (error) {
      await saveList({ ...(await load(id)), status: 'error', error: message(error) })
    }
  })
}

/** The first sentence of the first two notes, so the summary stays a summary. */
function shortNote(notes: string[]) {
  const sentences = notes.filter(Boolean).slice(0, 2).map((n) => n.trim().match(/^.*?[.!?](\s|$)/)?.[0].trim() ?? n.trim())
  const text = sentences.join(' ')
  return text.length > 240 ? `${text.slice(0, 237).replace(/\s+\S*$/, '')}…` : text
}

/** Shows the AI the pictures on numbered sheets in one request, and replaces the ones it says are wrong. */
async function checkPictures(list: LiteList, job: Job) {
  const unchecked = list.items.filter((i) => i.pic && !i.checked)
  if (!unchecked.length) return
  report(job, 'Checking the pictures')
  const sheets = (await contactSheets(unchecked)).slice(0, 10)
  if (!sheets.length) return
  const numbers = new Map(sheets.flatMap((s) => [...s.numbers]))
  const parts: Part[] = [
    { text: `Tier list: ${list.title}\n\n${[...numbers].map(([n, i]) => `${n}: ${i.name} (${i.groups.join(', ')})`).join('\n')}` },
    ...sheets.map((s) => ({ inlineData: { mimeType: 'image/jpeg', data: s.data } })),
  ]
  try {
    const { value } = await ask<{ wrong: number[] }>({
      system: checkSystem, parts, schema: checkSchema, maxTokens: 4096,
      signal: job.controller.signal, onWait: (m) => report(job, m),
    })
    const wrong = (value.wrong ?? []).map((n) => numbers.get(Number(n))).filter((i): i is LiteItem => !!i)
    for (const item of wrong) {
      item.rejected.push(item.src!)
      await choose(item, job.controller.signal)
      // The replacement isn't checked again; one request per build is enough of the daily limit.
      item.checked = true
    }
    if (wrong.length) report(job, 'Checking the pictures', `Replaced ${wrong.length} wrong pictures`)
  } catch (error) {
    if (job.controller.signal.aborted) throw error
    // Checking is a bonus. Without quota for it the list is still fine.
    report(job, 'Checking the pictures', 'Skipped the picture check')
  }
  for (const item of unchecked) item.checked = true
}

/** Ends an interrupted build with the items found so far. */
export async function finishEarly(id: string) {
  return run(id, 'Finishing', async (job) => {
    let list = await load(id)
    try {
      await findPictures(list.items.filter((i) => !i.src && !i.alts.length), sourcesOf(list), job.controller.signal, (m) => report(job, m))
      await fetchPictures(list.items, job.controller.signal, (m) => report(job, m))
    } catch {
      // keep what there is
    }
    list = await saveList({ ...list, status: 'ready', error: undefined })
  })
}

// Changes

function snapshot(list: LiteList): LiteList {
  const { title, groups, items, tiers, slideSize } = structuredClone(list)
  return { ...list, history: [...list.history.slice(-14), { title, groups, items, tiers, slideSize, at: Date.now() }] }
}

export async function undo(id: string) {
  const list = await load(id)
  const last = list.history.at(-1)
  if (!last) return
  const { at: _, ...state } = last
  await saveList({ ...list, ...state, history: list.history.slice(0, -1) })
}

/** A change made by hand, kept undoable. */
export async function edit(id: string, change: (list: LiteList) => void | Promise<void>) {
  const list = snapshot(await load(id))
  await change(list)
  return saveList(list)
}

const EXTRA_COLORS = ['#f783ac', '#63e6be', '#e599f7', '#ced4da', '#ffc078', '#a9e34b']

function tiersFrom(labels: string[], old: Tier[]): Tier[] {
  const palette = [...DEFAULT_TIERS.map((t) => t.color), ...EXTRA_COLORS]
  return labels.slice(0, 12).map((label, i) => {
    const same = old.find((t) => t.label === label)
    return same ?? { id: `t${Date.now().toString(36)}${i}`, label: label.slice(0, 24), color: old[i]?.color ?? palette[i % palette.length]! }
  })
}

export function fix(id: string, request: string) {
  return run(id, 'Working on it', async (job) => {
    const signal = job.controller.signal
    let list = snapshot(await load(id))
    list.messages = [...list.messages, { role: 'user', text: request, at: Date.now() }]
    list = await saveList(list)
    try {
      const urls = [...new Set([...(request.match(/https:\/\/\S+/g) ?? []), ...sourcesOf(list)])].slice(0, 20)
      const text = `${fixPrompt(list, request)}${urls.length ? `\n\nPages you can read if needed:\n${urls.join('\n')}` : ''}`
      const { value } = await ask<{
        reply: string; remove: string[]; rename: { id: string; name: string }[]; add: Found[]
        new_picture: string[]; title: string; tiers: string[]; slide_size: number
      }>({ system: fixSystem(), parts: [{ text }], schema: fixSchema, readUrls: urls.length > 0, signal, onWait: (m) => report(job, m) })

      const remove = new Set(value.remove ?? [])
      list.items = list.items.filter((i) => !remove.has(i.id))
      for (const { id: itemId, name } of value.rename ?? []) {
        const item = list.items.find((i) => i.id === itemId)
        if (item && name?.trim()) item.name = name.trim().slice(0, 100)
      }
      for (const f of value.add ?? []) if (f.group && !list.groups.includes(f.group)) list.groups.push(String(f.group).slice(0, 40))
      const added = addItems(list, value.add ?? [], list.groups)
      if (value.title?.trim()) list.title = value.title.trim().slice(0, 80)
      if (value.tiers?.length) list.tiers = tiersFrom(value.tiers.map(String), list.tiers)
      if (value.slide_size > 0) list.slideSize = Math.min(120, Math.max(6, Math.round(value.slide_size)))

      const repicture = list.items.filter((i) => (value.new_picture ?? []).includes(i.id))
      for (const item of repicture) {
        if (item.src) item.rejected.push(item.src)
        item.src = undefined
        item.pic = undefined
      }
      const needPictures = [...added, ...repicture.filter((i) => !i.alts.some((a) => !i.rejected.includes(a)))]
      list = await saveList(list)
      if (needPictures.length) await findPictures(needPictures, sourcesOf(list), signal, (m) => report(job, m))
      await fetchPictures([...added, ...repicture], signal, (m) => report(job, m))

      const reply = String(value.reply || 'Done.')
      await saveList({ ...list, messages: [...list.messages, { role: 'ai', text: reply, at: Date.now() }] })
    } catch (error) {
      const current = await load(id)
      await saveList({ ...current, messages: [...current.messages, { role: 'ai', text: message(error), at: Date.now() }] })
    }
  })
}

/** Fills in pictures for a list that came from a share link. */
export function fetchShared(id: string) {
  return run(id, 'Saving pictures', async (job) => {
    const list = await load(id)
    await fetchPictures(list.items, job.controller.signal, (m) => report(job, m)).catch(() => undefined)
    const latest = await load(id)
    // Only pictures are filled in, in case the list was changed meanwhile.
    const byId = new Map(list.items.map((i) => [i.id, i]))
    await saveList({ ...latest, items: latest.items.map((i) => (i.src ? i : { ...i, src: byId.get(i.id)?.src, pic: byId.get(i.id)?.pic })) })
  })
}
