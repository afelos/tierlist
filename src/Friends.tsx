import { useCallback, useEffect, useState } from 'react'
import type { Friend } from '../shared/types.ts'
import { api } from './api.ts'

type Data = { friends: Friend[]; spent: number; limit: number }

export function Friends() {
  const [data, setData] = useState<Data>()
  const [name, setName] = useState('')
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    api<Data>('/friends').then(setData, (e) => setError(e.message))
  }, [])
  useEffect(load, [load])

  async function invite(event: React.FormEvent) {
    event.preventDefault()
    try {
      setLink((await api<{ link: string }>('/friends', { name })).link)
      setName('')
      setCopied(false)
      load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  function update(friend: Friend, change: { limit?: number; revoke?: boolean }) {
    api(`/friends/${friend.id}`, change).then(load, (e) => setError(e.message))
  }

  return (
    <main className="page stack">
      <header className="bar">
        <a className="button quiet" href="#/" aria-label="Back">←</a>
        <strong>Friends</strong>
      </header>

      {data && <p className="muted">${data.spent.toFixed(2)} of ${data.limit.toFixed(0)} used by everyone this month.</p>}

      <form className="inline" onSubmit={invite}>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Friend's name" aria-label="Friend's name" />
        <button className="primary" disabled={!name.trim()}>Invite</button>
      </form>

      {link && (
        <div className="notice stack">
          <span>Send them this link. It's personal and is only shown once.</span>
          <code className="link">{link}</code>
          <button onClick={() => navigator.clipboard?.writeText(link).then(() => setCopied(true))}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}

      {data?.friends.map((friend) => (
        <div className="friend" key={friend.id}>
          <div className="grow">
            <strong>{friend.name}</strong>
            <div className="muted small">
              {friend.revoked ? 'Access removed' : `$${friend.spent.toFixed(2)} used this month`}
            </div>
          </div>
          {!friend.revoked && (
            <label className="small">
              Limit ${' '}
              <input
                className="amount"
                type="number"
                min="0"
                defaultValue={friend.limit}
                onBlur={(e) => Number(e.target.value) !== friend.limit && update(friend, { limit: Number(e.target.value) })}
              />
            </label>
          )}
          {!friend.admin && !friend.revoked && (
            <button className="danger" onClick={() => confirm(`Remove ${friend.name}'s access?`) && update(friend, { revoke: true })}>
              Remove
            </button>
          )}
        </div>
      ))}
      {error && <p className="error">{error}</p>}
    </main>
  )
}
