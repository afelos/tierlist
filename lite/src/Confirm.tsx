import { useState } from 'react'
import { confirm, plan, requestsFor } from './build.ts'
import type { LiteList } from './types.ts'

export function Confirm({ list }: { list: LiteList }) {
  const p = list.plan!
  const [included, setIncluded] = useState(() => new Set(p.groups.filter((g) => g.included).map((g) => g.id)))
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(p.questions.map((q) => [q.id, q.recommended])))
  const [note, setNote] = useState('')

  function toggle(id: string) {
    const next = new Set(included)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setIncluded(next)
  }

  const requests = requestsFor(p, [...included])

  return (
    <div className="page stack">
      <span className="muted">Did I get this right?</span>
      <h1>{p.title}</h1>
      <p>{p.understanding}</p>

      {p.groups.length > 1 && (
        <div className="options">
          {p.groups.map((group) => (
            <label key={group.id} className="option">
              <input type="checkbox" checked={included.has(group.id)} onChange={() => toggle(group.id)} />
              <span>
                {group.label}
                {group.note && <small className="muted">{group.note}</small>}
              </span>
            </label>
          ))}
        </div>
      )}

      {!!p.tiers?.length && (
        <p className="small">
          <strong>Tiers:</strong> {p.tiers.join(' · ')}
        </p>
      )}

      {p.questions.map((question) => (
        <div className="stack tight" key={question.id}>
          <strong>{question.question}</strong>
          <div className="chips">
            {question.options.map((option) => (
              <button
                key={option}
                className={`chip ${answers[question.id] === option ? 'on' : ''}`}
                aria-pressed={answers[question.id] === option}
                onClick={() => setAnswers({ ...answers, [question.id]: option })}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      ))}

      <textarea
        rows={2}
        maxLength={800}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Anything to add or correct? (optional)"
        aria-label="Anything to add or correct"
      />
      <div className="inline">
        <button className="primary grow" disabled={!included.size} onClick={() => confirm(list.id, { included: [...included], answers, note })}>
          Looks right, make it
        </button>
        <button disabled={!note.trim()} onClick={() => plan(list.id, note)}>Not what I meant</button>
      </div>
      <p className="muted small">
        Roughly {p.estimated_items} items, using about {requests} AI requests of the free daily limit.
      </p>
    </div>
  )
}
