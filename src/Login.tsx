import { useState } from 'react'
import { api } from './api.ts'

export function Login({ initialError, onDone }: { initialError: string; onDone: () => void }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState(initialError)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    try {
      await api('/login', { code: value.trim().split('#invite=').at(-1) })
      onDone()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <main className="center">
      <form className="login stack" onSubmit={submit}>
        <img src="/icon-192.png" alt="" width="96" height="96" />
        <h1>Tier List Maker</h1>
        <p className="muted">
          This is a private app. Paste your invite link to get in. If you just added it to your home screen, paste the
          same link again here.
        </p>
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="Invite link or code" aria-label="Invite link or code" />
        <button className="primary" disabled={!value.trim()}>Come in</button>
        {error && <p className="error">{error}</p>}
      </form>
    </main>
  )
}
