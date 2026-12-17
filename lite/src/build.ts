import { DEFAULT_TIERS, type Tier } from '../../shared/types.ts'
import { AIError, ask, type Part } from './gemini.ts'
import { choose, contactSheets, fetchPictures, findPictures, reusePictures, type Sources } from './pictures.ts'
import { aboutPokemon } from './pokemon.ts'
import {
  checkSchema, checkSystem, choosePrompt, chooseSchema, chooseSystem, fixPrompt, fixSchema, fixSystem, MAX_ITEMS,
  planSchema, planSystem,
} from './prompts.ts'
import { getList, newId, saveList } from './store.ts'
import type { Confirmation, LiteItem, LiteList, Plan } from './types.ts'
import { PALETTE } from './tierStyles.ts'
import { articleUrl, catalog, normalize, searchWikipedia, titleOf, topicWords, type Candidate } from './wiki.ts'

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

/** The home of a site from a URL the AI gave, if it's a real https address. */
const origin = (url: unknown) => {
  try {
    return /^https:\/\/[^\s/]+/.test(String(url ?? '')) ? new URL(String(url)).origin : undefined
  } catch {
    return undefined
  }
}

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
    const started = Date.now()
    try {
      // Hints only: when Wikipedia is slow, the AI goes without them rather than waiting.
      const hints = await Promise.race([
        searchWikipedia(list.prompt, job.controller.signal),
        new Promise<[]>((resolve) => setTimeout(() => resolve([]), 3000)),
      ])
      const text = [
        `Request: ${list.prompt}`,
        note && list.plan ? `Your earlier reading was: ${JSON.stringify(list.plan)}\nThe person says that's not it: ${note}` : '',
        hints.length ? `English Wikipedia pages that exist and may help:\n${hints.map((h) => `${h.title}: ${h.url}`).join('\n')}` : '',
      ].filter(Boolean).join('\n\n')
      const { value } = await ask<Omit<Plan, 'groups' | 'questions'> & { groups: Omit<Plan['groups'][number], 'id'>[]; questions: Omit<Plan['questions'][number], 'id'>[] }>({
        system: planSystem(), parts: [{ text }], schema: planSchema, maxTokens: 8192,
        signal: job.controller.signal, onWait: (m) => report(job, m),
        onUsage: meter(list),
      })
      const planned: Plan = {
        title: String(value.title || list.prompt).slice(0, 80),
        understanding: String(value.understanding ?? ''),
        fan_wiki: origin(value.fan_wiki),
        more_wikis: [...new Set((Array.isArray(value.more_wikis) ? value.more_wikis : []).map(origin).filter((o): o is string => !!o))].slice(0, 2),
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
        item_kind: String(value.item_kind ?? '').trim().slice(0, 40) || undefined,
        wiki_language: /^[a-z]{2,3}$/.test(String(value.wiki_language ?? '')) ? String(value.wiki_language) : undefined,
        tiers: (Array.isArray(value.tiers) ? value.tiers : []).map((t) => String(t).trim().slice(0, 24)).filter(Boolean).slice(0, 12),
        tier_theme: themeOf(value.tier_theme),
      }
      if (!planned.groups.length) {
        planned.groups.push({ id: 'g1', label: planned.title.slice(0, 28), included: true, note: '', sources: [] })
      }
      if (list.stats) {
        const seconds = Math.round((Date.now() - started) / 1000)
        list.stats.seconds += seconds
        list.stats.phases = { ...list.stats.phases, plan: (list.stats.phases?.plan ?? 0) + seconds }
      }
      list = await saveList({ ...list, plan: planned, title: planned.title, status: 'confirm', stats: list.stats })
    } catch (error) {
      await saveList({ ...(await load(id)), status: 'error', error: message(error) })
    }
  })
}

