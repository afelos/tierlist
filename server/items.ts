import type { Item, Template } from '../shared/types.ts'
import { config } from './config.ts'
import type { Block } from './page.ts'

export const normalize = (text: string) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

function identity(name: string, link: string | undefined, page: string | undefined) {
  if (link) {
    const url = new URL(link)
    url.hash = ''
    // A list that links to its own anchors would otherwise collapse into one item.
    if (!page || url.href !== page.split('#')[0]) return decodeURI(url.href.replace(/%(?![0-9a-f]{2})/gi, '%25'))
  }
  return `name:${normalize(name)}`
}

const words = (text: string): string[] =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/**
 * "Cat Goomba" linking to the Goomba article is a variant of it, so it stays separate.
 * "Micro-Goomba" linking to Mini Goomba is another name for it, so it merges.
 */
function isVariant(name: string, link: string | undefined) {
  if (!link) return false
  let article = new URL(link).pathname.split('/').at(-1) ?? ''
  try {
    article = decodeURIComponent(article)
  } catch {
    // keep it encoded
  }
  const base = words(article.replaceAll('_', ' ').replace(/ \(.*\)$/, ''))
  const own = words(name)
  return base.length > 0 && own.length > base.length && base.every((word) => own.includes(word))
}

type Incoming = { name: string; group?: string; link?: string; src?: string; source?: string }

/**
 * Adds an item, or merges it with the same thing from another group.
 * Same article in different groups means one item (Micro-Goomba, Mini Goomba).
 * Same article twice in one group with different names means variants (Red and Blue Crabber).
 */
export function upsert(t: Template, input: Incoming): { outcome: 'added' | 'merged' | 'skipped'; into?: Item } {
  const name = input.name.trim().slice(0, 100)
  const normal = normalize(name)
  if (!normal) return { outcome: 'skipped' }
  const group = input.group?.trim() ?? ''
  if (group && !t.groups.includes(group)) t.groups.push(group)

  const article = identity(name, input.link, input.source)
  const key = isVariant(name, input.link) ? `${article}|${normal}` : article
  const loose = (k: string) => k.startsWith('name:') || k.includes('|')
  const known = (item: Item) => [item.name, ...item.aka].some((n) => normalize(n) === normal)
  let match = t.items.find((i) => known(i) && (i.key === key || loose(i.key) || loose(key)))
  if (!match && group) match = t.items.find((i) => i.key === key && !i.groups.includes(group))

  if (match) {
    let changed = false
    if (group && !match.groups.includes(group)) changed = !!match.groups.push(group)
    if (!known(match)) {
      changed = !!match.aka.push(name)
      if (input.src) (match.akaSrc ??= {})[name] = input.src
    }
    if (input.src && !match.rejected.includes(input.src) && input.src !== match.src && !match.alts.includes(input.src)) {
      if (match.src) match.alts.push(input.src)
      else setPicture(match, input.src)
      changed = true
    }
    return { outcome: changed ? 'merged' : 'skipped', into: match }
  }

  if (t.items.length >= config.maxItems) return { outcome: 'skipped' }
  t.items.push({
    id: `i${t.nextItem++}`,
    name,
    aka: [],
    groups: group ? [group] : [],
    key,
    link: input.link,
    source: input.source,
    src: input.src,
    alts: [],
    rejected: [],
  })
  return { outcome: 'added' }
}

/** Undoes a merge: the alias becomes its own item again, with the picture it came with. */
export function split(t: Template, item: Item, alias: string) {
  if (!item.aka.includes(alias) || t.items.length >= config.maxItems) return undefined
  const src = item.akaSrc?.[alias]
  const created: Item = {
    id: `i${t.nextItem++}`,
    name: alias,
    aka: [],
    groups: [...item.groups],
    key: `${item.key.split('|')[0]}|${normalize(alias)}`,
    link: item.link,
    source: item.source,
    src,
    alts: [],
    rejected: [],
  }
  item.aka = item.aka.filter((name) => name !== alias)
  delete item.akaSrc?.[alias]
  if (src) item.alts = item.alts.filter((alt) => alt !== src)
  t.items.splice(t.items.indexOf(item) + 1, 0, created)
  return created
}

export function rename(item: Item, name: string) {
  item.name = name.trim().slice(0, 100)
  item.aka = item.aka.filter((alias) => alias !== item.name)
}

export function setPicture(item: Item, src: string | undefined) {
  if (item.src && item.src !== src && !item.rejected.includes(item.src) && !item.alts.includes(item.src)) {
    item.alts.push(item.src)
  }
  item.alts = item.alts.filter((alt) => alt !== src)
  item.src = src
  item.image = undefined
  item.checked = false
}

export type ImportOptions = {
  name_column: number
  image_column?: number
  group?: string
  exclude?: string[]
  only?: string[]
  where?: { column: number; contains: string }
}

export function importBlock(t: Template, block: Block, page: string, options: ImportOptions) {
  const result = { added: 0, merged: 0, skipped: 0, names: [] as string[], renamed: [] as string[] }
  const excluded = new Set(options.exclude?.map(normalize))
  const wanted = options.only && new Set(options.only.map(normalize))
  const seen = new Set<number>()
  for (const row of block.rows) {
    const cell = row[options.name_column]
    if (!cell?.name || seen.has(cell.origin)) continue
    if (options.where && !row[options.where.column]?.text.toLowerCase().includes(options.where.contains.toLowerCase())) continue
    seen.add(cell.origin)
    if (excluded.has(normalize(cell.name)) || (wanted && !wanted.has(normalize(cell.name)))) continue
    const src = options.image_column === undefined ? cell.image : row[options.image_column]?.image
    const { outcome, into } = upsert(t, { name: cell.name, group: options.group, link: cell.link, src, source: page })
    result[outcome]++
    if (outcome === 'added') result.names.push(cell.name)
    if (outcome === 'merged' && normalize(into!.name) !== normalize(cell.name)) {
      result.renamed.push(`${cell.name} -> ${into!.id} ${into!.name}`)
    }
  }
  return result
}
