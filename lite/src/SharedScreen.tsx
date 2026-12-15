import { useEffect, useState } from 'react'
import { fetchShared } from './build.ts'
import { importShared, preview, readLink } from './share.ts'

export function SharedScreen({ data }: { data: string }) {
  const [shared, setShared] = useState<Awaited<ReturnType<typeof readLink>>>()
  const [error, setError] = useState('')

  useEffect(() => {
    readLink(data).then(setShared, () => setError("This link is broken or incomplete. Ask for it again."))
  }, [data])

  async function save() {
    const id = await importShared(shared!)
    void fetchShared(id)
    // Replace the long link in history with the saved list.
    location.replace(`#/l/${id}`)
  }

  const info = shared && preview(shared)

  return (
    <main className="page stack">
      <header className="bar">
        <a className="button quiet" href="#/" aria-label="Back">←</a>
        <strong className="title">Shared list</strong>
      </header>
      {error && <p className="error">{error}</p>}
      {!info && !error && <p className="muted">Opening…</p>}
      {info && (
        <>
          <h1>{info.title}</h1>
          <p className="muted">{info.count} items{info.from ? `, shared by ${info.from}` : ''}</p>
          <div className="covers">
            {info.covers.map((src) => <img key={src} src={src} alt="" referrerPolicy="no-referrer" />)}
          </div>
          <button className="primary" onClick={save}>Save and start ranking</button>
        </>
      )}
    </main>
  )
}