/** The AI's tier names for the topic, if it gave usable ones. */
function themeOf(theme: unknown): Plan['tier_theme'] {
  const t = theme as { name?: unknown; tiers?: unknown } | undefined
  const tiers = (Array.isArray(t?.tiers) ? t.tiers : []).map((l) => String(l).trim().slice(0, 24)).filter(Boolean)
  return tiers.length >= 2 ? { name: String(t?.name ?? '').trim().slice(0, 24), tiers: [...new Set(tiers)].slice(0, 12) } : undefined
}

/** Starts making the list. `tiers` are the tier names picked on the confirm screen. */
export async function confirm(id: string, confirmation: Confirmation, tierLabels?: string[]) {
  const list = await load(id)
  const groups = list.plan!.groups.filter((g) => confirmation.included.includes(g.id)).map((g) => g.label)
  // The picked names, or the tiers asked for in the request ("a row for games I haven't played").
  const labels = tierLabels?.length ? tierLabels : list.plan!.tiers
  const tiers = labels?.length ? tiersFrom(labels, DEFAULT_TIERS) : list.tiers
  await saveList({ ...list, confirmation, groups, tiers, status: 'building', done: [], items: [], nextItem: 1, error: undefined })
  void build(id)
}

// Building

/** Items one answer can hold comfortably. Requests are what the free plan runs out of, so a list is asked for in as few as possible. */
const PER_REQUEST = 250

/** AI requests a list will take: one per part, and one to check the pictures. */
export function requestsFor(plan: Plan, included: string[]) {
  const groups = plan.groups.filter((g) => included.includes(g.id)).length
  return Math.min(Math.max(groups, 1), Math.max(1, Math.ceil(plan.estimated_items / PER_REQUEST))) + 1
}

