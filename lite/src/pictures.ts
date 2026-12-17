import { pokemonPictures } from './pokemon.ts'
import { within } from './signals.ts'
import { getLists, getPic, putPic } from './store.ts'
import type { LiteItem, LiteList } from './types.ts'
import {
  apiFor, articleUrl, formPictures, formWords, leadImages, normalize, pageEntries, pageImages, pathKey, previewImage, searchArticles, searchPictures,
  target, titleOf, withoutBrackets, commonsPictures, sameName, wikipediaIn,
  WIKIPEDIA, type Entry, type PageImage,
} from './wiki.ts'

const SIZE = 256

type Progress = (message: string) => void

async function pool<T>(list: T[], size: number, work: (item: T, index: number) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) {
      const index = next++
      await work(list[index]!, index)
    }
  }))
}

export type Sources = {
  pages: string[]
  fanWiki?: string
  /** More fan wikis about the topic, in case the main one turns the app away. */
  moreWikis?: string[]
  /** The list is about Pokémon: official artwork comes first. */
  pokemon?: boolean
  /** What the items are, as Wikipedia would say ("video game", "film"), to search Wikipedia by name. */
  kind?: string
  /** The Wikipedia language most likely to have the items when it isn't English ("es" for Dominican food). */
  lang?: string
  /** Words that say what the list is about, to keep namesakes out of photo searches. */
  topic?: string[]
}

/**
 * Finds picture candidates for items, best first: the item's own fan wiki page, the list pages the AI
 * read, a search of the fan wiki by name, its Wikipedia article, and page previews.
 */
