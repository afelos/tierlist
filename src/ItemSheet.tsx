import { useState } from 'react'
import type { Item, TemplateView } from '../shared/types.ts'
import { api } from './api.ts'
import { Dialog } from './Dialog.tsx'

type Props = {
  t: TemplateView
  item: Item
  onChange: (t: TemplateView) => void
  onClose: () => void
  onAskAI: () => void
}

export function ItemSheet({ t, item, onChange, onClose, onAskAI }: Props) {
  const [name, setName] = useState(item.name)
  const [error, setError] = useState('')

  async function change(body: object) {
    try {
      onChange(await api<TemplateView>(`/templates/${t.id}/items/${item.id}`, body))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Dialog title={item.name} onClose={onClose}>
      <div className="stack">
        {item.image && <img className="large" src={`/img/${item.image}`} alt={item.name} />}
        {item.alts.length > 0 && <button onClick={() => change({ action: 'next_picture' })}>Try another picture</button>}

        <form className="inline" onSubmit={(e) => { e.preventDefault(); void change({ action: 'rename', name }) }}>
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-label="Name" />
          <button disabled={!name.trim() || name === item.name}>Rename</button>
        </form>

        {item.aka.length > 0 && (
          <div className="stack tight">
            <span className="muted small">Merged into this item. Split one off if it's a different thing.</span>
            {item.aka.map((alias) => (
              <div className="inline" key={alias}>
                <span className="grow">{alias}</span>
                <button onClick={() => change({ action: 'split', name: alias })}>Split</button>
              </div>
            ))}
          </div>
        )}

        <div className="inline">
          <button className="primary grow" onClick={onAskAI}>Ask AI to fix it</button>
          <button className="danger" onClick={() => change({ action: 'remove' })}>Remove</button>
        </div>

        {(item.link || item.source) && (
          <a className="muted small" href={item.link ?? item.source} target="_blank" rel="noreferrer">
            Source: {new URL((item.link ?? item.source)!).host}
          </a>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </Dialog>
  )
}
