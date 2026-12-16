import { within } from './signals.ts'
import { words } from './wiki.ts'

// Official artwork for Pokémon and their forms, from PokeAPI. Bulbapedia turns browsers' requests away, and this
// covers every form (Megas, Gigantamax, regional forms) in one style, with one request for the whole Pokédex.

const LIST = 'https://pokeapi.co/api/v2/pokemon?limit=5000'
const art = (id: number) => `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${id}.png`
const CACHE = 'pokeapi:list'
const WEEK = 7 * 24 * 3600_000

/** Whether a list is about Pokémon, from what was asked and where the AI looked. */
export const aboutPokemon = (text: string) => /pok[eé]mon|bulbapedia|serebii|pokemondb|pokeapi/i.test(text)

/** Words that name the same form differently: "Alolan" in names is "alola" in PokeAPI. */
const SAME: Record<string, string> = { alolan: 'alola', galarian: 'galar', hisuian: 'hisui', paldean: 'paldea', gigantamax: 'gmax' }
/** Words that only say what kind of variant it is, used by some names and not others. */
const FILLER = new Set(['form', 'forme', 'style', 'mode', 'breed', 'pokemon', 'the', 'of'])

export function tokens(name: string) {
  // "Farfetch'd" is farfetchd and "Mr. Mime" is mr-mime; "Nidoran♀" is nidoran-f.
  const plain = name.replace(/['’.]/g, '').replace(/♀/g, ' f').replace(/♂/g, ' m')
  return words(plain).map((w) => SAME[w] ?? w).filter((w) => !FILLER.has(w))
}

type Entry = { slug: string[]; id: number }

let index: Promise<Entry[] | undefined> | undefined

async function load(signal?: AbortSignal): Promise<Entry[] | undefined> {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE) ?? 'null')
    if (cached && Date.now() - cached.at < WEEK) return cached.entries
  } catch {
    // fetch it again
  }
  try {
    const response = await fetch(LIST, { signal: within(20_000, signal), referrerPolicy: 'no-referrer' })
    if (!response.ok) return undefined
    const data = await response.json()
    const entries: Entry[] = (data.results ?? []).flatMap((r: any) => {
      const id = Number(String(r.url).match(/\/(\d+)\/?$/)?.[1])
      return id ? [{ slug: words(String(r.name).replace(/-/g, ' ')).filter((w) => !FILLER.has(w)), id }] : []
    })
    try {
      localStorage.setItem(CACHE, JSON.stringify({ at: Date.now(), entries }))
    } catch {
      // storage full; fetched again next time
    }
    return entries
  } catch {
    if (signal?.aborted) throw signal.reason
    return undefined
  }
}

/** The PokeAPI entry for a name: the same words in any order, or else the species' default form ("Giratina" is giratina-altered). */
export function match(entries: Entry[], name: string) {
  const own = tokens(name)
  if (!own.length) return undefined
  const same = (e: Entry) => e.slug.length === own.length && own.every((w) => e.slug.includes(w))
  const exact = entries.find(same)
  if (exact) return exact
  // Default forms have ids below 10000 and start with the species name.
  return entries
    .filter((e) => e.id < 10000 && e.slug.length > own.length && own.every((w, i) => e.slug[i] === w))
    .sort((a, b) => a.slug.length - b.slug.length)[0]
}

/** Official artwork by item name, for the names that are Pokémon. */
export async function pokemonPictures(names: string[], signal?: AbortSignal) {
  index ??= load(signal).then((entries) => {
    if (!entries) index = undefined
    return entries
  })
  const entries = await index
  const found = new Map<string, string>()
  if (!entries) return found
  for (const name of names) {
    const entry = match(entries, name)
    if (entry) found.set(name, art(entry.id))
  }
  return found
}