export async function findPictures(items: LiteItem[], where: Sources, signal: AbortSignal, progress: Progress) {
  if (!items.length) return
  const candidates = new Map<string, string[]>(items.map((i) => [i.id, []]))
  const add = (item: LiteItem, src?: string) => {
    if (src && !item.rejected.includes(src) && !candidates.get(item.id)!.includes(src)) candidates.get(item.id)!.push(src)
  }
  const missing = () => items.filter((i) => !candidates.get(i.id)!.length)
  // The page each picture came from, when known, to tell which item a shared picture really shows.
  const pageOf = new Map<string, string>()

  // A form ("Mega Charizard X") usually leads to its subject's page ("Charizard"), whose main picture shows
  // the plain one. Those are set aside to look for the form's own file on that page, and used only as a last resort.
  const forms: { item: LiteItem; api: string; hit: PageImage }[] = []
  const tried = new Set<string>()
  const fallback = new Map<string, string[]>()
  const take = (item: LiteItem, api: string, hit?: PageImage) => {
    if (!hit) return
    if (!formWords(item.name, hit.page)) {
      pageOf.set(hit.src, hit.page)
      return add(item, hit.src)
    }
    const key = `${item.id}|${api}|${hit.page}`
    if (tried.has(key)) return
    tried.add(key)
    forms.push({ item, api, hit })
    if (!hit.loose) fallback.set(item.id, [...(fallback.get(item.id) ?? []), hit.src])
  }
  const settleForms = async () => {
    const todo = forms.splice(0).filter((f) => !candidates.get(f.item.id)!.length)
    if (!todo.length) return
    progress(`Looking for pictures of ${todo.length} forms`)
    const byApi = new Map<string, typeof todo>()
    for (const f of todo) byApi.set(f.api, [...(byApi.get(f.api) ?? []), f])
    for (const [api, list] of byApi) {
      const found = await formPictures(api, list.map((f) => ({ name: f.item.name, page: f.hit.page, main: f.hit.file })), signal)
      for (const f of list) add(f.item, found.get(f.item.name))
    }
  }

  // 0. Pokémon: official artwork of the exact form, from one download of the whole Pokédex.
  if (where.pokemon) {
    progress('Looking up Pokémon artwork')
    const found = await pokemonPictures(items.map((i) => i.name), signal)
    for (const item of items) add(item, found.get(item.name))
  }

  // 1. Each item's own page, asked in batches from wikis with an API.
  progress('Looking up pictures on the wikis')
  const byApi = new Map<string, LiteItem[]>()
  for (const item of items) {
    const at = item.page ? target(item.page) : undefined
    if (at && 'api' in at) byApi.set(at.api, [...(byApi.get(at.api) ?? []), item])
  }
  for (const [api, list] of byApi) {
    const titles = list.map((i) => (target(i.page!) as { title: string }).title)
    const found = await pageImages(api, titles, signal)
    list.forEach((item, n) => take(item, api, found.get(titles[n]!)))
  }
  await settleForms()

  // 1b. The picture beside the item on the catalog page it was picked from.
  for (const item of items) add(item, item.seen)

  // 2. The list pages the AI was pointed at: match their pictures by link, then by name.
  const pages = [...new Set(where.pages)].slice(0, 12)
  const entries: Entry[] = []
  if (pages.length) progress('Reading the source pages')
  await pool(pages, 3, async (url) => {
    entries.push(...await pageEntries(url, signal))
  })
  const byHref = new Map<string, string>()
  const byName = new Map<string, string>()
  for (const entry of entries) {
    for (const href of entry.hrefs) if (!byHref.has(href)) byHref.set(href, entry.src)
    for (const name of entry.names) if (!byName.has(name)) byName.set(name, entry.src)
  }
  for (const item of items) {
    if (item.page && !formWords(item.name, titleOf(item.page))) add(item, byHref.get(pathKey(item.page, item.page)))
    add(item, byName.get(normalize(item.name)))
  }

  // 3. The topic's fan wikis, searched by name. This finds most things that have no Wikipedia article.
  const wikis = [...new Set([where.fanWiki, ...(where.moreWikis ?? []), ...pages]
    .filter((u): u is string => !!u && !/wikipedia\.org/.test(u)).map((u) => new URL(u).origin))]
  for (const wiki of wikis) {
    const api = await apiFor(wiki, signal)
    const todo = missing()
    if (!api || !todo.length) continue
    progress(`Searching ${new URL(wiki).hostname} for ${todo.length} pictures`)
    const found = await searchPictures(api, todo.map((i) => i.name), signal)
    for (const item of todo) take(item, api, found.get(item.name))
  }

  // 4. The item's own Wikipedia article. Articles that exist without a main picture are noted for step 7.
  const bare = new Map<string, string>()
  const withWiki = items.filter((i) => i.wiki)
  if (withWiki.length) {
    const noPicture = new Map<string, string>()
    const found = await pageImages(WIKIPEDIA, withWiki.map((i) => i.wiki!), signal, noPicture)
    for (const item of withWiki) {
      take(item, WIKIPEDIA, found.get(item.wiki!))
      const page = noPicture.get(item.wiki!)
      if (page && !formWords(item.name, page)) bare.set(item.id, page)
    }
  }
  await settleForms()

  // 5. Wikis that ask apps to stay off their API (Mario Wiki): the picture each article shows in link
  //    previews, reading only the top of the page. Articles are guessed from the name if the AI gave none.
  const htmlWiki = wikis.find((w) => { const t = target(`${w}/wiki/x`); return !!t && 'html' in t })
  const pagesToRead = missing().flatMap((item) => {
    const url = item.page && 'html' in (target(item.page) ?? {}) ? item.page : htmlWiki ? articleUrl(htmlWiki, item.name) : undefined
    return url ? [{ item, url }] : []
  })
  if (pagesToRead.length) progress(`Reading ${pagesToRead.length} item pages`)
  await pool(pagesToRead.slice(0, 300), 4, async ({ item, url }) => add(item, await previewImage(url, signal)))

  // 6. Wikipedia searched by name, for items the AI gave no article for, or the wrong one ("Celeste" is a
  //    disambiguation page; "Celeste video game" finds "Celeste (video game)").
  // First "Name (kind)" for up to 50 items a request, which is how Wikipedia titles most same-named articles.
  const byKind = where.kind ? missing().filter((i) => !bare.has(i.id)) : []
  if (byKind.length) {
    const titles = byKind.map((i) => `${withoutBrackets(i.name).trim()} (${where.kind})`)
    const noPicture = new Map<string, string>()
    const found = await pageImages(WIKIPEDIA, titles, signal, noPicture)
    byKind.forEach((item, n) => {
      take(item, WIKIPEDIA, found.get(titles[n]!))
      const page = noPicture.get(titles[n]!)
      if (page && !formWords(item.name, page)) bare.set(item.id, page)
    })
  }
  const unsearched = missing().filter((i) => !bare.has(i.id))
  if (unsearched.length) {
    progress(`Searching Wikipedia for ${unsearched.length} pictures`)
    const found = await searchArticles(WIKIPEDIA, unsearched.map((i) => i.name), where.kind, signal)
    for (const item of unsearched) {
      const hit = found.get(item.name)
      if (!hit) continue
      if (hit.src) take(item, WIKIPEDIA, { src: hit.src, page: hit.page, file: hit.file })
      else if (!formWords(item.name, hit.page)) bare.set(item.id, hit.page)
    }
    await settleForms()
  }

  // 7. Articles Wikipedia gives no main picture, usually because it's a wide logo: the first picture at the top.
  const leads = missing().filter((i) => bare.has(i.id))
  if (leads.length) {
    progress(`Reading ${leads.length} Wikipedia articles for a picture`)
    const found = await leadImages(WIKIPEDIA, leads.map((i) => bare.get(i.id)!), signal)
    for (const item of leads) add(item, found.get(bare.get(item.id)!))
  }

  // 8. The Wikipedia in the topic's own language, which has many local things English Wikipedia doesn't.
  const local = where.lang && where.lang !== 'en' ? wikipediaIn(where.lang) : undefined
  if (local && missing().length) {
    const todo = missing()
    progress(`Searching the ${where.lang} Wikipedia for ${todo.length} pictures`)
    const titles = todo.map((i) => withoutBrackets(i.name).trim())
    const noPicture = new Map<string, string>()
    const exact = await pageImages(local, titles, signal, noPicture)
    const localBare = new Map<string, string>()
    todo.forEach((item, n) => {
      take(item, local, exact.get(titles[n]!))
      const page = noPicture.get(titles[n]!)
      if (page && !formWords(item.name, page)) localBare.set(item.id, page)
    })
    const rest = missing().filter((i) => todo.includes(i) && !localBare.has(i.id))
    if (rest.length) {
      const found = await searchArticles(local, rest.map((i) => i.name), '', signal)
      for (const item of rest) {
        const hit = found.get(item.name)
        if (hit?.src) take(item, local, { src: hit.src, page: hit.page, file: hit.file })
        else if (hit && !formWords(item.name, hit.page)) localBare.set(item.id, hit.page)
      }
    }
    const leadsHere = missing().filter((i) => localBare.has(i.id))
    if (leadsHere.length) {
      const found = await leadImages(local, leadsHere.map((i) => localBare.get(i.id)!), signal)
      for (const item of leadsHere) add(item, found.get(localBare.get(item.id)!))
    }
    await settleForms()
  }

  // 9. Photos on Wikimedia Commons whose file name has every word of the item's name.
  if (missing().length) {
    const todo = missing()
    progress(`Searching Wikimedia Commons for ${todo.length} pictures`)
    const found = await commonsPictures(todo.map((i) => i.name), where.topic ?? [], signal)
    for (const item of todo) add(item, found.get(item.name))
  }

  // 10. A picture address the AI gave. It's checked when downloaded, since a made-up address won't load.
  for (const item of items) add(item, item.hint)

  // 11. Last resort for a form: its subject's picture, which is better than none.
  for (const item of items) for (const src of fallback.get(item.id) ?? []) add(item, src)

  // The same picture first in line for different items shows at most one of them: often a broad article many
  // names lead to ("Dominican cuisine"), or a list page's row with several dishes. It's kept only for an item its
  // page is named after, and the others move on to their next picture.
  const firsts = new Map<string, LiteItem[]>()
  for (const item of items) {
    const first = candidates.get(item.id)![0]
    if (first) firsts.set(first, [...(firsts.get(first) ?? []), item])
  }
  for (const [src, sharing] of firsts) {
    if (sharing.length < 2 || new Set(sharing.map((i) => normalize(i.name))).size < 2) continue
    const page = pageOf.get(src)
    for (const item of sharing) {
      if (page && sameName(page, item.name)) continue
      candidates.set(item.id, candidates.get(item.id)!.filter((c) => c !== src))
      item.rejected.push(src)
    }
  }

  for (const item of items) {
    const found = candidates.get(item.id)!
    item.alts = [...found, ...item.alts.filter((a) => !found.includes(a))].filter((a) => !item.rejected.includes(a))
  }
}

