import { useEffect, useRef, useState } from 'react'
import type { TemplateView } from '../shared/types.ts'
import { api } from './api.ts'
import { Dialog } from './Dialog.tsx'

type Props = {
  t: TemplateView
  draft: string
  onChange: (t: TemplateView) => void
  onClose: () => void
  onDelete?: () => void
}

export function FixPanel({ t, draft, onChange, onClose, onDelete }: Props) {
  const [text, setText] = useState(draft)
  const [error, setError] = useState('')
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // In braces: newer browsers return a promise from scrollIntoView, which React would take for a cleanup.
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [t.messages.length, t.job?.step])

  async function send(path: string, body: unknown) {
    try {
      onChange(await api<TemplateView>(`/templates/${t.id}/${path}`, body))
      setError('')
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (await send('fix', { request: text })) setText('')
  }

  return (
    <Dialog title="Fix this template" onClose={onClose}>
      <div className="messages">
        <p className="muted small">
          Say what's wrong: a missing item, a bad picture, two things that should be one, different tiers, fewer items per
          slide. Changes apply to everyone's copy.
        </p>
        {t.messages.map((message, i) => (
          <div key={i} className={`message ${message.role}`}>
            {message.by && <small>{message.by}</small>}
            {message.text}
          </div>
        ))}
        {t.job && <div className="message ai muted">{t.job.log.at(-1) ?? t.job.step}…</div>}
        <div ref={end} />
      </div>
      {error && <p className="error">{error}</p>}
      <form className="stack tight" onSubmit={submit}>
        <textarea
          rows={3}
          maxLength={1500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. The Goomba picture is wrong, and you're missing Boo"
          aria-label="What should be fixed"
          autoFocus
        />
        <div className="inline">
          <button className="primary grow" disabled={!text.trim() || !!t.job}>Fix it</button>
          <button type="button" disabled={!t.canUndo || !!t.job} onClick={() => send('undo', {})}>Undo last change</button>
          {onDelete && <button type="button" className="danger" onClick={onDelete}>Delete list</button>}
        </div>
      </form>
    </Dialog>
  )
}
