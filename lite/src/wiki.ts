import { within } from './signals.ts'

// Reading wikis straight from the phone. Only sites that allow it (CORS) can be read; the rest are skipped.

/** Wikis whose robots.txt asks automated clients not to use the API. Their public articles are read instead. */
const NO_API = new Set(['www.mariowiki.com', 'mariowiki.com'])

const TIMEOUT = 20_000

/** Wikimedia sites share one limit for browsers: 200 API requests a minute, at most 3 at a time. */
const WIKIMEDIA = /(^|\.)(wikipedia|wikimedia|wikidata)\.org$/
const SPACING = 400
let nextSlot = 0

/** Waits for the next free slot, so Wikimedia requests start at most about 150 a minute. */
async function paced(url: string, signal?: AbortSignal) {
  if (!WIKIMEDIA.test(new URL(url).hostname)) return
  const now = Date.now()
  const at = Math.max(now, nextSlot)
  nextSlot = at + SPACING
  if (at > now) await sleep(at - now, signal)
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })

/**
 * Reads a wiki API. "Too many requests" and "overloaded" answers are waited out as the site asks (Retry-After),
 * or 5, 10 and 20 seconds, instead of being taken as "nothing here".
 */
async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    await paced(url, signal)
    const response = await fetch(url, { signal: anySignal(signal), referrerPolicy: 'no-referrer' })
    if ((response.status === 429 || response.status === 503) && attempt < 3) {
      const after = Number(response.headers.get('retry-after'))
      await sleep((after > 0 && after <= 60 ? after : 5 * 2 ** attempt) * 1000, signal)
      continue
    }
    if (!response.ok) throw new Error(`${response.status}`)
    return response.json()
  }
}

async function getText(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal: anySignal(signal), referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error(`${response.status}`)
  return response.text()
}

/** Reads a page only up to the end of its head, which saves a lot of data on big wiki pages. */
async function getHead(url: string, signal?: AbortSignal) {
  const controller = new AbortController()
  const response = await fetch(url, { signal: within(TIMEOUT, signal, controller.signal), referrerPolicy: 'no-referrer' })
  if (!response.ok || !response.body) throw new Error(`${response.status}`)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let html = ''
  while (html.length < 400_000) {
    const { value, done } = await reader.read()
    if (done) break
    html += value
    if (/<\/head>|<body/i.test(html)) break
  }
  controller.abort()
  return html
}

/** Wiki thumbnails can be asked for at any width. Big ones waste data, since tiles are small. */
export function smaller(src?: string) {
  if (!src) return src
  const thumb = src.match(/^(.*\/thumb\/.*\/)(\d+)px-([^/]+)$/)
  if (thumb && Number(thumb[2]) > 320) return `${thumb[1]}320px-${thumb[3]}`
  const fandom = src.match(/^(.*\/scale-to-width-down\/)(\d+)(.*)$/)
  if (fandom && Number(fandom[2]) > 320) return `${fandom[1]}320${fandom[3]}`
  return src
}

const anySignal = (signal?: AbortSignal) => within(TIMEOUT, signal)

const query = (params: Record<string, string>) =>
  new URLSearchParams({ format: 'json', formatversion: '2', origin: '*', ...params }).toString()

export type Target = { api: string; title: string } | { html: string }

/** Where to ask about a page: a MediaWiki API if the site has one we may use, else the page itself. */
export function target(url: string): Target | undefined {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:') return undefined
  const wikiPath = u.pathname.match(/^\/wiki\/(.+)$/)
  const title = wikiPath ? decodeURIComponent(wikiPath[1]!).replace(/_/g, ' ') : ''
  if (NO_API.has(u.hostname) || !title) return { html: u.href }
  if (u.hostname.endsWith('.fandom.com')) return { api: `${u.origin}/api.php`, title }
  return { api: `${u.origin}/w/api.php`, title }
}

export const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php'

const apis = new Map<string, Promise<string | undefined>>()