/** What identifies an item across lists: its pages, and its name within the same fan wiki. */
function identities(item: LiteItem, list: LiteList) {
  const keys: string[] = []
  // The subject's page doesn't identify a form of it: "Mega Charizard X" may point at the page "Charizard".
  if (item.page && !formWords(item.name, titleOf(item.page))) keys.push(`page:${pathKey(item.page, item.page)}`)
  if (item.wiki && !formWords(item.name, item.wiki)) keys.push(`wiki:${item.wiki.toLowerCase()}`)
  // A bare name only means the same thing on the same topic's wiki: "Boo" in Mario isn't "Boo" in Pixar.
  const hosts = [list.plan?.fan_wiki, ...(list.plan?.groups.flatMap((g) => g.sources) ?? [])]
    .flatMap((u) => { try { return u ? [new URL(u).hostname] : [] } catch { return [] } })
    .filter((h) => !h.endsWith('wikipedia.org'))
  for (const host of new Set(hosts)) keys.push(`name:${normalize(item.name)}@${host}`)
  return keys
}

/** Reuses pictures this phone already has from other lists, before searching the web. Returns how many. */
export async function reusePictures(list: LiteList, items: LiteItem[]) {
  const known = new Map<string, Pick<LiteItem, 'src' | 'pic'>>()
  for (const other of await getLists()) {
    if (other.id === list.id) continue
    for (const item of other.items) {
      if (!item.src && !item.pic) continue
      for (const key of identities(item, other)) if (!known.has(key)) known.set(key, { src: item.src, pic: item.pic })
    }
  }
  let reused = 0
  for (const item of items) {
    if (item.src || item.pic) continue
    const hit = identities(item, list).map((k) => known.get(k)).find(Boolean)
    if (!hit || (hit.src && item.rejected.includes(hit.src)) || (hit.pic && !(await getPic(hit.pic)))) continue
    item.src = hit.src
    item.pic = hit.pic
    item.checked = true
    if (hit.src && !item.alts.includes(hit.src)) item.alts.unshift(hit.src)
    reused++
  }
  return reused
}

