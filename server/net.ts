/**
 * Every request to a URL chosen by the AI or by a web page goes through here.
 * The server may run on a home machine, so it must never reach the private network,
 * and it honours each site's robots.txt and crawl delay.
 */
import dns from 'node:dns'
import { setTimeout as sleep } from 'node:timers/promises'
import ipaddr from 'ipaddr.js'
import robotsParser from 'robots-parser'
import { Agent, fetch } from 'undici'
import { config } from './config.ts'

export class FetchError extends Error {}

export function isPublicAddress(address: string) {
  try {
    const ip = ipaddr.process(address)
    if (ip.range() !== 'unicast') return false
    return ip.kind() === 'ipv4' || ip.match(ipaddr.parseCIDR('2000::/3') as any)
  } catch {
    return false
  }
}

export function checkUrl(raw: string) {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new FetchError('Not a valid URL')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new FetchError('Only plain public web addresses are allowed')
  }
  // An IP literal skips DNS, so the lookup hook below would never see it.
  if (ipaddr.isValid(host) && !isPublicAddress(host)) throw new FetchError('Private addresses are not allowed')
  url.hash = ''
  return url
}

// Validate at connect time, so a DNS answer cannot change between check and use.
const dispatcher = new Agent({
  connect: {
    lookup(host, options, callback: any) {
      dns.lookup(host, { ...options, all: true }, (error, found: any) => {
        if (error) return callback(error)
        const list: dns.LookupAddress[] = found
        if (!list.length || list.some((a) => !isPublicAddress(a.address))) {
          return callback(new FetchError('Private addresses are not allowed'))
        }
        if (options.all) callback(null, list)
        else callback(null, list[0]!.address, list[0]!.family)
      })
    },
  },
})

const nextSlot = new Map<string, number>()
// Grows when a site says we're going too fast.
const slowdown = new Map<string, number>([['https://upload.wikimedia.org', 500]])
async function pace(origin: string, crawlDelay: number, signal?: AbortSignal) {
  const delayMs = Math.max(crawlDelay, slowdown.get(origin) ?? 0)
  const at = Math.max(Date.now(), nextSlot.get(origin) ?? 0)
  nextSlot.set(origin, at + delayMs)
  if (at > Date.now()) await sleep(at - Date.now(), undefined, { signal })
}

async function request(url: URL, maxBytes: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(20_000)
  const response = await fetch(url, {
    dispatcher,
    redirect: 'manual',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'user-agent': config.userAgent },
  })
  const chunks: Buffer[] = []
  let size = 0
  if (response.body) {
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > maxBytes) throw new FetchError('That file is too large')
      chunks.push(Buffer.from(chunk))
    }
  }
  return { status: response.status, headers: response.headers, body: Buffer.concat(chunks) }
}

type Rules = { allows(url: URL): boolean; delayMs: number }
const robotsCache = new Map<string, { at: number; rules: Promise<Rules> }>()

async function loadRules(origin: string): Promise<Rules> {
  const deny = { allows: () => false, delayMs: 0 }
  let url = new URL('/robots.txt', origin)
  for (let hop = 0; hop < 4; hop++) {
    const { status, headers, body } = await request(url, 1_000_000)
    if (status >= 300 && status < 400 && headers.get('location')) {
      url = checkUrl(new URL(headers.get('location')!, url).href)
      continue
    }
    // A bot challenge is a "no". We don't try to get around it.
    if (status >= 500 || status === 429 || headers.get('cf-mitigated')) return deny
    if (status >= 400) return { allows: () => true, delayMs: 200 }
    const parsed = (robotsParser as any)(`${origin}/robots.txt`, body.toString('utf8'))
    const delay = Number(parsed.getCrawlDelay(config.userAgent) ?? 0) * 1000
    return {
      allows: (target) => parsed.isAllowed(target.href, config.userAgent) !== false,
      delayMs: Math.min(10_000, Math.max(200, delay)),
    }
  }
  return deny
}

function rulesFor(origin: string) {
  const cached = robotsCache.get(origin)
  if (cached && Date.now() - cached.at < 3_600_000) return cached.rules
  const rules = loadRules(origin)
  robotsCache.set(origin, { at: Date.now(), rules })
  rules.catch(() => robotsCache.delete(origin))
  return rules
}

export async function get(raw: string, options: { maxBytes?: number; signal?: AbortSignal } = {}) {
  let url = checkUrl(raw)
  let retries = 0
  for (let hop = 0; hop < 10; hop++) {
    const rules = await rulesFor(url.origin)
    if (!rules.allows(url)) throw new FetchError(`${url.host} does not allow automated access to this address`)
    await pace(url.origin, rules.delayMs, options.signal)
    const { status, headers, body } = await request(url, options.maxBytes ?? 8_000_000, options.signal)
    if (status >= 300 && status < 400 && headers.get('location')) {
      url = checkUrl(new URL(headers.get('location')!, url).href)
      continue
    }
    if (status === 429 && retries < 5) {
      // Hold back every request to this site, not just this one, or they all retry together and fail again.
      retries++
      const wait = Math.min(15, Number(headers.get('retry-after')) || 2 ** retries) * 1000
      nextSlot.set(url.origin, Math.max(nextSlot.get(url.origin) ?? 0, Date.now() + wait))
      slowdown.set(url.origin, Math.min(2000, Math.max(500, (slowdown.get(url.origin) ?? 0) * 1.25)))
      await sleep(wait, undefined, { signal: options.signal })
      continue
    }
    if (status !== 200) throw new FetchError(`${url.host} answered HTTP ${status}`)
    return { url: url.href, type: headers.get('content-type') ?? '', body }
  }
  throw new FetchError('Too many redirects')
}

/** Wikipedia and Commons publish this API for programs like ours, so it is called directly. */
export async function wikimediaApi(host: string, params: Record<string, string>, signal?: AbortSignal) {
  if (!/^([a-z-]+\.wikipedia|commons\.wikimedia)\.org$/.test(host)) throw new FetchError('Not a Wikimedia site')
  const url = new URL(`https://${host}/w/api.php`)
  url.search = new URLSearchParams({ ...params, format: 'json', formatversion: '2', maxlag: '5' }).toString()
  await pace(url.origin, 300, signal)
  const { status, body } = await request(url, 3_000_000, signal)
  if (status !== 200) throw new FetchError(`${host} answered HTTP ${status}`)
  return JSON.parse(body.toString('utf8'))
}
