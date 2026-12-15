import { useEffect, useState } from 'react'
import { createList } from './build.ts'
import { usePictures } from './hooks.ts'
import { importShared, readFile } from './share.ts'
import { describeStats, todayLine } from './stats.ts'
import { getLists, settings } from './store.ts'
import type { LiteList } from './types.ts'

const EXAMPLES = ['Every A24 horror movie', 'All the Pixar movies', 'Every enemy in the 3D Mario games', 'Taylor Swift albums']
const STATUS = { planning: 'Thinking…', confirm: 'Waiting for you to confirm', building: 'Being made…', error: 'Stopped' }

export function Home() {
  const [prompt, setPrompt] = useState('')
  const [lists, setLists] = useState<LiteList[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pasted, setPasted] = useState('')
  const hasKey = !!settings.key

  useEffect(() => {
    getLists().then((all) => setLists(all.sort((a, b) => b.updatedAt - a.updatedAt)), (e) => setError(e.message))
  }, [])

  async function create(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      location.hash = `#/l/${await createList(prompt.trim())}`
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  async function open(file?: File) {
    if (!file) return
    try {
      location.hash = `#/l/${await importShared(await readFile(file))}`
    } catch (e) {
      setError((e as Error).message || "That file couldn't be opened.")
    }
  }

  return (
    <main className="page stack">
      <header className="bar">
        <strong>Tier Lists</strong>
        <span className="grow" />
        <a className="button quiet" href="#/settings">Settings</a>
      </header>

      <form className="stack" onSubmit={create}>
        <h1>What are we ranking?</h1>
        {!hasKey && (
          <p className="notice">
            To make new lists, add a free Gemini key in <a href="#/settings">Settings</a>. Lists people send you work without one.
          </p>
        )}
        <textarea
          rows={3}
          maxLength={1500}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Anything: movies, games, characters, albums, foods. Be as vague or as picky as you like."
          aria-label="What to rank"
        />
        <div className="chips">
          {EXAMPLES.map((example) => (
            <button type="button" className="chip" key={example} onClick={() => setPrompt(example)}>{example}</button>
          ))}
        </div>
        <button className="primary" disabled={!prompt.trim() || busy || !hasKey}>Make template</button>
        {hasKey && <p className="muted small">{todayLine()} Free limits reset at midnight Pacific time.</p>}
        {error && <p className="error">{error}</p>}
      </form>

      <section className="stack">
        <h2>Your lists</h2>
        {lists?.length === 0 && <p className="muted">No lists yet.</p>}
        <div className="cards">
          {lists?.map((list) => <Card key={list.id} list={list} />)}
        </div>
        <form className="inline" onSubmit={(e) => {
          e.preventDefault()
          // On iPhone, links open in Safari rather than the installed app, so they can be pasted here.
          const data = pasted.match(/#\/s\/([\w-]+)/)?.[1]
          if (data) location.hash = `#/s/${data}`
          else setError("That doesn't look like a tier list link.")
        }}>
          <input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="Paste a shared link" aria-label="Shared link" />
          <button disabled={!pasted.trim()}>Open</button>
        </form>
        <label className="button quiet file-button">
          Open a shared list file
          <input type="file" accept=".json,application/json" onChange={(e) => open(e.target.files?.[0])} />
        </label>
      </section>
    </main>
  )
}

function Card({ list }: { list: LiteList }) {
  const covers = list.items.filter((i) => i.pic || i.src).slice(0, 6)
  const pictureOf = usePictures(covers)
  return (
    <a className="card" href={`#/l/${list.id}`}>
      {covers.length > 0 && (
        <div className="covers">
          {covers.map((item) => <img key={item.id} src={pictureOf(item)} alt="" loading="lazy" referrerPolicy="no-referrer" />)}
        </div>
      )}
      <strong>{list.title}</strong>
      <span className="muted">
        {list.status === 'ready' ? `${list.items.length} items` : STATUS[list.status]}
        {list.from ? `, from ${list.from}` : ''}
      </span>
      {list.stats && list.status === 'ready' && <span className="muted small">{describeStats(list.stats)}</span>}
    </a>
  )
}
