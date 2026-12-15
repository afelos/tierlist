import { DEFAULT_TIERS } from '../../shared/types.ts'
import { getPic, newId, putPic, saveList } from './store.ts'
import type { LiteItem, LiteList } from './types.ts'

/** Longest link we hand out. Longer ones get cut off by some chat apps, so those go as a file instead. */
export const MAX_LINK = 8000

type Shared = {
  v: 1
  title: string
  prompt: string
  groups: string[]
  tiers: [string, string][]
  size: number
  /** name, group indexes, picture URL, item page */
  items: [string, number[], string, string][]
  /** Pictures the person added from their phone, by item index (file shares only). */
  photos?: Record<number, string>
  from?: string
}

function pack(list: LiteList, from: string): Shared {
  return {
    v: 1,
    title: list.title,
    prompt: list.prompt,
    groups: list.groups,
    tiers: list.tiers.map((t) => [t.label, t.color]),
    size: list.slideSize,
    items: list.items.map((i) => [i.name, i.groups.map((g) => list.groups.indexOf(g)).filter((n) => n >= 0), i.src ?? '', i.page ?? '']),
    from: from || undefined,
  }
}

async function compress(text: string) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function decompress(data: string) {
  const binary = atob(data.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Response(stream).text()
}

const appUrl = () => `${location.origin}${location.pathname}`

/** A link that opens this template, or undefined if it's too long or has phone photos in it. */
export async function shareLink(list: LiteList, from: string) {
  if (list.items.some((i) => i.pic?.startsWith('u:'))) return undefined
  const link = `${appUrl()}#/s/${await compress(JSON.stringify(pack(list, from)))}`
  return link.length <= MAX_LINK ? link : undefined
}

/** The template as a file, with any photos from the phone inside it. */
export async function shareFile(list: LiteList, from: string) {
  const shared = pack(list, from)
  shared.photos = {}
  for (const [n, item] of list.items.entries()) {
    if (!item.pic?.startsWith('u:')) continue
    const blob = await getPic(item.pic)
    if (blob) shared.photos[n] = await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.readAsDataURL(blob)
    })
  }
  const name = `${list.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 50) || 'tier-list'}.tierlist.json`
  return new File([JSON.stringify(shared)], name, { type: 'application/json' })
}

export async function readLink(data: string) {
  return check(JSON.parse(await decompress(data)))
}

export async function readFile(file: File) {
  if (file.size > 30_000_000) throw new Error('That file is too big to be a tier list.')
  return check(JSON.parse(await file.text()))
}

const text = (value: unknown, max: number) => String(value ?? '').slice(0, max)
const https = (value: unknown) => (typeof value === 'string' && /^https:\/\/\S+$/.test(value) ? value : undefined)

/** Shared data comes from someone else, so only the expected shapes and safe values get through. */
function check(raw: any): Shared {
  if (raw?.v !== 1 || !Array.isArray(raw.items)) throw new Error("This isn't a tier list share.")
  const groups = (Array.isArray(raw.groups) ? raw.groups : []).slice(0, 40).map((g: unknown) => text(g, 40))
  const tiers = (Array.isArray(raw.tiers) ? raw.tiers : []).slice(0, 12).map((t: any) => [
    text(t?.[0], 24),
    /^#[0-9a-f]{3,8}$/i.test(t?.[1]) ? t[1] : '#ced4da',
  ] as [string, string])
  const photos: Record<number, string> = {}
  for (const [k, v] of Object.entries(raw.photos ?? {})) {
    if (typeof v === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(v)) photos[Number(k)] = v
  }
  return {
    v: 1,
    title: text(raw.title, 80) || 'Shared list',
    prompt: text(raw.prompt, 1500),
    groups,
    tiers: tiers.length ? tiers : DEFAULT_TIERS.map((t) => [t.label, t.color]),
    size: Math.min(120, Math.max(6, Number(raw.size) || 30)),
    items: raw.items.slice(0, 500).map((i: any) => [
      text(i?.[0], 100),
      (Array.isArray(i?.[1]) ? i[1] : []).filter((n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < groups.length),
      https(i?.[2]) ?? '',
      https(i?.[3]) ?? '',
    ]),
    photos,
    from: text(raw.from, 40) || undefined,
  }
}

export function preview(shared: Shared) {
  return {
    title: shared.title,
    count: shared.items.length,
    from: shared.from,
    covers: shared.items.map((i) => i[2]).filter(Boolean).slice(0, 12),
  }
}

/** Saves a shared template as one of this phone's lists. Pictures are fetched afterwards. */
export async function importShared(shared: Shared) {
  const now = Date.now()
  const items: LiteItem[] = shared.items.map(([name, groups, src, page], n) => ({
    id: `i${n + 1}`,
    name,
    groups: groups.map((g) => shared.groups[g]!),
    page: page || undefined,
    alts: src ? [src] : [],
    rejected: [],
    checked: true,
  }))
  for (const [n, data] of Object.entries(shared.photos ?? {})) {
    const item = items[Number(n)]
    if (!item) continue
    const blob = await (await fetch(data)).blob()
    item.pic = `u:${crypto.randomUUID()}`
    await putPic(item.pic, blob)
    item.src = undefined
  }
  const list: LiteList = {
    id: newId(),
    prompt: shared.prompt,
    title: shared.title,
    status: 'ready',
    groups: shared.groups,
    items,
    tiers: shared.tiers.map(([label, color], i) => ({ id: `t${i}`, label, color })),
    slideSize: shared.size,
    messages: [],
    nextItem: items.length + 1,
    done: [],
    history: [],
    from: shared.from ?? 'a friend',
    createdAt: now,
    updatedAt: now,
  }
  await saveList(list)
  return list.id
}