/** The MediaWiki API of a site, from any of its URLs, if it has one we may use. */
export function apiFor(url: string, signal?: AbortSignal): Promise<string | undefined> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return Promise.resolve(undefined)
  }
  if (u.protocol !== 'https:' || NO_API.has(u.hostname)) return Promise.resolve(undefined)
  if (!apis.has(u.origin)) {
    apis.set(u.origin, (async () => {
      const candidates = u.hostname.endsWith('.fandom.com') ? ['/api.php'] : ['/w/api.php', '/api.php']
      for (const path of candidates) {
        try {
          const data = await getJson(`${u.origin}${path}?${query({ action: 'query', meta: 'siteinfo' })}`, signal)
          if (data.query?.general) return `${u.origin}${path}`
        } catch {
          // try the next one
        }
      }
      return undefined
    })())
  }
  return apis.get(u.origin)!
}

/** The address of a wiki article, from the wiki's address and the article's title. */
export function articleUrl(wiki: string, title: string) {
  const u = new URL(wiki)
  const path = encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':').replace(/%2C/g, ',')
  return NO_API.has(u.hostname) ? `${u.origin}/${path}` : `${u.origin}/wiki/${path}`
}

/** Two names for the same thing: equal, or one inside the other and nearly as long. */
export function sameName(a: string, b: string) {
  const x = normalize(a)
  const y = normalize(b)
  if (!x || !y) return false
  if (x === y) return true
  const [short, long] = x.length < y.length ? [x, y] : [y, x]
  return short.length >= 5 && long.includes(short) && short.length / long.length >= 0.6
}

/**
 * Pictures for items by name on a wiki: first as exact article titles in batches, then one search each
 * for the rest. A search result only counts if its title is the item's name.
 */
export async function searchPictures(api: string, names: string[], signal?: AbortSignal, limit = 200) {
  const found = new Map<string, PageImage>()
  const titles = names.map((n) => n.replace(/\s*\(.*?\)\s*/g, ' ').trim())
  const exact = await pageImages(api, titles, signal)
  names.forEach((name, i) => {
    const hit = exact.get(titles[i]!)
    if (hit) found.set(name, hit)
  })
  const rest = names.filter((n) => !found.has(n)).slice(0, limit)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, rest.length) }, async () => {
    while (next < rest.length) {
      const name = rest[next++]!
      try {
        const data = await getJson(`${api}?${query({
          action: 'query', generator: 'search', gsrsearch: name.replace(/\s*\(.*?\)\s*/g, ' ').trim(), gsrlimit: '5',
          prop: 'pageimages', piprop: 'thumbnail|name', pithumbsize: '320', pilicense: 'any',
        })}`, signal)
        const pages = (data.query?.pages ?? []).sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
        const usable = pages.filter((p: any) => p.thumbnail?.source && !/^List of/i.test(p.title))
        const page = usable.find((p: any) => sameName(p.title, name))
        // "Gigantamax Charizard" finds "Charizard": the right page to look for the form's file on, though its main picture is wrong.
        const subject = page ? undefined : usable.find((p: any) => formWords(name, p.title))
        const hit = page ?? subject
        const src = hit && absolute(hit.thumbnail.source, api)
        if (src) found.set(name, { src, page: hit.title, file: hit.pageimage, loose: !page })
      } catch {
        if (signal?.aborted) throw signal.reason
      }
    }
  }))
  return found
}

