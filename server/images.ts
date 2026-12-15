import { createHash } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp, { type OverlayOptions } from 'sharp'
import type { Item } from '../shared/types.ts'
import { config } from './config.ts'
import { FetchError, get, wikimediaApi } from './net.ts'

export const imageDir = path.join(config.dataDir, 'images')

/** SVG and other formats that can reference outside files are refused before decoding. */
export function isRaster(b: Buffer) {
  const head = b.toString('latin1', 0, 16)
  return (
    head.startsWith('\x89PNG') || head.startsWith('\xff\xd8\xff') || head.startsWith('GIF8') ||
    (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') || /^....ftypavi[fs]/s.test(head)
  )
}

export async function download(src: string, signal?: AbortSignal) {
  const name = `${createHash('sha256').update(src).digest('hex').slice(0, 24)}.webp`
  const file = path.join(imageDir, name)
  try {
    await access(file)
    return name
  } catch {
    // not downloaded yet
  }
  const { body } = await get(src, { signal })
  if (!isRaster(body)) throw new FetchError('That address is not a supported image')
  const options = { limitInputPixels: 40_000_000 }
  let source: Buffer = body
  if ((await sharp(body, options).metadata()).hasAlpha) {
    // Sprites often sit in a corner of a big transparent box.
    source = await sharp(body, options).trim({ background: '#00000000', threshold: 1 }).png().toBuffer().catch(() => body)
  }
  const image = await sharp(source, options)
    .resize(256, 256, { fit: 'inside' })
    .webp({ quality: 84 })
    .toBuffer()
  await mkdir(imageDir, { recursive: true })
  await writeFile(file, image)
  return name
}

export async function pool<T>(list: T[], size: number, work: (value: T) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, list.length) }, async () => {
      while (next < list.length) await work(list[next++]!)
    }),
  )
}

export function wikipediaArticle(link?: string) {
  if (!link) return undefined
  const url = new URL(link)
  if (!/^[a-z-]+\.wikipedia\.org$/.test(url.hostname) || !url.pathname.startsWith('/wiki/')) return undefined
  try {
    return { host: url.hostname, title: decodeURIComponent(url.pathname.slice(6)).replaceAll('_', ' ') }
  } catch {
    return undefined
  }
}

/**
 * Main picture for each article. A redirect to a list or to a section is no match: that is
 * how "Dark Link" ends up with a picture of Link.
 */
export async function wikipediaPictures(host: string, titles: string[], signal?: AbortSignal) {
  const found = new Map<string, string>()
  for (let i = 0; i < titles.length; i += 50) {
    const batch = titles.slice(i, i + 50)
    const { query } = await wikimediaApi(host, {
      action: 'query', titles: batch.join('|'), redirects: '1',
      prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '330', pilicense: 'any', pilimit: '50',
    }, signal)
    if (!query) continue
    for (const title of batch) {
      let current: string = query.normalized?.find((n: any) => n.from === title)?.to ?? title
      const redirect = query.redirects?.find((r: any) => r.from === current)
      if (redirect?.tofragment || /^(List of|Universe of|Characters of) /.test(redirect?.to ?? '')) continue
      current = redirect?.to ?? current
      const picture = query.pages?.find((p: any) => p.title === current)?.thumbnail?.source
      if (picture) found.set(title, picture)
    }
  }
  return found
}

export async function commonsPicture(search: string, rejected: string[], signal?: AbortSignal) {
  const { query } = await wikimediaApi('commons.wikimedia.org', {
    action: 'query', generator: 'search', gsrsearch: `${search} filetype:bitmap`, gsrnamespace: '6', gsrlimit: '5',
    prop: 'imageinfo', iiprop: 'url', iiurlwidth: '330',
  }, signal)
  const pages = [...(query?.pages ?? [])].sort((a: any, b: any) => a.index - b.index)
  return pages.map((p: any) => p.imageinfo?.[0]?.thumburl as string).find((u) => u && !rejected.includes(u))
}

const CELL = 200
const COLUMNS = 6
const escapeXml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

/** A numbered grid the AI can look at to catch wrong pictures. */
export async function contactSheet(items: Item[]) {
  const layers: OverlayOptions[] = []
  for (const [i, item] of items.entries()) {
    const left = (i % COLUMNS) * CELL
    const top = Math.floor(i / COLUMNS) * CELL
    const picture = await sharp(await readFile(path.join(imageDir, item.image!)))
      .resize(CELL - 16, CELL - 40, { fit: 'contain', background: '#e9e9e9' })
      .png()
      .toBuffer()
    layers.push({ input: picture, left: left + 8, top: top + 4 })
    const label = escapeXml(`${i + 1}. ${item.name.slice(0, 24)}`)
    layers.push({
      input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CELL}" height="32"><text x="8" y="21" font-family="sans-serif" font-size="15">${label}</text></svg>`),
      left,
      top: top + CELL - 34,
    })
  }
  return sharp({
    create: {
      width: COLUMNS * CELL,
      height: Math.ceil(items.length / COLUMNS) * CELL,
      channels: 3,
      background: '#ffffff',
    },
  }).composite(layers).jpeg({ quality: 82 }).toBuffer()
}
