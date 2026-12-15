import { useEffect, useState } from 'react'
import type { Me, Summary } from '../shared/types.ts'
import { api, forgetEverything } from './api.ts'

const EXAMPLES = ['Every enemy in the 3D home console Mario games', 'Every A24 horror movie', 'The most typical Dominican dishes']
const STATUS = { planning: 'Thinking…', confirm: 'Waiting for confirmation', building: 'Building…', error: "Didn't work" }

export function Home({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [prompt, setPrompt] = useState('')
  const [lists, setLists] = useState<Summary[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api<Summary[]>('/templates').then(setLists, (e) => setError(e.message))
  }, [])

  async function create(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const { id } = await api<{ id: string }>('/templates', { prompt })
      location.hash = `#/l/${id}`
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  async function logout() {
    await api('/logout', {}).catch(() => undefined)
    await forgetEverything()
    onLogout()
  }

  return (
    <main className="page stack">
      <header className="bar">
        <strong>Tier List Maker</strong>
        <span className="grow" />
        {me.admin && <a className="button quiet" href="#/friends">Friends</a>}
        <button className="quiet" onClick={logout}>Log out</button>
      </header>

      <form className="stack" onSubmit={create}>
        <h1>What are we ranking?</h1>
        <textarea
          rows={3}
          maxLength={1500}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Anything. Be as vague or as picky as you like."
          aria-label="What to rank"
        />
        <div className="chips">
          {EXAMPLES.map((example) => (
            <button type="button" className="chip" key={example} onClick={() => setPrompt(example)}>{example}</button>
          ))}
        </div>
        <button className="primary" disabled={!prompt.trim() || busy || !me.aiReady}>Make template</button>
        {!me.aiReady && <p className="notice">The AI isn't set up on the server yet. Existing lists still work.</p>}
        {error && <p className="error">{error}</p>}
      </form>

      <section className="stack">
        <h2>Everyone's lists</h2>
        {lists?.length === 0 && <p className="muted">No lists yet. The first one is yours.</p>}
        <div className="cards">
          {lists?.map((list) => (
            <a className="card" key={list.id} href={`#/l/${list.id}`}>
              <div className="covers">
                {list.covers.map((cover) => <img key={cover} src={`/img/${cover}`} alt="" loading="lazy" />)}
              </div>
              <strong>{list.title}</strong>
              <span className="muted">
                {list.status === 'ready' ? `${list.count} items` : STATUS[list.status]}, by {list.ownerName}
              </span>
            </a>
          ))}
        </div>
      </section>

      <p className="muted small">
        {me.name}, you've used ${me.spent.toFixed(2)} of your ${me.limit.toFixed(0)} in AI this month.
      </p>
    </main>
  )
}
