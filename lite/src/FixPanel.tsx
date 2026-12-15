import { useEffect, useRef, useState } from 'react'
import { Dialog } from '../../src/Dialog.tsx'
import { fix, undo } from './build.ts'
import type { LiteList } from './types.ts'

type Props = { list: LiteList; busy: boolean; draft: string; onClose: () => void; onDelete: () => void }

export function FixPanel({ list, busy, draft, onClose, onDelete }: Props) {
  const [text, setText] = useState(draft)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => end.current?.scrollIntoView({ block: 'nearest' }), [list.messages.length, busy])

  function submit(event: React.FormEvent) {
    event.preventDefault()
    void fix(list.id, text.trim())
    setText('')
  }

  return (
    <Dialog title="Fix this template" onClose={onClose}>
      <div className="messages">
        <p className="muted small">
          Say what's wrong or what to change: a missing item, a wrong picture, two things that should be one, different
          tiers, fewer items per slide.
        </p>
        {list.messages.map((message, i) => (
          <div key={i} className={`message ${message.role}`}>{message.text}</div>
        ))}
        {busy && <div className="message ai muted">Working on it…</div>}
        <div ref={end} />
      </div>
      <form className="stack tight" onSubmit={submit}>
        <textarea
          rows={3}
          maxLength={1500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. You're missing Hereditary, and the Midsommar picture is wrong"
          aria-label="What should change"
          autoFocus
        />
        <div className="inline">
          <button className="primary grow" disabled={!text.trim() || busy}>Fix it</button>
          <button type="button" disabled={!list.history.length || busy} onClick={() => undo(list.id)}>Undo last change</button>
          <button type="button" className="danger" onClick={onDelete}>Delete list</button>
        </div>
      </form>
    </Dialog>
  )
}
