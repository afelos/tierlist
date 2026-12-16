import { DEFAULT_TIERS, type Tier } from '../../shared/types.ts'
import type { Plan } from './types.ts'

/** A set of tier names from top to bottom, from a world with its own ranks. */
export type TierStyle = { id: string; name: string; labels: string[] }

export const STYLES: TierStyle[] = [
  { id: 'classic', name: 'Classic', labels: ['S', 'A', 'B', 'C', 'D', 'F'] },
  { id: 'glitz', name: 'Glitz Pit', labels: ['Champion', 'Main Event', 'Major League', 'Minor League', 'Rookie', 'Booed Off'] },
  { id: 'cradle', name: 'Cradle', labels: ['Monarch', 'Herald', 'Archlord', 'Underlord', 'Jade', 'Unsouled'] },
  { id: 'hades', name: 'Hades boons', labels: ['Legendary', 'Heroic', 'Epic', 'Rare', 'Common'] },
  { id: 'life', name: 'Fantasy Life', labels: ['Legend', 'Hero', 'Master', 'Expert', 'Apprentice', 'Novice'] },
  { id: 'stormlight', name: 'Stormlight', labels: ['Fifth Ideal', 'Fourth Ideal', 'Third Ideal', 'Second Ideal', 'First Ideal', 'Unsworn'] },
]

const CLASSIC = new Set(STYLES[0]!.labels)
const EXTRA_COLORS = ['#f783ac', '#63e6be', '#e599f7', '#ced4da', '#ffc078', '#a9e34b']
export const PALETTE = [...DEFAULT_TIERS.map((t) => t.color), ...EXTRA_COLORS]

/** The styles to offer for a list: the one the AI themed on its topic, then the fixed ones. */
export function stylesFor(plan?: Plan): TierStyle[] {
  const theme = plan?.tier_theme
  return theme?.tiers.length ? [{ id: 'topic', name: theme.name || 'This topic', labels: theme.tiers }, ...STYLES] : STYLES
}

/**
 * The labels a style gives a list. Rows the person asked for on top of the usual S to F ("Haven't played")
 * are kept at the bottom, whichever names the rest get.
 */
export function labelsOf(style: TierStyle, asked: string[] = []) {
  const extras = asked.includes('S') && asked.includes('A') ? asked.filter((l) => !CLASSIC.has(l)) : []
  return [...style.labels, ...extras.filter((l) => !style.labels.includes(l))].slice(0, 12)
}

/** Renames rows in place, top to bottom, so what is already ranked stays in its row; colors stay too. */
export function restyle(tiers: Tier[], labels: string[]): Tier[] {
  return labels.slice(0, 12).map((label, i) => {
    const old = tiers[i]
    return old ? { ...old, label } : { id: `t${Date.now().toString(36)}${i}`, label: label.slice(0, 24), color: PALETTE[i % PALETTE.length]! }
  })
}

/** The last style picked, offered first next time. */
export const lastStyle = {
  get: () => localStorage.getItem('tier-style') ?? 'classic',
  set: (id: string) => localStorage.setItem('tier-style', id),
}