/** Gives each item without a picture the first candidate that works, saved on the phone when the site allows it. */
export async function fetchPictures(items: LiteItem[], signal: AbortSignal, progress: Progress, onPicture?: () => void) {
  const todo = items.filter((i) => !i.src && !i.pic && i.alts.length)
  let done = 0
  await pool(todo, 4, async (item) => {
    if (await choose(item, signal)) onPicture?.()
    if (++done % 10 === 0) progress(`Saving pictures (${done}/${todo.length})`)
  })
  // A second, slower pass for the ones that failed, in case a site was briefly refusing.
  const failed = todo.filter((i) => !i.src)
  if (!failed.length) return
  await new Promise((r) => setTimeout(r, 3000))
  await pool(failed, 2, async (item) => {
    if (await choose(item, signal)) onPicture?.()
  })
}

/** Picks the next picture that works, skipping rejected ones. */
export async function choose(item: LiteItem, signal?: AbortSignal) {
  for (const src of item.alts) {
    if (item.rejected.includes(src)) continue
    const result = await save(src, signal)
    if (result === 'failed') continue
    item.src = src
    item.pic = result === 'remote' ? undefined : result
    item.checked = false
    return true
  }
  item.src = undefined
  item.pic = undefined
  return false
}

const keyFor = (src: string) => {
  let hash = 2166136261
  for (let i = 0; i < src.length; i++) hash = Math.imul(hash ^ src.charCodeAt(i), 16777619)
  return `p:${(hash >>> 0).toString(36)}:${src.length.toString(36)}`
}

/**
 * Saves a small copy on the phone and returns its key. Sites that don't allow that still show the
 * picture from their own address ('remote'). 'failed' means it doesn't load at all.
 */
