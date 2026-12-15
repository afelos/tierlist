import { useCallback, useEffect, useRef, useState } from 'react'
import type { Rows } from '../shared/board.ts'
import type { Board } from '../shared/types.ts'
import { api, ApiError } from './api.ts'

/** Saves locally at once and to the server shortly after, so ranking works offline. */
export function useBoard(userId: string, templateId: string) {
  const key = `board:${userId}:${templateId}`
  const [board, setBoard] = useState<Board>(() => {
    try {
      return JSON.parse(localStorage.getItem(key)!) ?? { rows: {}, updatedAt: 0 }
    } catch {
      return { rows: {}, updatedAt: 0 }
    }
  })
  const latest = useRef(board)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const push = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
    api(`/templates/${templateId}/board`, latest.current, 'PUT').catch((error: ApiError) => {
      // Offline: the copy in localStorage is sent when the connection is back.
      if (error.status) console.error('Saving the ranking failed', error)
    })
  }, [templateId])

  const sync = useCallback(async () => {
    try {
      const remote = await api<Board>(`/templates/${templateId}/board`)
      if (remote.updatedAt > latest.current.updatedAt) {
        latest.current = remote
        setBoard(remote)
      } else if (latest.current.updatedAt > remote.updatedAt) push()
    } catch {
      // offline
    }
  }, [templateId, push])

  useEffect(() => {
    void sync()
    addEventListener('online', sync)
    return () => {
      removeEventListener('online', sync)
      if (timer.current) push()
    }
  }, [sync, push])

  const update = useCallback((change: (rows: Rows) => Rows) => {
    const next = { rows: change(latest.current.rows), updatedAt: Date.now() }
    latest.current = next
    setBoard(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // storage unavailable; the server copy still saves
    }
    clearTimeout(timer.current)
    timer.current = setTimeout(push, 500)
  }, [key, push])

  return [board.rows, update] as const
}
