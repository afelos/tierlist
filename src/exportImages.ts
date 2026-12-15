import { arrange, type Rows } from '../shared/board.ts'
import type { Entry } from '../shared/slides.ts'
import type { Tier } from '../shared/types.ts'
import type { BoardList } from './BoardView.tsx'

const WIDTH = 1080
const HEIGHT = 1350
const PAD = 20
const LABEL = 130
const HEADER = 110
const FOOTER = 50
const GAP = 6
const FONT = 'system-ui, sans-serif'
const SPACE = HEIGHT - HEADER - FOOTER

type Part = { tier: Tier; items: Entry[]; lines: number }

function paginate(ranked: { tier: Tier; items: Entry[] }[], columns: number, cell: number) {
  const perPage = Math.floor(SPACE / (cell + GAP))
  const pages: Part[][] = [[]]
  let used = 0
  for (const { tier, items } of ranked) {
    let rest = items
    do {
      // A new line costs the cell, and each part costs one gap.
      if (used + cell + GAP > SPACE) {
        pages.push([])
        used = 0
      }
      const room = Math.min(perPage, Math.floor((SPACE - used - GAP) / cell))
      const lines = Math.max(1, Math.min(room, Math.ceil(rest.length / columns)))
      pages.at(-1)!.push({ tier, items: rest.slice(0, lines * columns), lines })
      rest = rest.slice(lines * columns)
      used += lines * cell + GAP
    } while (rest.length)
  }
  return pages
}

/** Biggest pictures that still fit on one image. Past that, it continues onto more images. */
export function layout(ranked: { tier: Tier; items: Entry[] }[]) {
  const options = [5, 6, 7, 8].map((columns) => {
    const cell = Math.floor((WIDTH - PAD * 2 - LABEL - GAP) / columns)
    return { columns, cell, pages: paginate(ranked, columns, cell) }
  })
  return options.find((o) => o.pages.length === 1) ?? options.at(-1)!
}

function fit(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text
  let cut = text
  while (cut && ctx.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1)
  return `${cut}…`
}

export async function renderImages<T extends Entry>(
  t: BoardList<T> & { title: string },
  rows: Rows,
  by: string,
  pictureOf: (item: T) => string | undefined,
): Promise<File[]> {
  const { ranked } = arrange(rows, t.tiers, t.items)
  const pictures = new Map<string, HTMLImageElement>()
  await Promise.all(ranked.flatMap((r) => r.items).map(async (item) => {
    const src = pictureOf(item)
    if (!src) return
    const image = new Image()
    // Pictures from other sites only reach the canvas if they allow it; the rest are drawn as names.
    if (!src.startsWith('/') && !src.startsWith('blob:')) image.crossOrigin = 'anonymous'
    image.src = src
    try {
      await image.decode()
      pictures.set(item.id, image)
    } catch {
      // drawn as text
    }
  }))

  const { columns, cell, pages } = layout(ranked)
  const files: File[] = []
  for (const [number, parts] of pages.entries()) {
    const canvas = document.createElement('canvas')
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#17181c'
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    ctx.fillStyle = '#f4f4f5'
    ctx.font = `800 46px ${FONT}`
    ctx.fillText(fit(ctx, t.title, WIDTH - PAD * 2), PAD, 70)

    let y = HEADER
    for (const { tier, items, lines } of parts) {
      const height = lines * cell
      ctx.fillStyle = '#23252b'
      ctx.fillRect(PAD, y, WIDTH - PAD * 2, height)
      ctx.fillStyle = tier.color
      ctx.fillRect(PAD, y, LABEL, height)
      ctx.fillStyle = '#17181c'
      ctx.textAlign = 'center'
      ctx.font = `800 ${tier.label.length > 3 ? 22 : 52}px ${FONT}`
      ctx.fillText(fit(ctx, tier.label, LABEL - 10), PAD + LABEL / 2, y + height / 2 + (tier.label.length > 3 ? 8 : 18))

      for (const [i, item] of items.entries()) {
        const x = PAD + LABEL + GAP + (i % columns) * cell
        const top = y + Math.floor(i / columns) * cell
        const picture = pictures.get(item.id)
        ctx.fillStyle = '#e9e9ec'
        ctx.fillRect(x + 2, top + 2, cell - 4, cell - 4)
        if (picture) {
          const area = cell - 28
          const scale = Math.min((cell - 12) / picture.width, area / picture.height)
          const w = picture.width * scale
          const h = picture.height * scale
          ctx.drawImage(picture, x + (cell - w) / 2, top + 5 + (area - h) / 2, w, h)
        }
        ctx.fillStyle = '#17181c'
        ctx.font = `600 14px ${FONT}`
        ctx.fillText(fit(ctx, item.name, cell - 10), x + cell / 2, picture ? top + cell - 8 : top + cell / 2)
      }
      ctx.textAlign = 'left'
      y += height + GAP
    }

    ctx.fillStyle = '#9a9da6'
    ctx.font = `22px ${FONT}`
    const credit = [by && `Ranked by ${by}`, pages.length > 1 && `${number + 1} of ${pages.length}`].filter(Boolean).join('  ·  ')
    ctx.fillText(credit, PAD, HEIGHT - 18)

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('Could not create the image.')
    const base = t.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 50)
    files.push(new File([blob], `${base}-${number + 1}.png`, { type: 'image/png' }))
  }
  return files
}
