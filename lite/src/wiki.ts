import { within } from './signals.ts'

// Reading wikis straight from the phone. Only sites that allow it (CORS) can be read; the rest are skipped.

/** Wikis whose robots.txt asks automated clients not to use the API. Their public articles are read instead. */
const NO_API = new Set(['www.mariowiki.com', 'mariowiki.com'])

const TIMEOUT = 20_000

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  const response = await fetch(url, { signal: anySignal(signal), referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error(`${response.status}`)
  return response.json()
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
function sameName(a: string, b: string) {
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
  const found = new Map<string, string>()
  const titles = names.map((n) => n.replace(/\s*\(.*?\)\s*/g, ' ').trim())
  const exact = await pageImages(api, titles, signal)
  names.forEach((name, i) => {
    const src = exact.get(titles[i]!)
    if (src) found.set(name, src)
  })
  const rest = names.filter((n) => !found.has(n)).slice(0, limit)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, rest.length) }, async () => {
    while (next < rest.length) {
      const name = rest[next++]!
      try {
        const data = await getJson(`${api}?${query({
          action: 'query', generator: 'search', gsrsearch: name.replace(/\s*\(.*?\)\s*/g, ' ').trim(), gsrlimit: '5',
          prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '320', pilicense: 'any',
        })}`, signal)
        const pages = (data.query?.pages ?? []).sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
        const page = pages.find((p: any) => p.thumbnail?.source && sameName(p.title, name) && !/^List of/i.test(p.title))
        if (page) found.set(name, absolute(page.thumbnail.source, api)!)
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

/**
 * The main picture of each page, by the title asked for. Redirects to a section, lists and
 * disambiguation pages don't count, since their picture isn't of the thing itself.
 */
export async function pageImages(api: string, titles: string[], signal?: AbortSignal) {
  const found = new Map<string, string>()
  const unique = [...new Set(titles.filter(Boolean))]
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50)
    let data: any
    try {
      data = await getJson(`${api}?${query({
        action: 'query', prop: 'pageimages|pageprops', ppprop: 'disambiguation', piprop: 'thumbnail',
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
      if (page.thumbnail?.source) found.set(title, absolute(page.thumbnail.source, api)!)
    }
  }
  return found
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

/** Every picture on a list page, with the names and links next to it, to match items against. */
export async function pageEntries(url: string, signal?: AbortSignal): Promise<Entry[]> {
  const where = target(url)
  if (!where) return []
  let html: string
  try {
    if ('api' in where) {
      const data = await getJson(`${where.api}?${query({ action: 'parse', page: where.title, prop: 'text', redirects: '1' })}`, signal)
      html = data.parse?.text ?? ''
    } else html = await getText(where.html, signal)
  } catch {
    if (signal?.aborted) throw signal.reason
    return []
  }
  return entriesFrom(html, url)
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
