import { useState } from 'react'
import { availableModels, PREFERRED } from './gemini.ts'
import { settings, usage } from './store.ts'

export function Settings() {
  const [key, setKey] = useState(settings.key)
  const [show, setShow] = useState(false)
  const [model, setModel] = useState(settings.model)
  const [name, setName] = useState(settings.name)
  const [models, setModels] = useState<string[]>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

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
        <p className="muted small">AI requests today: {usage()}. Free limits reset at midnight Pacific time.</p>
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
