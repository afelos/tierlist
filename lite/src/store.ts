import type { LiteList } from './types.ts'

// Everything lives on this device: lists and pictures in IndexedDB, small settings in localStorage.
const DB = 'tierlists'
let opening: Promise<IDBDatabase> | undefined

function db() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('lists', { keyPath: 'id' })
      request.result.createObjectStore('pics')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return opening
}

async function run<T>(store: 'lists' | 'pics', mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>) {
  const tx = (await db()).transaction(store, mode)
  const request = work(tx.objectStore(store))
  return new Promise<T>((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Saving failed. The phone may be out of space.'))
  })
}

type Listener = (list: LiteList) => void
const listeners = new Map<string, Set<Listener>>()

export function watch(id: string, listener: Listener) {
  if (!listeners.has(id)) listeners.set(id, new Set())
  listeners.get(id)!.add(listener)
  return () => void listeners.get(id)?.delete(listener)
}

export const getLists = () => run<LiteList[]>('lists', 'readonly', (s) => s.getAll())
export const getList = (id: string) => run<LiteList | undefined>('lists', 'readonly', (s) => s.get(id))

export async function saveList(list: LiteList) {
  const next = { ...list, updatedAt: Date.now() }
  await run('lists', 'readwrite', (s) => s.put(next))
  for (const listener of listeners.get(list.id) ?? []) listener(next)
  return next
}

export async function deleteList(id: string) {
  await run('lists', 'readwrite', (s) => s.delete(id))
  localStorage.removeItem(`board:${id}`)
  await cleanPictures()
}

export const getPic = (key: string) => run<Blob | undefined>('pics', 'readonly', (s) => s.get(key))
export const putPic = (key: string, blob: Blob) => run('pics', 'readwrite', (s) => s.put(blob, key))

/** Pictures can be shared between lists, so a picture goes only when no list uses it. */
async function cleanPictures() {
  const used = new Set((await getLists()).flatMap((l) => l.items.flatMap((i) => i.pic ?? [])))
  const keys = await run<IDBValidKey[]>('pics', 'readonly', (s) => s.getAllKeys())
  const unused = keys.filter((key) => !used.has(String(key)))
  if (unused.length) await run('pics', 'readwrite', (s) => {
    for (const key of unused.slice(1)) s.delete(key)
    return s.delete(unused[0]!)
  })
}

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12)

// Settings
export const settings = {
  get key() {
    return localStorage.getItem('gemini-key') ?? ''
  },
  set key(value: string) {
    if (value) localStorage.setItem('gemini-key', value)
    else localStorage.removeItem('gemini-key')
  },
  /** Chosen model, or '' to pick automatically. */
  get model() {
    return localStorage.getItem('gemini-model') ?? ''
  },
  set model(value: string) {
    localStorage.setItem('gemini-model', value)
  },
  get name() {
    return localStorage.getItem('my-name') ?? ''
  },
  set name(value: string) {
    localStorage.setItem('my-name', value)
  },
}

export type ModelUsage = { calls: number; tokens: number }
type Usage = { day: string; models: Record<string, ModelUsage> }

function readUsage(): Usage {
  const day = pacificDay()
  try {
    const stored = JSON.parse(localStorage.getItem('usage') ?? '{}') as Partial<Usage>
    if (stored.day === day && stored.models) return { day, models: stored.models }
  } catch {
    // start over
  }
  return { day, models: {} }
}

/** AI use today (Pacific time, when Google's daily limits reset), per model. */
export function usageToday() {
  const { models } = readUsage()
  const total = Object.values(models).reduce((sum, m) => ({ calls: sum.calls + m.calls, tokens: sum.tokens + m.tokens }), { calls: 0, tokens: 0 })
  return { models, ...total }
}

export function countCall(model: string, tokens: number) {
  const usage = readUsage()
  const m = (usage.models[model] ??= { calls: 0, tokens: 0 })
  m.calls += 1
  m.tokens += tokens
  localStorage.setItem('usage', JSON.stringify(usage))
}

/** A model's daily request limit, learned from Google's message when it ran out. Google doesn't publish them. */
export const knownLimit = (model: string) => Number(localStorage.getItem(`limit:${model}`)) || undefined
export const learnLimit = (model: string, limit: number) => localStorage.setItem(`limit:${model}`, String(limit))

export const pacificDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