/** Pages on English Wikipedia that match a search, to point the AI at real list pages. */
export async function searchWikipedia(text: string, signal?: AbortSignal): Promise<{ title: string; url: string }[]> {
  try {
    const data = await getJson(`${WIKIPEDIA}?${query({ action: 'query', list: 'search', srsearch: text, srlimit: '8', srprop: '' })}`, signal)
    return (data.query?.search ?? []).map((r: any) => ({
      title: String(r.title),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, '_'))}`,
    }))
  } catch {
    return []
  }
}

/** Files at the top of articles that are page furniture, not a picture of the subject. */
const FURNITURE = /protection|shackle|symbol|cscr|featured|good.?article|ambox|question.?book|wiki.?letter|commons-logo|wikidata|edit-clear|padlock|sound-icon|speaker|loudspeaker|flag.of|increase|decrease|steady|star.?full|star.?empty|portal|nuvola|crystal.?clear|disambig|pog\.svg|folder|text-x|ooui|wiktionary|wikiquote|wikisource|wikibooks|blank/i

/**
 * The first picture at the top of each article, for articles Wikipedia gives no main picture: usually because it's
 * a wide logo, as on many video game articles. One request per article.
 */
export async function leadImages(api: string, pages: string[], signal?: AbortSignal) {
  const files = new Map<string, string>()
  const todo = [...new Set(pages)].slice(0, 100)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
    while (next < todo.length) {
      const page = todo[next++]!
      try {
        const data = await getJson(`${api}?${query({ action: 'parse', page, prop: 'images', section: '0', redirects: '1' })}`, signal)
        const file = (data.parse?.images ?? []).map(String).find((f: string) => !FURNITURE.test(f) && /\.(png|jpe?g|svg|webp|gif)$/i.test(f))
        if (file) files.set(page, `File:${file.replace(/_/g, ' ')}`)
      } catch {
        if (signal?.aborted) throw signal.reason
      }
    }
  }))
  const urls = await fileUrls(api, [...new Set(files.values())], signal)
  const found = new Map<string, string>()
  for (const [page, file] of files) {
    const src = urls.get(file)
    if (src) found.set(page, src)
  }
  return found
}

/**
 * Wikipedia articles by item name, searched with what kind of thing the items are ("Celeste video game"
 * finds "Celeste (video game)"). An article only counts if its title is the item's name, apart from brackets.
 * Returns the article and its main picture, if it has one.
 */
export async function searchArticles(api: string, names: string[], kind = '', signal?: AbortSignal) {
  const found = new Map<string, { page: string; src?: string; file?: string }>()
  const todo = names.slice(0, 150)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
    while (next < todo.length) {
      const name = todo[next++]!
      try {
        const data = await getJson(`${api}?${query({
          action: 'query', generator: 'search', gsrsearch: `${withoutBrackets(name).trim()} ${kind}`.trim(), gsrlimit: '8',
          prop: 'pageimages|pageprops', ppprop: 'disambiguation', piprop: 'thumbnail|name', pithumbsize: '320', pilicense: 'any',
        })}`, signal)
        const pages = (data.query?.pages ?? []).sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
        // Wikipedia tells same-named articles apart in brackets, so the rest of the title must be the name exactly:
        // "Celeste (video game)" is Celeste, but "Guan Chenchen" isn't Chenchén.
        const page = pages.find((p: any) => p.pageprops?.disambiguation === undefined && !/^List of/i.test(p.title) && normalize(p.title) === normalize(name))
        if (page) found.set(name, { page: page.title, src: page.thumbnail?.source && absolute(page.thumbnail.source, api), file: page.pageimage })
      } catch {
        if (signal?.aborted) throw signal.reason
      }
    }
  }))
  return found
}

/** The API of a language edition of Wikipedia ("es" → Spanish). */
export const wikipediaIn = (lang: string) => `https://${lang}.wikipedia.org/w/api.php`
export const COMMONS = 'https://commons.wikimedia.org/w/api.php'

/** Words that say nothing about a list's topic. */
const GENERIC = new Set(['the', 'of', 'and', 'in', 'from', 'with', 'for', 'a', 'an', 'all', 'every', 'best', 'top', 'greatest', 'most', 'my',
  'favorite', 'favourite', 'popular', 'classic', 'time', 'times', 'ever', 'list', 'tier', 'ranking', 'ranked', 'their', 'and', 'or', 'de', 'la', 'el', 'los', 'las'])

/** The words that say what a list is about, from its title, groups and kind of item. */
export const topicWords = (...texts: (string | undefined)[]) =>
  [...new Set(texts.flatMap((t) => words(t ?? '')).filter((w) => w.length > 2 && !GENERIC.has(w) && !/^\d+$/.test(w)))]

/**
 * Photos on Wikimedia Commons, the free library behind Wikipedia, by item name. A file only counts if its name has
 * every word of the item's name and, when the topic is known, one of its categories shares a word with the topic
 * ("Cuisine of the Dominican Republic" for Dominican food). That keeps out a namesake: an athlete called Chenchén.
 * One request per item.
 */
export async function commonsPictures(names: string[], topic: string[], signal?: AbortSignal) {
  const found = new Map<string, string>()
  const todo = names.slice(0, 80)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
    while (next < todo.length) {
      const name = todo[next++]!
      const own = words(withoutBrackets(name))
      if (!own.length) continue
      try {
        const data = await getJson(`${COMMONS}?${query({
          action: 'query', generator: 'search', gsrnamespace: '6', gsrsearch: withoutBrackets(name).trim(), gsrlimit: '10',
          prop: 'imageinfo|categories', iiprop: 'url', iiurlwidth: '320', clshow: '!hidden', cllimit: 'max',
        })}`, signal)
        const pages = (data.query?.pages ?? []).sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
        const page = pages.find((p: any) => {
          const title = String(p.title).replace(/^File:/, '')
          if (!/\.(jpe?g|png|webp)$/i.test(title) || FURNITURE.test(title)) return false
          const tokens = words(title.replace(/\.[a-z]+$/i, ''))
          if (!own.every((w) => tokens.some((t) => like(t, w)))) return false
          if (!topic.length) return true
          const filed = (p.categories ?? []).flatMap((c: any) => words(String(c.title).replace(/^Category:/, '')))
          return topic.some((w) => filed.some((t: string) => like(t, w)))
        })
        const info = page?.imageinfo?.[0]
        const src = info && absolute(info.thumburl ?? info.url, COMMONS)
        if (src) found.set(name, src)
      } catch {
        if (signal?.aborted) throw signal.reason
      }
    }
  }))
  return found
}

