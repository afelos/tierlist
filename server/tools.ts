/** The tools the AI uses. They can only read public pages and change the template being worked on. */
import { z } from 'zod'
import type { Template } from '../shared/types.ts'
import { DEFAULT_TIERS } from '../shared/types.ts'
import { commonsPicture, pool, wikipediaArticle, wikipediaPictures } from './images.ts'
import { importBlock, rename, setPicture, split, upsert } from './items.ts'
import { checkUrl, get } from './net.ts'
import { describeBlock, findInPage, outline, parsePage, type Page } from './page.ts'

export type Tool = {
  name: string
  description: string
  schema: z.ZodObject<any>
  run: (input: any) => Promise<string>
}

function tool<S extends z.ZodObject<any>>(name: string, description: string, schema: S, run: (input: z.infer<S>) => Promise<string>): Tool {
  return { name, description, schema, run }
}

type Context = { t: Template; signal: AbortSignal; log: (line: string) => void; changed: () => void }

export function createTools({ t, signal, log, changed }: Context): Tool[] {
  const pages = new Map<string, Promise<Page>>()
  function load(url: string) {
    const key = checkUrl(url).href
    if (!pages.has(key)) {
      const page = get(key, { signal }).then((res) => {
        if (res.type && !/html|text\/plain/.test(res.type)) throw new Error(`Not a web page (${res.type})`)
        return parsePage(res.body.toString('utf8'), res.url)
      })
      pages.set(key, page)
      page.catch(() => pages.delete(key))
    }
    return pages.get(key)!
  }

  const byId = (id: string) => t.items.find((i) => i.id === id)
  const safeUrl = (url?: string) => (url ? checkUrl(url).href : undefined)

  const tools = [
    tool(
      'read_page',
      'Read a public web page. With only a url you get an outline of its numbered tables (T1...) and lists (L1...). ' +
        'Pass `block` to see the rows of one, or `find` to search the page.',
      z.object({ url: z.string(), block: z.string().optional(), start_row: z.number().int().min(0).optional(), find: z.string().optional() }),
      async ({ url, block, start_row, find }) => {
        log(`Reading ${checkUrl(url).host}${decodeURI(checkUrl(url).pathname).slice(0, 70)}`)
        const page = await load(url)
        if (find) return findInPage(page, find)
        if (!block) return outline(page)
        const found = page.blocks.find((b) => b.id === block)
        return found ? describeBlock(found, start_row) : `There is no block ${block}.`
      },
    ),
    tool(
      'import_rows',
      'Copy items exactly from tables or lists of a page, with their links and pictures. Strongly preferred over add_items. ' +
        'Pictures come from the name cell unless image_column is given. `group` is the sub-category (game, year, brand). ' +
        'An item linking to the same article in two groups becomes one item with both groups. ' +
        '`exclude` lists exact names to leave out. `only` lists the exact names to keep: when you want some rows of a table, ' +
        'pass them all in one call, never one call per row. `where` keeps rows whose column contains some text.',
      z.object({
        url: z.string(),
        blocks: z.array(z.string()).min(1),
        name_column: z.number().int().min(0),
        image_column: z.number().int().min(0).optional(),
        group: z.string().optional(),
        exclude: z.array(z.string()).optional(),
        only: z.array(z.string()).optional(),
        where: z.object({ column: z.number().int().min(0), contains: z.string() }).optional(),
      }),
      async ({ url, blocks, ...options }) => {
        const page = await load(url)
        const report: string[] = []
        for (const id of blocks) {
          const block = page.blocks.find((b) => b.id === id)
          if (!block) {
            report.push(`${id}: no such block`)
            continue
          }
          const r = importBlock(t, block, page.url, options)
          report.push(`${id}: ${r.added} added, ${r.merged} merged, ${r.skipped} already present. New: ${r.names.join('; ')}${r.renamed.length ? `. Merged under another name: ${r.renamed.join('; ')}` : ''}`)
        }
        changed()
        log(`${t.items.length} items so far`)
        return `${report.join('\n')}\nThe template now has ${t.items.length} items.`
      },
    ),
    tool(
      'add_items',
      'Add individual items. Give `link` (its own article, ideally Wikipedia) so a picture can be found, or image_url only if you saw that URL.',
      z.object({
        items: z.array(z.object({
          name: z.string(),
          group: z.string().optional(),
          link: z.string().optional(),
          image_url: z.string().optional(),
        })).min(1).max(150),
      }),
      async ({ items }) => {
        const tally = { added: 0, merged: 0, skipped: 0 }
        for (const item of items) {
          tally[upsert(t, { name: item.name, group: item.group, link: safeUrl(item.link), src: safeUrl(item.image_url) }).outcome]++
        }
        changed()
        log(`${t.items.length} items so far`)
        return JSON.stringify({ ...tally, total: t.items.length })
      },
    ),
    tool(
      'list_items',
      'List current items as: id | name | groups | picture state. Filter it where you can; the full list is long.',
      z.object({ missing_picture: z.boolean().optional(), group: z.string().optional(), search: z.string().optional() }),
      async ({ missing_picture, group, search }) => {
        const list = t.items.filter((i) =>
          (!missing_picture || !i.src) &&
          (!group || i.groups.includes(group)) &&
          (!search || `${i.name} ${i.aka.join(' ')}`.toLowerCase().includes(search.toLowerCase())),
        )
        return list.map((i) =>
          `${i.id} | ${i.name}${i.aka.length ? ` (aka ${i.aka.join(', ')})` : ''} | ${i.groups.join(', ')} | ${i.src ? 'picture' : `NO PICTURE | ${i.link ?? ''}`}`,
        ).join('\n') || 'No items.'
      },
    ),
    tool(
      'update_items',
      'Rename items or change their groups.',
      z.object({ changes: z.array(z.object({ id: z.string(), name: z.string().optional(), groups: z.array(z.string()).optional() })).min(1) }),
      async ({ changes }) => {
        let count = 0
        for (const { id, name, groups } of changes) {
          const item = byId(id)
          if (!item) continue
          if (name?.trim()) rename(item, name)
          if (groups) {
            item.groups = groups
            for (const g of groups) if (!t.groups.includes(g)) t.groups.push(g)
          }
          count++
        }
        changed()
        return `${count} updated.`
      },
    ),
    tool(
      'remove_items',
      'Remove items by id.',
      z.object({ ids: z.array(z.string()).min(1) }),
      async ({ ids }) => {
        const before = t.items.length
        t.items = t.items.filter((i) => !ids.includes(i.id))
        changed()
        return `${before - t.items.length} removed.`
      },
    ),
    tool(
      'merge_items',
      'Merge duplicates into the item being kept. To undo a merge, use split_item.',
      z.object({ keep: z.string(), duplicates: z.array(z.string()).min(1) }),
      async ({ keep, duplicates }) => {
        const main = byId(keep)
        if (!main) return 'No item has that id.'
        const gone = t.items.filter((i) => i.id !== keep && duplicates.includes(i.id))
        for (const item of gone) {
          main.aka = [...new Set([...main.aka, item.name, ...item.aka])].filter((n) => n !== main.name)
          main.groups = [...new Set([...main.groups, ...item.groups])]
          main.alts.push(...[item.src, ...item.alts].filter((s): s is string => !!s && s !== main.src))
          if (!main.src && item.src) setPicture(main, item.src)
        }
        t.items = t.items.filter((i) => !gone.includes(i))
        changed()
        return `${gone.length} merged into ${main.name}.`
      },
    ),
    tool(
      'split_item',
      'Turn aliases ("aka") of a merged item back into separate items, with their own pictures.',
      z.object({ id: z.string(), aliases: z.array(z.string()).min(1) }),
      async ({ id, aliases }) => {
        const item = byId(id)
        if (!item) return 'No item has that id.'
        const made = aliases.flatMap((alias) => split(t, item, alias) ?? [])
        changed()
        return made.map((i) => `${i.id} ${i.name}`).join('; ') || 'No such alias on that item.'
      },
    ),
    tool(
      'set_pictures',
      'Set pictures. Per item give ONE of: image_url (a URL you saw); wikipedia_title (English article about exactly this item); ' +
        'page_url (a page about exactly this item, uses its main picture); commons_search (good for food, places, animals, objects); ' +
        'use_alternate (switch to the next stored picture); clear.',
      z.object({
        items: z.array(z.object({
          id: z.string(),
          image_url: z.string().optional(),
          wikipedia_title: z.string().optional(),
          page_url: z.string().optional(),
          commons_search: z.string().optional(),
          use_alternate: z.boolean().optional(),
          clear: z.boolean().optional(),
        })).min(1).max(100),
      }),
      async ({ items }) => {
        log(`Looking for ${items.length} pictures`)
        const titles = items.flatMap((i) => i.wikipedia_title ?? [])
        const fromWikipedia = titles.length ? await wikipediaPictures('en.wikipedia.org', titles, signal) : new Map<string, string>()
        const failed: string[] = []
        await pool(items, 3, async (request) => {
          const item = byId(request.id)
          if (!item) {
            failed.push(`${request.id}: no such item`)
            return
          }
          try {
            let src: string | undefined
            if (request.image_url) src = safeUrl(request.image_url)
            else if (request.wikipedia_title) src = fromWikipedia.get(request.wikipedia_title)
            else if (request.page_url) src = (await load(request.page_url)).image
            else if (request.commons_search) src = await commonsPicture(request.commons_search, item.rejected, signal)
            else if (request.use_alternate) src = item.alts[0]
            else if (request.clear) {
              if (item.src) item.rejected.push(item.src)
              item.src = item.image = undefined
              return
            }
            if (src && !item.rejected.includes(src)) setPicture(item, src)
            else failed.push(`${item.id} ${item.name}: ${src ? 'that picture was already rejected' : 'nothing found'}`)
          } catch (error) {
            failed.push(`${item.id} ${item.name}: ${(error as Error).message}`)
          }
        })
        changed()
        return `${items.length - failed.length} set.${failed.length ? `\nFailed:\n${failed.join('\n')}` : ''}`
      },
    ),
    tool(
      'set_layout',
      'Change the title, the order of groups, how many items go on each slide, or the tiers (top to bottom).',
      z.object({
        title: z.string().optional(),
        groups: z.array(z.string()).optional(),
        items_per_slide: z.number().int().min(6).max(80).optional(),
        tiers: z.array(z.object({ label: z.string().min(1).max(24), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() })).min(2).max(10).optional(),
      }),
      async ({ title, groups, items_per_slide, tiers }) => {
        if (title?.trim()) t.title = title.trim().slice(0, 90)
        if (groups) t.groups = groups
        if (items_per_slide) t.slideSize = items_per_slide
        if (tiers) {
          const used = new Set<string>()
          t.tiers = tiers.map(({ label, color }, i) => {
            // Keep the id where possible, so renaming a tier doesn't empty anyone's ranking.
            let id = t.tiers.find((x) => x.label === label)?.id ?? t.tiers[i]?.id ?? `t${i}`
            while (used.has(id)) id += '_'
            used.add(id)
            return { id, label, color: color ?? DEFAULT_TIERS[i % DEFAULT_TIERS.length]!.color }
          })
        }
        changed()
        return 'Layout updated.'
      },
    ),
  ]

  // Parallel calls would interleave their edits, so run one at a time. Failures go back to the AI as text.
  let queue: Promise<unknown> = Promise.resolve()
  return tools.map((definition) => ({
    ...definition,
    run(input) {
      const result = queue.then(async () => {
        signal.throwIfAborted()
        const parsed = definition.schema.safeParse(input)
        if (!parsed.success) return `Invalid input: ${parsed.error.message}`
        try {
          return await definition.run(parsed.data)
        } catch (error) {
          signal.throwIfAborted()
          return `Error: ${(error as Error).message}`
        }
      })
      queue = result.catch(() => {})
      return result
    },
  }))
}

export async function fillFromWikipedia(t: Template, signal: AbortSignal) {
  const hosts = new Map<string, { title: string; id: string }[]>()
  for (const item of t.items) {
    if (item.src) continue
    const article = wikipediaArticle(item.link)
    if (!article) continue
    hosts.set(article.host, [...(hosts.get(article.host) ?? []), { title: article.title, id: item.id }])
  }
  for (const [host, wanted] of hosts) {
    const found = await wikipediaPictures(host, wanted.map((w) => w.title), signal)
    for (const { title, id } of wanted) {
      const item = t.items.find((i) => i.id === id)!
      const src = found.get(title)
      if (src && !item.rejected.includes(src)) setPicture(item, src)
    }
  }
}
