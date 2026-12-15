import { useEffect, useState } from 'react'
import { availableModels, PREFERRED } from './gemini.ts'
import { tokens } from './stats.ts'
import { knownLimit, resetTime, settings, usageToday } from './store.ts'

export function Settings() {
  const [key, setKey] = useState(settings.key)
  const [show, setShow] = useState(false)
  const [model, setModel] = useState(settings.model)
  const [name, setName] = useState(settings.name)
  const [models, setModels] = useState<string[]>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [storage, setStorage] = useState<{ usage?: number; quota?: number }>()
  const today = usageToday()

  useEffect(() => {
    navigator.storage?.estimate?.().then(setStorage, () => undefined)
  }, [])

  async function test(event: React.FormEvent) {
    event.preventDefault()
    settings.key = key.trim()
    sessionStorage.removeItem('models')
    setError('')
    setStatus('Checking…')
    try {
      const found = await availableModels()
      setModels(found)
      setStatus(found.length ? `Key works. Using ${model || found[0]}.` : '')
      if (!found.length) setError("The key works, but it can't use any free Gemini model.")
    } catch (e) {
      setStatus('')
      setError((e as Error).message)
    }
  }

  function chooseModel(value: string) {
    settings.model = value
    setModel(value)
  }

  return (
    <main className="page stack">
      <header className="bar">
        <a className="button quiet" href="#/" aria-label="Back">←</a>
        <strong className="title">Settings</strong>
      </header>

      <form className="stack" onSubmit={test}>
        <h2>Gemini key</h2>
        <p className="muted small">
          The AI is Google's Gemini on its free plan. Get a key at{' '}
          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>{' '}
          (sign in, then "Create API key") and paste it here. It stays on this phone and is only sent to Google.
          Don't turn on billing for that Google account; then it can never cost money.
        </p>
        <div className="inline">
          <input
            type={show ? 'text' : 'password'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Paste the key"
            autoComplete="off"
            spellCheck={false}
            aria-label="Gemini key"
          />
          <button type="button" className="quiet" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
        </div>
        <button className="primary" disabled={!key.trim()}>Save and test</button>
        {status && <p>{status}</p>}
        {error && <p className="error">{error}</p>}
      </form>

      <section className="stack tight">
        <h2>Model</h2>
        <select value={model} onChange={(e) => chooseModel(e.target.value)} aria-label="Model">
          <option value="">Automatic (switches when a free daily limit runs out)</option>
          {[...new Set([...(models ?? []), ...PREFERRED, ...(model ? [model] : [])])].map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </section>

      <section className="stack tight">
        <h2>AI used today</h2>
        {today.calls ? (
          <table className="usage-table">
            <thead><tr><th>Model</th><th>Requests</th><th>Tokens</th><th>Daily limit</th></tr></thead>
            <tbody>
              {Object.entries(today.models).map(([m, use]) => (
                <tr key={m}><td>{m}</td><td>{use.calls}</td><td>{tokens(use.tokens)}</td><td>{knownLimit(m) ?? '?'}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted small">None yet today.</p>}
        <p className="muted small">
          Google doesn't publish the free limits. The app learns a model's daily limit the first time it runs out, and
          then switches to the next model. Exact numbers are on{' '}
          <a href="https://aistudio.google.com/rate-limit" target="_blank" rel="noreferrer">Google's usage page</a>{' '}
          (signed in with the same account). Daily limits reset at midnight Pacific time, which is {resetTime().label} here.
          The app also keeps to 5 requests a minute, the free plan's limit, by waiting rather than being refused.
        </p>
      </section>

      <section className="stack tight">
        <h2>Storage</h2>
        <p className="muted small">
          {storage?.usage !== undefined
            ? `Lists and pictures use ${(storage.usage / 1e6).toFixed(1)} MB on this device${storage.quota ? `, of about ${(storage.quota / 1e9).toFixed(0)} GB the browser allows` : ''}. A list of 200 items with pictures is about 3 MB.`
            : 'Lists and pictures are saved on this device.'}
        </p>
      </section>

      <section className="stack tight">
        <h2>Your name</h2>
        <input
          value={name}
          maxLength={40}
          onChange={(e) => {
            setName(e.target.value)
            settings.name = e.target.value.trim()
          }}
          placeholder="Shown on rankings and lists you share"
          aria-label="Your name"
        />
      </section>

      <p className="muted small">
        Lists, rankings and pictures are saved on this phone only. Things typed into the AI go to Google, which may use
        free-plan requests to improve its products, so don't type anything private.
      </p>
    </main>
  )
}