/** A page's main picture, with the page it's on (after redirects) and its file name. */
export type PageImage = {
  src: string
  page: string
  file?: string
  /** Found by searching for a form of the page's subject: only the form's own file will do, not the main picture. */
  loose?: boolean
}

/**
 * The main picture of each page, by the title asked for. Redirects to a section, lists and
 * disambiguation pages don't count, since their picture isn't of the thing itself.
 */
export async function pageImages(api: string, titles: string[], signal?: AbortSignal, withoutPicture?: Map<string, string>) {
  const found = new Map<string, PageImage>()
  const unique = [...new Set(titles.filter(Boolean))]
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50)
    let data: any
    try {
      data = await getJson(`${api}?${query({
        action: 'query', prop: 'pageimages|pageprops', ppprop: 'disambiguation', piprop: 'thumbnail|name',
        pithumbsize: '320', pilicense: 'any', redirects: '1', titles: batch.join('|'),
      })}`, signal)
    } catch {
      if (signal?.aborted) throw signal.reason
      continue
    }
    const q = data.query ?? {}
    const normalized = new Map<string, string>((q.normalized ?? []).map((n: any) => [n.from, n.to]))
    const redirects = new Map<string, any>((q.redirects ?? []).map((r: any) => [r.from, r]))
    const pages = new Map<string, any>((q.pages ?? []).map((p: any) => [p.title, p]))
    for (const title of batch) {
      const name = normalized.get(title) ?? title
      const redirect = redirects.get(name)
      if (redirect?.tofragment) continue
      const page = pages.get(redirect?.to ?? name)
      if (!page || page.missing || page.pageprops?.disambiguation !== undefined || /^List of/i.test(page.title)) continue
      const src = page.thumbnail?.source && absolute(page.thumbnail.source, api)
      if (src) found.set(title, { src, page: page.title, file: page.pageimage })
      else withoutPicture?.set(title, page.title)
    }
  }
  return found
}

