import { useCallback, useEffect, useRef, useState } from 'react'
import type { Rows } from '../../shared/board.ts'
import { jobOf, onJobs } from './build.ts'
import { getList, getPic, watch } from './store.ts'
import type { LiteItem, LiteList } from './types.ts'

/** Object URLs for the pictures saved on the phone, by key. Loads new ones as items change. */
export function usePictures(items: LiteItem[] | undefined) {
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map())
  const loaded = useRef(new Map<string, string>())
  const keys = (items ?? []).flatMap((i) => i.pic ?? []).join('|')

  useEffect(() => {
    let stale = false
    const missing = keys.split('|').filter((k) => k && !loaded.current.has(k))
    if (!missing.length) return
    void Promise.all(missing.map(async (key) => {
      const blob = await getPic(key)
      if (blob && !stale && !loaded.current.has(key)) loaded.current.set(key, URL.createObjectURL(blob))
    })).then(() => !stale && setUrls(new Map(loaded.current)))
    return () => {
      stale = true
    }
  }, [keys])

  useEffect(() => () => loaded.current.forEach((url) => URL.revokeObjectURL(url)), [])

  // A saved picture is shown only from the phone; falling back to the web copy while it loads would download it again.
  return useCallback((item: LiteItem) => (item.pic ? urls.get(item.pic) : item.src), [urls])
}

export function useList(id: string) {
  const [list, setList] = useState<LiteList | null>()
  useEffect(() => {
    let stale = false
    getList(id).then((l) => !stale && setList(l ?? null), () => !stale && setList(null))
    const stop = watch(id, setList)
    return () => {
      stale = true
      stop()
    }
  }, [id])
  return list
}

export function useJob(id: string) {
  const [, setTick] = useState(0)
  useEffect(() => onJobs(() => setTick((n) => n + 1)), [])
  const job = jobOf(id)
  return job ? { step: job.step, log: job.log } : undefined
}

/** One ranking per list, kept on this phone. */
export function useBoard(id: string) {
  const key = `board:${id}`
  const [rows, setRows] = useState<Rows>(() => {
    try {
      return JSON.parse(localStorage.getItem(key)!)?.rows ?? {}
    } catch {
      return {}
    }
  })
  const update = useCallback((change: (rows: Rows) => Rows) => {
    setRows((current) => {
      const next = change(current)
      try {
        localStorage.setItem(key, JSON.stringify({ rows: next, updatedAt: Date.now() }))
      } catch {
        // storage full; the ranking still works until the app closes
      }
      return next
    })
  }, [key])
  return [rows, update] as const
}