/** The groups split into as few requests as the list's size allows. */
function chunks(list: LiteList) {
  const groups = list.plan!.groups.filter((g) => list.confirmation!.included.includes(g.id))
  const count = Math.min(groups.length, Math.max(1, Math.ceil(list.plan!.estimated_items / PER_REQUEST)))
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

/** An item the AI chose or named. `page` and `seen` come from the catalog row it was picked from. */
type Found = { name: string; group: string; article?: string; wiki?: string; page?: string; seen?: string }

export const picturesFrom = (list: LiteList): Sources => ({
  pages: sourcesOf(list),
  fanWiki: list.plan?.fan_wiki,
  moreWikis: list.plan?.more_wikis,
  kind: list.plan?.item_kind,
  lang: list.plan?.wiki_language,
  topic: topicWords(list.title, list.plan?.item_kind, ...list.groups),
  pokemon: aboutPokemon([list.prompt, list.title, list.plan?.fan_wiki, ...sourcesOf(list)].join(' ')),
})

/** Adds found items, merging the same thing found under several groups. Returns the new ones. */
function addItems(list: LiteList, found: Found[], groups: string[]) {
  const byName = new Map(list.items.map((i) => [normalize(i.name), i]))
  const fanWiki = list.plan?.fan_wiki
  const added: LiteItem[] = []
  for (const f of found) {
    const name = String(f.name ?? '').trim().slice(0, 100)
    if (!name || list.items.length >= MAX_ITEMS) continue
    const group = groups.includes(f.group) ? f.group : (groups.find((g) => normalize(g) === normalize(String(f.group))) ?? groups[0] ?? f.group)
    const article = String(f.article ?? '').trim()
    const page = f.page ?? (article && fanWiki ? articleUrl(fanWiki, article) : undefined)
    const wiki = String(f.wiki ?? '').trim() || undefined
    const existing = byName.get(normalize(name))
    if (existing) {
      if (group && !existing.groups.includes(group)) existing.groups.push(group)
      existing.page ??= page
      existing.wiki ||= wiki
      existing.seen ??= f.seen
      continue
    }
    const item: LiteItem = { id: `i${list.nextItem++}`, name, groups: group ? [group] : [], page, wiki, seen: f.seen, alts: [], rejected: [] }
    list.items.push(item)
    byName.set(normalize(name), item)
    added.push(item)
  }
  return added
}

/** Counts a job's AI use into the list's statistics. */
/** Counts a fix's AI use separately, so the list's own cost stays what it took to make. */
function meterFix(list: LiteList) {
  list.stats ??= { requests: 0, tokens: 0, seconds: 0 }
  const fixes = (list.stats.fixes ??= { count: 0, requests: 0, tokens: 0 })
  return (tokens: number) => {
    fixes.requests += 1
    fixes.tokens += tokens
  }
}

function meter(list: LiteList) {
  list.stats ??= { requests: 0, tokens: 0, seconds: 0 }
  return (tokens: number) => {
    list.stats!.requests += 1
    list.stats!.tokens += tokens
  }
}

export function build(id: string) {
  return run(id, 'Making the list', async (job) => {
    let list = await saveList({ ...(await load(id)), status: 'building', error: undefined })
    const clock = phaseClock(list)
    const onUsage = meter(list)
    const notes: string[] = []
    try {
      const todo = chunks(list).filter((c) => !list.done.includes(c.key))
      list = await listItems(list, todo, job, onUsage, notes, async (l, chunk, count) => {
        l.done.push(chunk.key)
        report(job, job.step, `${chunk.labels.join(', ')}: ${count} items`)
        return saveList(l)
      })
      if (!list.items.length) throw new AIError('other', "The AI didn't find anything for this. Try wording it differently.")
      // Same-name items from several groups come back in any order; keep the groups' order.
      list.items.sort((a, b) => list.groups.indexOf(a.groups[0]!) - list.groups.indexOf(b.groups[0]!))
      clock.end('list')
      // The list opens now, to rank while the pictures come in.
      const note = shortNote(notes)
      const full = list.items.length >= MAX_ITEMS ? ` That's the most a list can hold (${MAX_ITEMS}), so some may be left out.` : ''
      list = await saveList({ ...list, status: 'ready', picturesPending: true, note: `${note}${full}`.trim() || undefined })
    } catch (error) {
      clock.end('list')
      await saveList({ ...(await load(id)), stats: list.stats, status: 'error', error: message(error) })
      return
    }
    await pictureWork(id, job)
  })
}

/** Finds pictures for a list that's open for ranking, and checks them. Picks up where it stopped if interrupted. */
export function finishPictures(id: string) {
  return run(id, 'Finding pictures', (job) => pictureWork(id, job))
}

/**
 * The picture half of making a list. The list is already on screen and may be changed meanwhile (renamed items,
 * tiers, a picture chosen by hand), so only the pictures this work finds are written back, item by item, and only
 * where nobody changed that item's picture in the meantime.
 */
async function pictureWork(id: string, job: Job) {
  const signal = job.controller.signal
  const start = await load(id)
  // Kept apart from the saved list, which is read afresh each time pictures are written back.
  const stats = (start.stats ??= { requests: 0, tokens: 0, seconds: 0 })
  const done = [...start.done]
  const clock = phaseClock(start)
  const onUsage = meter(start)
  const items = structuredClone(start.items)
  const written = new Map(items.map((i) => [i.id, `${i.src}|${i.pic}`]))
  let saving = Promise.resolve()
  const flush = () => (saving = saving.then(async () => {
    const current = await load(id)
    const mine = new Map(items.map((i) => [i.id, i]))
    current.items = current.items.map((item) => {
      const found = mine.get(item.id)
      if (!found || written.get(item.id) !== `${item.src}|${item.pic}`) return item
      written.set(item.id, `${found.src}|${found.pic}`)
      return { ...item, src: found.src, pic: found.pic, alts: found.alts, rejected: found.rejected, checked: found.checked }
    })
    await saveList({ ...current, stats, done })
  }))
  let last = 0
  const soon = () => {
    if (Date.now() - last < 1500) return
    last = Date.now()
    void flush()
  }
  try {
    if (!done.includes('pictures')) {
      report(job, 'Finding pictures')
      const reused = await reusePictures(start, items)
      if (reused) report(job, 'Finding pictures', `Reused ${reused} pictures from your other lists`)
      // Said as pictures work, since the list is already on screen.
      const say = (m: string) => report(job, /picture/i.test(m) ? m : `Finding pictures: ${m.charAt(0).toLowerCase()}${m.slice(1)}`)
      await findPictures(items.filter((i) => !i.src && !i.pic), picturesFrom(start), signal, say)
      await fetchPictures(items, signal, say, soon)
      clock.end('pictures')
      done.push('pictures')
      await flush()
      report(job, 'Pictures', `${items.filter((i) => i.src || i.pic).length} of ${items.length} have a picture`)
    }
    if (!done.includes('check')) {
      await checkPictures({ ...start, items }, job, onUsage)
      clock.end('check')
      done.push('check')
      await flush()
    }
  } catch (error) {
    // Stopped part way: the list stays usable, and opening it again carries on.
    await flush().catch(() => undefined)
    if (!signal.aborted) report(job, 'Pictures', message(error))
    return
  }
  await saving
  const current = await load(id).catch(() => undefined)
  if (!current) return
  const missing = current.items.filter((i) => !i.src && !i.pic).length
  const summary = `${current.items.length} items${missing ? `, ${missing} without a picture` : ''}.${current.note ? ` ${current.note}` : ''}`
  await saveList({
    ...current, stats, done, picturesPending: undefined,
    messages: [...current.messages, { role: 'ai', text: summary, at: Date.now() }],
  })
}

/** Records how long each stage of making a list took, in its statistics. */
function phaseClock(list: LiteList) {
  list.stats ??= { requests: 0, tokens: 0, seconds: 0 }
  let from = Date.now()
  return {
    end(phase: 'plan' | 'list' | 'pictures' | 'check') {
      const seconds = Math.round((Date.now() - from) / 1000)
      from = Date.now()
      const phases = (list.stats!.phases ??= {})
      phases[phase] = (phases[phase] ?? 0) + seconds
      list.stats!.seconds += seconds
    },
  }
}

type Chunk = ReturnType<typeof chunks>[number]
type Pick = Candidate & { groups: string[] }

/**
 * What the groups' catalog pages list, read by the app itself: a name, a link and a picture for each row.
 * Also the pages that gave nothing, for the AI to read instead.
 */
async function collect(list: LiteList, chunk: Chunk, job: Job) {
  const byName = new Map<string, Pick>()
  const unread: string[] = []
  const groups = list.plan?.groups.filter((g) => chunk.labels.includes(g.label)) ?? []
  const urls = [...new Set([...groups.flatMap((g) => g.sources), ...chunk.sources])]
  if (urls.length) report(job, `Reading ${urls.length === 1 ? 'the catalog page' : `${urls.length} catalog pages`}`)
  const pages = await Promise.all(urls.map(async (url) => ({ url, found: await catalog(url, job.controller.signal).catch(() => [] as Candidate[]) })))
  for (const { url, found } of pages) {
    if (!found.length) unread.push(url)
    // Which groups a page is about, when it's one group's source; otherwise the AI decides.
    const about = groups.filter((g) => g.sources.includes(url)).map((g) => g.label)
    for (const c of found) {
      const key = normalize(c.name)
      const known = byName.get(key)
      if (known) {
        known.href ??= c.href
        known.src ??= c.src
        for (const g of about) if (!known.groups.includes(g)) known.groups.push(g)
      } else byName.set(key, { ...c, groups: [...about] })
    }
  }
  const candidates = [...byName.values()].slice(0, 3000)
  if (candidates.length) report(job, job.step, `${candidates.length} names on the catalog pages`)
  return { candidates, unread }
}

/** The English Wikipedia title of a link, when it is one. */
const wikipediaTitle = (href?: string) => (href && /^https:\/\/en\.(m\.)?wikipedia\.org\/wiki\//.test(href) ? titleOf(href) : undefined)

type Choice = {
  picked?: { group: string; numbers: number[] }[]
  renamed?: { number: number; name: string }[]
  others?: Found[]
  note?: string
}

/**
 * Has the AI choose the items of some groups from what their catalog pages list, adding what they miss: two parts
 * at a time. Without `missing`, it makes the list; with it, it looks for what a finished list lacks.
 */
async function listItems(
  list: LiteList, todo: Chunk[], job: Job, onUsage: (tokens: number) => void, notes: string[],
  done: (list: LiteList, chunk: Chunk, count: number) => Promise<LiteList>, missing?: { request: string },
) {
  const signal = job.controller.signal
  report(job, `Listing ${todo.map((c) => c.labels.join(', ')).join(', ')}`)
  await pool(todo, 2, async (chunk) => {
    const { candidates, unread } = await collect(list, chunk, job)
    const names: string[] = missing ? list.items.map((i) => i.name) : []
    const before = names.length
    // A long answer can be cut off; then ask for the rest, at most twice.
    for (let round = 0; round < 3; round++) {
      const listed = new Set(names.map(normalize))
      const open = candidates.filter((c) => !listed.has(normalize(c.name)))
      const why = missing && round === 0 ? 'missing' : 'cut off'
      report(job, open.length ? `Choosing from ${open.length} names` : 'Asking the AI for the items')
      const { value, truncated } = await ask<Choice>({
        system: chooseSystem(),
        parts: [{ text: choosePrompt(list, chunk.labels, unread, { already: names, why, request: missing?.request }, open) }],
        schema: chooseSchema,
        readUrls: unread.length > 0,
        signal,
        onWait: (m) => report(job, m),
        onUsage,
        onText: progressOf(job, names.length - before),
      })
      const renamed = new Map((value.renamed ?? []).map((r) => [Number(r.number), String(r.name ?? '').trim()]))
      const found: Found[] = (value.picked ?? []).flatMap((p) => (p.numbers ?? []).flatMap((n) => {
        const c = open[Number(n) - 1]
        if (!c) return []
        return [{ name: renamed.get(Number(n)) || c.name, group: String(p.group), page: c.href, seen: c.src, wiki: wikipediaTitle(c.href) }]
      }))
      found.push(...(value.others ?? []))
      addItems(list, found, list.groups)
      names.push(...found.map((f) => f.name))
      if (typeof value.note === 'string' && value.note) notes.push(value.note)
      if (!truncated || !found.length || list.items.length >= MAX_ITEMS) break
    }
    list = await done(list, chunk, new Set(names.slice(before)).size)
  })
  return list
}

/** Shows how many items the AI has written so far, from its answer as it arrives. */
function progressOf(job: Job, before: number) {
  let shown = -1
  return (text: string) => {
    const picked = [...text.matchAll(/"numbers"\s*:\s*\[([^\]]*)/g)].reduce((n, m) => n + (m[1]!.match(/\d+/g)?.length ?? 0), 0)
    const others = text.split('"others"')[1]?.match(/"name"\s*:/g)?.length ?? 0
    const count = before + picked + others
    if (count === shown) return
    shown = count
    report(job, count ? `Choosing the items: ${count} so far` : 'The AI is answering')
  }
}

async function pool<T>(list: T[], size: number, work: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) await work(list[next++]!)
  }))
}