/** Words of a name, split at spaces, punctuation and where letters meet digits ("0006Charizard"). */
export function words(text: string) {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/(\d)(\p{L})/gu, '$1 $2')
    .replace(/(\p{L})(\d)/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/** The same word, allowing for endings: "Alolan" is "Alola", "Galarian" is "Galar". */
const like = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))

export const withoutBrackets = (text: string) => text.replace(/\s*\(.*?\)\s*/g, ' ')

/**
 * When an item's name is a page's subject plus more words ("Mega Charizard X" on the page "Charizard"),
 * the item is a form of that subject and the page's main picture shows the wrong one. Returns the extra words.
 */
export function formWords(name: string, pageTitle: string) {
  const subject = words(withoutBrackets(pageTitle))
  const own = words(withoutBrackets(name))
  if (!subject.length || !subject.every((w) => own.some((t) => like(t, w)))) return undefined
  const all = words(pageTitle)
  const extra = own.filter((t) => !all.some((w) => like(t, w)))
  return extra.length ? extra : undefined
}

/** The file on a page that best shows a form: it has the form's words, and ideally is named like the main picture. */
export function formFile(name: string, pageTitle: string, files: string[], main?: string) {
  const extra = formWords(name, pageTitle)
  if (!extra) return undefined
  const subject = words(withoutBrackets(pageTitle))
  // Words in brackets ("Tauros (Combat Breed)") help choose but aren't required.
  const bracketed = words(name.match(/\((.*?)\)/)?.[1] ?? '')
  const mainStem = main?.replace(/\.[a-z0-9]+$/i, '').toLowerCase()
  let best: string | undefined
  let bestScore = -Infinity
  for (const file of files) {
    const bare = file.replace(/^[^:]+:/, '')
    if (!/\.(png|jpe?g|webp|gif)$/i.test(bare)) continue
    const stem = bare.replace(/\.[a-z0-9]+$/i, '')
    const tokens = words(stem)
    if (!extra.every((w) => tokens.some((t) => like(t, w))) || !subject.every((w) => tokens.some((t) => like(t, w)))) continue
    const known = [...extra, ...subject, ...bracketed]
    const others = tokens.filter((t) => !/^\d+$/.test(t) && !known.some((w) => like(t, w))).length
    let score = bracketed.filter((w) => tokens.some((t) => like(t, w))).length * 3 - others * 2
    // "0006Charizard-Mega X.png" next to the main "0006Charizard.png": the same series of artwork.
    if (mainStem && stem.toLowerCase().startsWith(mainStem)) score += 10
    if (score > bestScore) {
      best = file
      bestScore = score
    }
  }
  return best
}

/**
 * Pictures of forms, from the files on the subject's page. Asked once per page; returns
 * a picture address by item name, for the forms that have their own file.
 */
export async function formPictures(api: string, forms: { name: string; page: string; main?: string }[], signal?: AbortSignal) {
  const byPage = new Map<string, typeof forms>()
  for (const f of forms) byPage.set(f.page, [...(byPage.get(f.page) ?? []), f])
  const chosen = new Map<string, string>()
  const pages = [...byPage.keys()].slice(0, 100)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, pages.length) }, async () => {
    while (next < pages.length) {
      const page = pages[next++]!
      const files = await pageFiles(api, page, signal)
      for (const f of byPage.get(page)!) {
        const file = formFile(f.name, page, files, f.main)
        if (file) chosen.set(f.name, file)
      }
    }
  }))
  const urls = await fileUrls(api, [...new Set(chosen.values())], signal)
  const found = new Map<string, string>()
  for (const [name, file] of chosen) {
    const src = urls.get(file)
    if (src) found.set(name, src)
  }
  return found
}

