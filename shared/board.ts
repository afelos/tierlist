import type { Entry } from './slides.ts'
import type { Tier } from './types.ts'

export type Rows = Record<string, string[]>

/** Moves an item to a tier (or back to unranked with null), before another item if given. */
export function move(rows: Rows, id: string, tier: string | null, before?: string): Rows {
  if (id === before) return rows
  const next: Rows = {}
  for (const [key, ids] of Object.entries(rows)) next[key] = ids.filter((x) => x !== id)
  if (tier) {
    const list = [...(next[tier] ?? [])]
    const at = before ? list.indexOf(before) : -1
    list.splice(at < 0 ? list.length : at, 0, id)
    next[tier] = list
  }
  return next
}

/** A stored board can mention removed items or tiers. Those are ignored, not deleted, so undo restores them. */
export function arrange<T extends Entry>(rows: Rows, tiers: Tier[], items: T[]) {
  const byId = new Map(items.map((item) => [item.id, item]))
  const placed = new Set<string>()
  const ranked = tiers.map((tier) => ({
    tier,
    items: (rows[tier.id] ?? []).flatMap((id) => {
      const item = byId.get(id)
      if (!item || placed.has(id)) return []
      placed.add(id)
      return [item]
    }),
  }))
  return { ranked, unranked: items.filter((item) => !placed.has(item.id)), placed }
}