/** The first sentence of the first two notes, so the summary stays a summary. */
function shortNote(notes: string[]) {
  const sentences = notes.filter(Boolean).slice(0, 2).map((n) => n.trim().match(/^.*?[.!?](\s|$)/)?.[0].trim() ?? n.trim())
  const text = sentences.join(' ')
  return text.length > 240 ? `${text.slice(0, 237).replace(/\s+\S*$/, '')}…` : text
}

/** Shows the AI the pictures on numbered sheets in one request, and replaces the ones it says are wrong. */
async function checkPictures(list: LiteList, job: Job, onUsage?: (tokens: number) => void) {
  const unchecked = list.items.filter((i) => i.pic && !i.checked)
  if (!unchecked.length) return
  report(job, 'Checking the pictures')
  const sheets = (await contactSheets(unchecked)).slice(0, 10)
  if (!sheets.length) return
  const numbers = new Map(sheets.flatMap((s) => [...s.numbers]))
  const parts: Part[] = [
    { text: `Tier list: ${list.title}${list.plan?.item_kind ? `. Every item is a ${list.plan.item_kind}.` : ''}\n\n${[...numbers].map(([n, i]) => `${n}: ${i.name} (${i.groups.join(', ')})`).join('\n')}` },
    ...sheets.map((s) => ({ inlineData: { mimeType: 'image/jpeg', data: s.data } })),
  ]
  try {
    const { value } = await ask<{ wrong: number[] }>({
      system: checkSystem, parts, schema: checkSchema, maxTokens: 4096,
      signal: job.controller.signal, onWait: (m) => report(job, m),
      onUsage,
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
      await findPictures(list.items.filter((i) => !i.src && !i.pic && !i.alts.length), picturesFrom(list), job.controller.signal, (m) => report(job, m))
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

function tiersFrom(labels: string[], old: Tier[]): Tier[] {
  const palette = PALETTE
  return labels.slice(0, 12).map((label, i) => {
    const same = old.find((t) => t.label === label)
    return same ?? { id: `t${Date.now().toString(36)}${i}`, label: label.slice(0, 24), color: old[i]?.color ?? palette[i % palette.length]! }
  })
}

type FixAnswer = {
  reply: string; remove: string[]; rename: { id: string; name: string }[]; add: Found[]
  new_picture: ({ id: string; article?: string; wiki?: string } | string)[]; title: string; tiers: string[]; slide_size: number
  find_more?: boolean; more_sources?: string[]
}

export function fix(id: string, request: string) {
  return run(id, 'Asking the AI', async (job) => {
    const signal = job.controller.signal
    let list = snapshot(await load(id))
    list.messages = [...list.messages, { role: 'user', text: request, at: Date.now() }]
    list = await saveList(list)
    try {
      const urls = [...new Set([...(request.match(/https:\/\/\S+/g) ?? []), ...sourcesOf(list)])].slice(0, 20)
      const text = `${fixPrompt(list, request)}${urls.length ? `\n\nPages you can read if needed:\n${urls.join('\n')}` : ''}`
      const { value } = await ask<FixAnswer>({
        system: fixSystem(), parts: [{ text }], schema: fixSchema, readUrls: urls.length > 0, signal,
        onWait: (m) => report(job, m), onUsage: meterFix(list),
      })
      list.stats!.fixes!.count += 1
      report(job, 'Making the changes')
      const done: string[] = []
      const count = (n: number, what: string) => n > 0 && done.push(`${n} ${what}`)

      const remove = new Set(value.remove ?? [])
      const before = list.items.length
      list.items = list.items.filter((i) => !remove.has(i.id))
      count(before - list.items.length, 'removed')
      let renamed = 0
      for (const { id: itemId, name } of value.rename ?? []) {
        const item = list.items.find((i) => i.id === itemId)
        if (item && name?.trim() && name.trim() !== item.name) {
          item.name = name.trim().slice(0, 100)
          renamed++
        }
      }
      count(renamed, 'renamed')
      for (const f of value.add ?? []) if (f.group && !list.groups.includes(f.group)) list.groups.push(String(f.group).slice(0, 40))
      const added = addItems(list, value.add ?? [], list.groups)
      count(added.length, 'added')
      if (value.title?.trim() && value.title.trim() !== list.title) {
        list.title = value.title.trim().slice(0, 80)
        done.push('new title')
      }
      if (value.tiers?.length) {
        list.tiers = tiersFrom(value.tiers.map(String), list.tiers)
        done.push('new tiers')
      }
      if (value.slide_size > 0) {
        list.slideSize = Math.min(120, Math.max(6, Math.round(value.slide_size)))
        done.push(`${list.slideSize} items per slide`)
      }

      // Wrong pictures: searched for again, from the page the AI suggests if it gave one.
      const asked = new Map((value.new_picture ?? []).map((p) =>
        typeof p === 'string' ? [p, { article: '', wiki: '' }] : [p.id, { article: String(p.article ?? '').trim(), wiki: String(p.wiki ?? '').trim() }]))
      const repicture = list.items.filter((i) => asked.has(i.id))
      const fanWiki = list.plan?.fan_wiki
      for (const item of repicture) {
        if (item.src) item.rejected.push(item.src)
        item.src = undefined
        item.pic = undefined
        const { article, wiki } = asked.get(item.id)!
        if (article && fanWiki) item.page = articleUrl(fanWiki, article)
        if (wiki) item.wiki = wiki
      }
      // "A lot is missing": every group again, against its source pages, for what the list lacks.
      let more: LiteItem[] = []
      if (value.find_more) {
        // Pages the person pasted come first, then catalogs the AI knows of.
        const pasted = request.match(/https:\/\/\S+/g) ?? []
        const extra = [...new Set([...pasted, ...(value.more_sources ?? []).map(String)].filter((u) => /^https:\/\/\S+$/.test(u)))].slice(0, 6)
        const first = list.plan?.groups.find((g) => list.confirmation?.included.includes(g.id))
        if (first) first.sources = [...new Set([...first.sources, ...extra])]
        const todo = list.plan && list.confirmation
          ? chunks(list).map((c) => ({ ...c, sources: [...new Set([...c.sources, ...extra])].slice(0, 20) }))
          : [{ key: 'more', labels: list.groups, sources: extra }]
        const known = new Set(list.items.map((i) => i.id))
        list = await listItems(list, todo, job, meterFix(list), [], async (l) => l, { request })
        more = list.items.filter((i) => !known.has(i.id))
        done.push(more.length ? `${more.length} missing item${more.length === 1 ? '' : 's'} added` : 'no missing items found')
        if (list.items.length >= MAX_ITEMS) done.push(`the list is at its limit of ${MAX_ITEMS} items`)
      }

      const needPictures = [...added, ...more, ...repicture]
      list = await saveList(list)
      if (needPictures.length) {
        report(job, `Finding pictures for ${needPictures.length} items`)
        await reusePictures(list, needPictures)
        const stillNeed = needPictures.filter((i) => !i.src && !i.pic)
        if (stillNeed.length) await findPictures(stillNeed, picturesFrom(list), signal, (m) => report(job, m))
        await fetchPictures(needPictures, signal, (m) => report(job, m))
      }
      const found = repicture.filter((i) => i.src).length
      if (repicture.length) {
        done.push(`${found} new picture${found === 1 ? '' : 's'}`)
        const none = repicture.filter((i) => !i.src)
        if (none.length) {
          done.push(`no other picture found for ${none.length <= 3 ? none.map((i) => i.name).join(', ') : `${none.length} items`} (tap one to add a picture yourself)`)
        }
      }

      const changes = done.length ? `Changed: ${done.join('; ')}.` : 'Nothing was changed.'
      const reply = String(value.reply || (done.length ? 'Done.' : ''))
      await saveList({ ...list, messages: [...list.messages, { role: 'ai', text: reply, changes, at: Date.now() }] })
    } catch (error) {
      const current = await load(id)
      await saveList({
        ...current,
        stats: list.stats,
        messages: [...current.messages, { role: 'ai', text: message(error), changes: 'Nothing was changed.', at: Date.now() }],
      })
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

/** A copy to trim into a new template, without asking the AI. */
export async function copyList(id: string) {
  const list = structuredClone(await load(id))
  const now = Date.now()
  const copy: LiteList = {
    ...list, id: newId(), title: `${list.title} (copy)`.slice(0, 80), messages: [], history: [], from: undefined,
    stats: undefined, createdAt: now, updatedAt: now,
  }
  await saveList(copy)
  return copy.id
}

/** Changes the tiers by hand. Items in a deleted tier go back to unranked. */
export function setTiers(id: string, tiers: Tier[]) {
  return edit(id, (list) => {
    list.tiers = tiers
  })
}