/** The names of the files a page shows, up to 2000. */
async function pageFiles(api: string, page: string, signal?: AbortSignal) {
  const files: string[] = []
  let more: Record<string, string> = {}
  for (let i = 0; i < 4; i++) {
    let data: any
    try {
      data = await getJson(`${api}?${query({ action: 'query', prop: 'images', imlimit: 'max', titles: page, ...more })}`, signal)
    } catch {
      if (signal?.aborted) throw signal.reason
      break
    }
    for (const p of data.query?.pages ?? []) files.push(...(p.images ?? []).map((im: any) => String(im.title)))
    if (!data.continue) break
    more = data.continue
  }
  return files
}

/** Small thumbnails of files, by file name. */
async function fileUrls(api: string, files: string[], signal?: AbortSignal) {
  const urls = new Map<string, string>()
  for (let i = 0; i < files.length; i += 50) {
    const batch = files.slice(i, i + 50)
    let data: any
    try {
      data = await getJson(`${api}?${query({ action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '320', titles: batch.join('|') })}`, signal)
    } catch {
      if (signal?.aborted) throw signal.reason
      continue
    }
    const normalized = new Map<string, string>((data.query?.normalized ?? []).map((n: any) => [n.to, n.from]))
    for (const p of data.query?.pages ?? []) {
      const info = p.imageinfo?.[0]
      const src = info && absolute(info.thumburl ?? info.url, api)
      if (src) urls.set(normalized.get(p.title) ?? p.title, src)
    }
  }
  return urls
}

/** The title of a wiki article from its address. */
export function titleOf(url: string) {
  try {
    const u = new URL(url)
    const path = u.pathname.match(/^\/wiki\/(.+)$/)?.[1] ?? u.pathname.slice(1)
    return decodeURIComponent(path).replace(/_/g, ' ')
  } catch {
    return ''
  }
}

/** A picture's file name, from its address, for showing the AI which picture an item has. */
export function fileName(src: string) {
  try {
    const parts = new URL(src).pathname.split('/').map(decodeURIComponent)
    const at = parts.indexOf('revision')
    const name = at > 0 ? parts[at - 1]! : parts.at(-1)!
    return name.replace(/^\d+px-/, '')
  } catch {
    return ''
  }
}

