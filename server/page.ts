/** Turns a web page into numbered tables and lists, so imports are exact copies and not retyped from memory. */
import * as cheerio from 'cheerio'
import type { AnyNode } from 'domhandler'

export type Cell = { text: string; name: string; link?: string; image?: string; header: boolean; origin: number }
export type Block = { id: string; heading: string; headers: string[]; rows: Cell[][] }
export type Page = { url: string; title: string; image?: string; blocks: Block[]; lines: string[] }

const clean = (text: string) => text.replace(/\s+/g, ' ').trim()
const MIN_ICON = 28

function absolute(href: string | undefined, base: string) {
  if (!href) return undefined
  try {
    const url = new URL(href, base)
    return /^https?:$/.test(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

export function parsePage(html: string, url: string): Page {
  const $ = cheerio.load(html)
  const title = clean($('h1').first().text() || $('title').first().text())
  const image = absolute($('meta[property="og:image"]').attr('content'), url)
  $('script, style, noscript, nav, footer, .navbox, .toc, #toc, .mw-editsection, sup.reference, .reference').remove()

  let origin = 0
  function cell(node: AnyNode, header: boolean): Cell {
    const el = $(node)
    let picture: string | undefined
    for (const img of el.find('img').toArray()) {
      const $img = $(img)
      const sides = ['width', 'height'].map((side) => Number($img.attr(side))).filter((n) => n > 0)
      if (sides.length && Math.max(...sides) < MIN_ICON) continue
      const largest = ($img.attr('srcset') ?? '').split(/,\s+/).filter(Boolean).at(-1)?.split(/\s+/)[0]
      picture = absolute(largest || $img.attr('data-src') || $img.attr('src'), url)
      if (picture) break
    }
    const anchor = el.find('a[href]').toArray().find((a) => {
      const href = $(a).attr('href')!
      return clean($(a).text()) && !href.startsWith('#') && !/(^|\/)(File|Image):/i.test(href)
    })

    const copy = el.clone()
    copy.find('img, sup, ul, ol, table').remove()
    copy.find('br, p, div').before('\n').after('\n')
    const firstLine = copy.text().split('\n').map(clean).find(Boolean) ?? ''
    const linkText = anchor ? clean($(anchor).text()) : ''
    // "Cheep-Cheep (pink)" beats its link text, "Cheep-Cheep". A sentence does not.
    const name = firstLine && firstLine.length <= 70 ? firstLine : linkText || firstLine.slice(0, 70)
    return {
      text: clean(el.text()).slice(0, 300),
      name,
      link: anchor ? absolute($(anchor).attr('href'), url) : undefined,
      image: picture,
      header,
      origin: origin++,
    }
  }

  const blocks: Block[] = []
  const lines: string[] = []
  const headings: string[] = []
  let tables = 0
  let lists = 0
  const content = $('.mw-parser-output').toArray().sort((a, b) => $(b).text().length - $(a).text().length)[0]
  const root = content ? $(content) : $('body')

  root.find('h2, h3, h4, p, table, ul, ol').each((_, node) => {
    const el = $(node)
    const tag = (node as any).tagName as string
    if (tag[0] === 'h') {
      const level = Number(tag[1]) - 2
      headings.length = Math.min(level, headings.length)
      headings.push(clean(el.text()))
      lines.push(`## ${headings.join(' > ')}`)
    } else if (tag === 'p') {
      const text = clean(el.text())
      if (text) lines.push(text)
    } else if (tag === 'table') {
      const trs = el.children('tr').add(el.children('thead, tbody, tfoot').children('tr')).toArray()
      const headers: string[] = []
      const rows: Cell[][] = []
      const spans: ({ left: number; cell: Cell } | undefined)[] = []
      for (const tr of trs) {
        const children = $(tr).children('td, th').toArray()
        const row: Cell[] = []
        const fillSpans = () => {
          while (spans[row.length]?.left) {
            const span = spans[row.length]!
            span.left--
            row.push(span.cell)
          }
        }
        for (const child of children) {
          fillSpans()
          const value = cell(child, child.tagName === 'th')
          const width = Math.min(30, Number($(child).attr('colspan')) || 1)
          const height = Math.min(500, Number($(child).attr('rowspan')) || 1)
          for (let i = 0; i < width; i++) {
            if (height > 1) spans[row.length] = { left: height - 1, cell: value }
            row.push(value)
          }
        }
        fillSpans()
        if (!row.length) continue
        if (row.every((c) => c.header)) {
          if (!rows.length) row.forEach((c, i) => (headers[i] = [...new Set([headers[i], c.text].filter(Boolean))].join(' / ')))
        } else if (row.length === 1 || new Set(row.map((c) => c.origin)).size > 1) {
          rows.push(row) // a lone full-width cell in a wider table is a divider
        }
      }
      if (rows.length >= 2) blocks.push({ id: `T${++tables}`, heading: headings.join(' > '), headers, rows })
    } else {
      if (el.parents('table, ul, ol').length) return
      const items = el.children('li').toArray()
      if (items.length >= 4) {
        blocks.push({ id: `L${++lists}`, heading: headings.join(' > '), headers: ['item'], rows: items.map((li) => [cell(li, false)]) })
      }
    }
  })
  return { url, title, image, blocks, lines }
}

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)

export function outline(page: Page) {
  const out = [`Page: ${page.title}`, `URL: ${page.url}`, '', 'Tables (T) and lists (L), with zero-based columns:']
  for (const block of page.blocks) {
    const width = Math.max(...block.rows.map((r) => r.length))
    const columns = Array.from({ length: Math.min(width, 9) }, (_, i) => {
      const pictures = block.rows.filter((r) => r[i]?.image).length
      const example = short(block.rows[0]?.[i]?.name ?? '', 28)
      return `${i}:${short(block.headers[i] ?? '', 24)} e.g. "${example}"${pictures ? ` [${pictures} pictures]` : ''}`
    })
    out.push(`${block.id} under "${block.heading}", ${block.rows.length} rows | ${columns.join(' | ')}`)
    if (out.join('\n').length > 14_000) {
      out.push('(more blocks omitted; use `find` to locate them)')
      break
    }
  }
  out.push('', 'Start of text:', short(page.lines.join('\n'), 1500))
  return out.join('\n')
}

export function describeBlock(block: Block, start = 0) {
  const rows = block.rows.slice(start, start + 30).map(
    (row, i) => `${start + i}: ${row.slice(0, 7).map((c) => short(c.text, 34) + (c.image ? ' [picture]' : '')).join(' | ')}`,
  )
  return `${block.id} "${block.heading}" rows ${start}-${start + rows.length - 1} of ${block.rows.length}\n${rows.join('\n')}`
}

export function findInPage(page: Page, query: string) {
  const needle = query.toLowerCase()
  const matches: string[] = []
  for (const block of page.blocks) {
    if (block.heading.toLowerCase().includes(needle)) matches.push(`${block.id} under "${block.heading}", ${block.rows.length} rows`)
    block.rows.forEach((row, i) => {
      const text = row.map((c) => c.text).join(' | ')
      if (text.toLowerCase().includes(needle)) matches.push(`${block.id} row ${i}: ${short(text, 220)}`)
    })
  }
  for (const line of page.lines) if (line.toLowerCase().includes(needle)) matches.push(short(line, 500))
  return matches.slice(0, 35).join('\n') || 'No matches.'
}
