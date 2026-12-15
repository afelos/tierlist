import { within } from './signals.ts'
import { getPic, putPic } from './store.ts'
import type { LiteItem } from './types.ts'
import { normalize, pageEntries, pageImages, pathKey, previewImage, target, WIKIPEDIA, type Entry } from './wiki.ts'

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

/**
 * Finds picture candidates for items, best first, from the sources the AI used:
 * the item's own wiki page, the list pages, its Wikipedia article, and finally what the AI saw.
 */
export async function findPictures(items: LiteItem[], sources: string[], signal: AbortSignal, progress: Progress) {
  if (!items.length) return
  const candidates = new Map<string, string[]>(items.map((i) => [i.id, []]))
  const add = (item: LiteItem, src?: string) => {
    if (src && !item.rejected.includes(src) && !candidates.get(item.id)!.includes(src)) candidates.get(item.id)!.push(src)
  }

  // 1. Each item's own page, asked in batches from wikis with an API.
  progress('Looking up pictures on the wikis')
  const byApi = new Map<string, LiteItem[]>()
  for (const item of items) {
    const where = item.page ? target(item.page) : undefined
    if (where && 'api' in where) byApi.set(where.api, [...(byApi.get(where.api) ?? []), item])
  }
  for (const [api, list] of byApi) {
    const titles = list.map((i) => (target(i.page!) as { title: string }).title)
    const found = await pageImages(api, titles, signal)
    list.forEach((item, n) => add(item, found.get(titles[n]!)))
  }

  // 2. The list pages the AI read: match their pictures by link, then by name.
  const pages = [...new Set(sources)].slice(0, 12)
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
    if (item.page) add(item, byHref.get(pathKey(item.page, item.page)))
    add(item, byName.get(normalize(item.name)))
  }

  // 3. The item's own Wikipedia article.
  const withWiki = items.filter((i) => i.wiki)
  if (withWiki.length) {
    const found = await pageImages(WIKIPEDIA, withWiki.map((i) => i.wiki!), signal)
    for (const item of withWiki) add(item, found.get(item.wiki!))
  }

  // 4. Pages without an API we may use: the picture they show in link previews. Only for items still without one.
  const rest = items.filter((i) => !candidates.get(i.id)!.length && i.page && 'html' in (target(i.page) ?? {}))
  if (rest.length) progress(`Reading ${rest.length} item pages`)
  await pool(rest.slice(0, 300), 4, async (item) => add(item, await previewImage(item.page!, signal)))

  // 5. A picture the AI saw on a page. It's checked when downloaded, since a made-up address won't load.
  for (const item of items) add(item, item.hint)

  for (const item of items) {
    const found = candidates.get(item.id)!
    item.alts = [...found, ...item.alts.filter((a) => !found.includes(a))].filter((a) => !item.rejected.includes(a))
  }
}

/** Gives each item without a picture the first candidate that works, saved on the phone when the site allows it. */
export async function fetchPictures(items: LiteItem[], signal: AbortSignal, progress: Progress) {
  const todo = items.filter((i) => !i.src && i.alts.length)
  let done = 0
  await pool(todo, 4, async (item) => {
    await choose(item, signal)
    if (++done % 10 === 0) progress(`Saving pictures (${done}/${todo.length})`)
  })
  // A second, slower pass for the ones that failed, in case a site was briefly refusing.
  const failed = todo.filter((i) => !i.src)
  if (!failed.length) return
  await new Promise((r) => setTimeout(r, 3000))
  await pool(failed, 2, async (item) => {
    await choose(item, signal)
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