/** The picture a page shows in link previews. Only the page's head is downloaded, since that's where it is. */
export async function previewImage(url: string, signal?: AbortSignal) {
  try {
    const html = await getHead(url, signal)
    const tag = html.match(/<meta[^>]+property=["']og:image["'][^>]*>/i)?.[0]
    const content = tag?.match(/content=["']([^"']+)["']/i)?.[1]
    return content ? smaller(absolute(decodeEntities(content), url)) : undefined
  } catch {
    if (signal?.aborted) throw signal.reason
    return undefined
  }
}

export type Entry = { src: string; names: string[]; hrefs: string[] }

/** Pages read recently, since a list's source pages are read for its names and again for its pictures. */
const pages = new Map<string, Promise<string>>()

/** A page's content as HTML, from the wiki's API when we may use it, else the page itself. "" if it can't be read. */
async function pageHtml(url: string, signal?: AbortSignal): Promise<string> {
  const where = target(url)
  if (!where) return ''
  if (!pages.has(url)) {
    if (pages.size > 12) pages.delete(pages.keys().next().value!)
    pages.set(url, (async () => {
      if (!('api' in where)) return getText(where.html, signal)
      const data = await getJson(`${where.api}?${query({ action: 'parse', page: where.title, prop: 'text', redirects: '1' })}`, signal)
      return String(data.parse?.text ?? '')
    })())
  }
  try {
    return await pages.get(url)!
  } catch {
    pages.delete(url)
    if (signal?.aborted) throw signal.reason
    return ''
  }
}

/** Every picture on a list page, with the names and links next to it, to match items against. */
export async function pageEntries(url: string, signal?: AbortSignal): Promise<Entry[]> {
  const html = await pageHtml(url, signal)
  return html ? entriesFrom(html, url) : []
}

/** A thing a catalog page lists: its name, its own page and the picture beside it, when there are. */
export type Candidate = { name: string; href?: string; src?: string }

/**
 * What a catalog page lists: the first link of each table row, category entries, gallery captions and the first
 * link of each item of the page's own lists, each with the picture next to it. Places, items and other links come
 * along too; the AI sorts them out. Category pages on wikis with an API are read whole, past the 200 a page shows.
 */
export async function catalog(url: string, signal?: AbortSignal): Promise<Candidate[]> {
  const where = target(url)
  if (!where) return []
  if ('api' in where && /^category:/i.test(where.title)) {
    const found: Candidate[] = []
    let next: string | undefined
    try {
      do {
        const params: Record<string, string> = { action: 'query', list: 'categorymembers', cmtitle: where.title, cmlimit: '500', cmtype: 'page' }
        if (next) params.cmcontinue = next
        const data = await getJson(`${where.api}?${query(params)}`, signal)
        for (const m of data.query?.categorymembers ?? []) found.push({ name: String(m.title), href: articleUrl(new URL(url).origin, String(m.title)) })
        next = data.continue?.cmcontinue
      } while (next && found.length < 3000)
    } catch {
      if (signal?.aborted) throw signal.reason
    }
    return cleanCandidates(found)
  }
  const html = await pageHtml(url, signal)
  return html ? catalogFrom(html, url) : []
}

export function catalogFrom(html: string, pageUrl: string): Candidate[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const root = doc.querySelector('.mw-parser-output') ?? doc.body
  root.querySelectorAll('.navbox, .toc, .reflist, .references, .mw-references-wrap, .mw-editsection, .noprint, style, script, sup')
    .forEach((e) => e.remove())
  const found: Candidate[] = []
  const from = (box: Element) => {
    const link = [...box.querySelectorAll('a[href]')].find((a) => a.textContent?.trim() && !a.querySelector('img'))
    if (!link) return
    const raw = link.getAttribute('href')!
    const href = /redlink=1|action=edit/.test(raw) ? undefined : absolute(raw, pageUrl)
    found.push({ name: link.textContent!.trim(), href, src: pictureIn(box, pageUrl) ?? cardPicture(box, pageUrl) })
  }
  for (const row of root.querySelectorAll('table tr')) if (row.querySelector('td, th')) from(row)
  for (const box of root.querySelectorAll('.mw-category li, .gallerybox, .wikia-gallery-item')) from(box)
  for (const item of root.querySelectorAll(':scope > ul > li, :scope > ol > li, :scope > div > ul > li')) {
    if ((item.textContent?.length ?? 0) < 300) from(item)
  }
  return cleanCandidates(found)
}

/**
 * A row that is the name heading of a small table about one thing (a bestiary card, an infobox) shares that
 * table's picture.
 */
function cardPicture(row: Element, pageUrl: string) {
  const table = row.closest('table')
  if (!table || table.querySelector('tr') !== row || table.querySelectorAll('tr').length > 12) return undefined
  return pictureIn(table, pageUrl)
}

/** The first real picture in a row or box: not an icon, a flag or a logo. */
function pictureIn(box: Element, pageUrl: string) {
  for (const img of box.querySelectorAll('img')) {
    const width = Number(img.getAttribute('width'))
    const height = Number(img.getAttribute('height'))
    if (width && height && (width < 28 || height < 28)) continue
    const raw = img.getAttribute('data-src') ?? biggest(img.getAttribute('srcset')) ?? img.getAttribute('src')
    const src = raw && !raw.startsWith('data:') ? absolute(raw, pageUrl) : undefined
    if (!src || /\.svg(\/|$|\?)/i.test(src) && /icon|logo|flag/i.test(src)) continue
    return smaller(src)
  }
  return undefined
}

/** One candidate per name, keeping the first link and picture seen for it. */
export function cleanCandidates(found: Candidate[]) {
  const byName = new Map<string, Candidate>()
  for (const c of found) {
    const [name] = cleanNames([c.name])
    if (!name) continue
    const key = normalize(name)
    const known = byName.get(key)
    if (known) {
      known.href ??= c.href
      known.src ??= c.src
    } else byName.set(key, { ...c, name })
  }
  return [...byName.values()]
}

/** Without numbered repeats ("Bowser (2)"), internal code names and long link texts. */
export function cleanNames(names: string[]) {
  const seen = new Set<string>()
  const clean: string[] = []
  for (const raw of names) {
    const name = raw.replace(/\s+/g, ' ').replace(/\s*\(\d+\)$/, '').replace(/^Category:/, '').trim()
    if (!name || name.length > 60 || /^[A-Z0-9]+_[A-Z0-9_]+$/.test(name) || /^\[?edit\]?$/i.test(name)) continue
    const key = normalize(name)
    if (!key || seen.has(key)) continue
    seen.add(key)
    clean.push(name)
  }
  return clean
}

export function entriesFrom(html: string, pageUrl: string): Entry[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const entries: Entry[] = []
  for (const img of doc.querySelectorAll('img')) {
    const width = Number(img.getAttribute('width'))
    const height = Number(img.getAttribute('height'))
    // Icons and flags, judged only when the page says how big they are.
    if (width && height && (width < 28 || height < 28)) continue
    const raw = img.getAttribute('data-src') ?? biggest(img.getAttribute('srcset')) ?? img.getAttribute('src')
    const src = raw && !raw.startsWith('data:') ? absolute(raw, pageUrl) : undefined
    if (!src || /\.svg(\/|$|\?)/i.test(src) && /icon|logo|flag/i.test(src)) continue

    const names = new Set<string>()
    const hrefs = new Set<string>()
    const link = img.closest('a')
    if (link?.getAttribute('title')) names.add(link.getAttribute('title')!)
    if (img.alt) names.add(img.alt)
    const box = img.closest('tr, .gallerybox, figure, li, .wikia-gallery-item')
    if (box) {
      const links = [...box.querySelectorAll('a[href]')].filter((a) => a.textContent?.trim() && !a.querySelector('img'))
      for (const a of links.slice(0, 2)) {
        names.add(a.textContent!.trim())
        if (a.getAttribute('title')) names.add(a.getAttribute('title')!)
        hrefs.add(pathKey(a.getAttribute('href')!, pageUrl))
      }
      const caption = box.querySelector('.gallerytext, figcaption, th, td')?.textContent?.trim()
      if (caption && caption.length < 80) names.add(caption)
    }
    if (link?.getAttribute('href') && !link.classList.contains('image') && !link.classList.contains('mw-file-description')) {
      hrefs.add(pathKey(link.getAttribute('href')!, pageUrl))
    }
    entries.push({ src: smaller(src)!, names: [...names].map(normalize).filter(Boolean), hrefs: [...hrefs] })
  }
  return entries
}

function biggest(srcset: string | null) {
  if (!srcset) return undefined
  const options = srcset.split(',').map((s) => s.trim().split(/\s+/)).filter((s) => s[0])
  return options.sort((a, b) => parseFloat(b[1] ?? '1') - parseFloat(a[1] ?? '1'))[0]?.[0]
}

export function pathKey(href: string, base: string) {
  try {
    const u = new URL(href, base)
    return `${u.hostname}${decodeURIComponent(u.pathname).replace(/_/g, ' ')}`.toLowerCase()
  } catch {
    return ''
  }
}

export function normalize(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .replace(/^the/, '')
}

function absolute(src: string, base: string) {
  try {
    const url = new URL(src, base.startsWith('http') ? base : 'https://en.wikipedia.org/')
    return url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

function decodeEntities(text: string) {
  return text.replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"')
}