export async function save(src: string, signal?: AbortSignal): Promise<string | 'remote' | 'failed'> {
  const key = keyFor(src)
  if (await getPic(key)) return key
  let response: Response
  try {
    response = await fetch(src, { mode: 'cors', referrerPolicy: 'no-referrer', signal: timeout(signal) })
    // Image servers sometimes say "too many requests" during a burst; wait a little longer each time.
    for (const wait of [2000, 5000, 10000]) {
      if (response.status !== 429 && response.status < 500) break
      await new Promise((r) => setTimeout(r, wait))
      response = await fetch(src, { mode: 'cors', referrerPolicy: 'no-referrer', signal: timeout(signal) })
    }
  } catch {
    if (signal?.aborted) throw signal.reason
    return (await loads(src)) ? 'remote' : 'failed'
  }
  if (!response.ok) return 'failed'
  try {
    const small = await shrink(await response.blob())
    await putPic(key, small)
    return key
  } catch {
    return 'failed'
  }
}

/** Saves a picture the person chose from their phone. */
export async function saveUpload(file: Blob) {
  const small = await shrink(file)
  const key = `u:${crypto.randomUUID()}`
  await putPic(key, small)
  return key
}

const timeout = (signal?: AbortSignal) => within(20_000, signal)

function loads(src: string) {
  return new Promise<boolean>((resolve) => {
    const image = new Image()
    image.referrerPolicy = 'no-referrer'
    const timer = setTimeout(() => resolve(false), 15_000)
    image.onload = () => {
      clearTimeout(timer)
      resolve(image.naturalWidth >= 16 && image.naturalHeight >= 16)
    }
    image.onerror = () => {
      clearTimeout(timer)
      resolve(false)
    }
    image.src = src
  })
}

async function decode(blob: Blob) {
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Shrinks to at most 256px and trims transparent edges, so sprites fill their tile. */
async function shrink(blob: Blob): Promise<Blob> {
  const image = await decode(blob)
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('Not a picture')
  const scale = Math.min(1, SIZE / Math.max(image.naturalWidth, image.naturalHeight))
  const width = Math.max(1, Math.round(image.naturalWidth * scale))
  const height = Math.max(1, Math.round(image.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(image, 0, 0, width, height)

  const { data } = ctx.getImageData(0, 0, width, height)
  let top = height, left = width, right = -1, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! > 8) {
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
      }
    }
  }
  let out = canvas
  if (right >= 0 && (right - left + 1 < width || bottom - top + 1 < height)) {
    out = document.createElement('canvas')
    out.width = right - left + 1
    out.height = bottom - top + 1
    out.getContext('2d')!.drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height)
  }
  const result = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/webp', 0.85))
  if (!result) throw new Error('Could not save the picture')
  return result
}

/** Numbered sheets of 30 pictures for the AI to check in one request. */
export async function contactSheets(items: LiteItem[]) {
  const usable: { item: LiteItem; image: HTMLImageElement }[] = []
  for (const item of items) {
    if (!item.pic) continue
    const blob = await getPic(item.pic)
    if (!blob) continue
    try {
      usable.push({ item, image: await decode(blob) })
    } catch {
      // skipped
    }
  }
  const sheets: { data: string; numbers: Map<number, LiteItem> }[] = []
  const COLS = 6, ROWS = 5, CELL = 170, LABEL = 26
  for (let start = 0; start < usable.length; start += COLS * ROWS) {
    const part = usable.slice(start, start + COLS * ROWS)
    const canvas = document.createElement('canvas')
    canvas.width = COLS * CELL
    canvas.height = Math.ceil(part.length / COLS) * CELL
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const numbers = new Map<number, LiteItem>()
    part.forEach(({ item, image }, i) => {
      const number = start + i + 1
      numbers.set(number, item)
      const x = (i % COLS) * CELL
      const y = Math.floor(i / COLS) * CELL
      const room = CELL - LABEL - 8
      const scale = Math.min(room / image.naturalWidth, room / image.naturalHeight)
      const w = image.naturalWidth * scale
      const h = image.naturalHeight * scale
      ctx.drawImage(image, x + (CELL - w) / 2, y + LABEL + (room - h) / 2, w, h)
      ctx.strokeStyle = '#cccccc'
      ctx.strokeRect(x + 0.5, y + 0.5, CELL - 1, CELL - 1)
      ctx.fillStyle = '#c00000'
      ctx.font = 'bold 22px sans-serif'
      ctx.fillText(String(number), x + 6, y + 22)
    })
    const url = canvas.toDataURL('image/jpeg', 0.75)
    sheets.push({ data: url.slice(url.indexOf(',') + 1), numbers })
  }
  return sheets
}
