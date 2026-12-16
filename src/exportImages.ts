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
const FONT = "'Nunito Variable', system-ui, sans-serif"
const DISPLAY = "'Lilita One', system-ui, sans-serif"
const INK = '#2a1f3d'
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

/** A tier's name on as many lines as its words need. */
function labelLines(ctx: CanvasRenderingContext2D, label: string, width: number) {
  const lines: string[] = []
  for (const word of label.split(/\s+/)) {
    const last = lines.at(-1)
    if (last && ctx.measureText(`${last} ${word}`).width <= width) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  return lines.map((line) => fit(ctx, line, width))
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

  // The look's fonts, if the app has them; otherwise the system's.
  await Promise.all([`52px ${DISPLAY}`, `800 14px ${FONT}`].map((f) => document.fonts?.load(f).catch(() => undefined)))
  const { columns, cell, pages } = layout(ranked)
  const files: File[] = []
  for (const [number, parts] of pages.entries()) {
    const canvas = document.createElement('canvas')
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const ctx = canvas.getContext('2d')!
    // Paper cut-outs on a sky, like the app.
    const sky = ctx.createLinearGradient(0, 0, 0, HEIGHT)
    sky.addColorStop(0, '#8ed1fc')
    sky.addColorStop(1, '#f3e7cf')
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    ctx.lineJoin = 'round'
    ctx.font = `50px ${DISPLAY}`
    const title = fit(ctx, t.title, WIDTH - PAD * 2 - 10)
    ctx.lineWidth = 8
    ctx.strokeStyle = INK
    ctx.fillStyle = INK
    ctx.fillText(title, PAD + 4, 78)
    ctx.strokeText(title, PAD + 2, 72)
    ctx.fillStyle = '#ffcf3f'
    ctx.fillText(title, PAD + 2, 72)

    let y = HEADER
    for (const { tier, items, lines } of parts) {
      const height = lines * cell
      ctx.fillStyle = 'rgb(42 31 61 / 0.2)'
      ctx.beginPath()
      ctx.roundRect(PAD + 4, y + 5, WIDTH - PAD * 2, height, 16)
      ctx.fill()
      ctx.fillStyle = '#fffaf0'
      ctx.beginPath()
      ctx.roundRect(PAD, y, WIDTH - PAD * 2, height, 16)
      ctx.fill()
      ctx.fillStyle = tier.color
      ctx.beginPath()
      ctx.roundRect(PAD, y, LABEL, height, [16, 0, 0, 16])
      ctx.fill()
      ctx.lineWidth = 3
      ctx.strokeStyle = INK
      ctx.beginPath()
      ctx.roundRect(PAD, y, WIDTH - PAD * 2, height, 16)
      ctx.moveTo(PAD + LABEL, y)
      ctx.lineTo(PAD + LABEL, y + height)
      ctx.stroke()

      ctx.fillStyle = INK
      ctx.textAlign = 'center'
      const size = tier.label.length > 3 ? 26 : 56
      ctx.font = `${size}px ${DISPLAY}`
      const words = labelLines(ctx, tier.label, LABEL - 14).slice(0, Math.max(1, Math.floor(height / (size * 1.05))))
      words.forEach((line, i) => ctx.fillText(line, PAD + LABEL / 2, y + height / 2 + size * 0.36 + (i - (words.length - 1) / 2) * size * 1.05))

      for (const [i, item] of items.entries()) {
        const x = PAD + LABEL + GAP + (i % columns) * cell
        const top = y + Math.floor(i / columns) * cell
        const picture = pictures.get(item.id)
        ctx.fillStyle = '#fff'
        ctx.strokeStyle = INK
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.roundRect(x + 3, top + 3, cell - 6, cell - 6, 10)
        ctx.fill()
        ctx.stroke()
        if (picture) {
          const area = cell - 30
          const scale = Math.min((cell - 14) / picture.width, area / picture.height)
          const w = picture.width * scale
          const h = picture.height * scale
          ctx.drawImage(picture, x + (cell - w) / 2, top + 7 + (area - h) / 2, w, h)
        }
        ctx.fillStyle = INK
        ctx.font = `800 14px ${FONT}`
        ctx.fillText(fit(ctx, item.name, cell - 14), x + cell / 2, picture ? top + cell - 10 : top + cell / 2)
      }
      ctx.textAlign = 'left'
      y += height + GAP
    }

    ctx.fillStyle = '#6e6280'
    ctx.font = `700 22px ${FONT}`
    const credit = [by && `Ranked by ${by}`, pages.length > 1 && `${number + 1} of ${pages.length}`].filter(Boolean).join('  ·  ')
    ctx.fillText(credit, PAD, HEIGHT - 18)

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('Could not create the image.')
    const base = t.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 50)
    files.push(new File([blob], `${base}-${number + 1}.png`, { type: 'image/png' }))
  }
  return files
}
