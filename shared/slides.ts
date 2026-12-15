/** Anything that can sit on a board: the app's items and the lite app's items. */
export type Entry = { id: string; name: string; groups: string[] }

export type Slide<T extends Entry = Entry> = { label: string; items: T[] }

/**
 * Splits a list into slides that follow its groups. Big groups are divided evenly,
 * small neighbouring groups share a slide, and each item appears exactly once.
 */
export function makeSlides<T extends Entry>(items: T[], groups: string[], size: number): Slide<T>[] {
  const order = [...new Set([...groups, ...items.flatMap((i) => i.groups)])]
  const buckets = new Map<string, T[]>()
  for (const name of [...order, '']) buckets.set(name, [])
  for (const item of items) buckets.get(order.find((g) => item.groups.includes(g)) ?? '')!.push(item)

  const slides: (Slide<T> & { whole: boolean; names: string[] })[] = []
  for (const [name, list] of buckets) {
    if (!list.length) continue
    const parts = Math.ceil(list.length / size)
    const previous = slides.at(-1)
    if (parts === 1 && previous?.whole && previous.items.length + list.length <= size) {
      previous.items.push(...list)
      if (name) previous.names.push(name)
      const { names } = previous
      // A tab has to fit on a phone, so a run of groups is named by its ends.
      previous.label = names.length > 2 ? `${names[0]} … ${names.at(-1)}` : names.join(' + ')
      continue
    }
    for (let i = 0; i < parts; i++) {
      slides.push({
        label: parts > 1 ? `${name || 'Items'} (${i + 1}/${parts})` : name,
        items: list.slice(Math.round((i * list.length) / parts), Math.round(((i + 1) * list.length) / parts)),
        whole: parts === 1,
        names: name ? [name] : [],
      })
    }
  }
  return slides.map(({ label, items }) => ({ label, items }))
}
