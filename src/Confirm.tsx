import { useState } from 'react'
import type { TemplateView } from '../shared/types.ts'
import { api } from './api.ts'

export function Confirm({ t, canEdit, onChange }: { t: TemplateView; canEdit: boolean; onChange: (t: TemplateView) => void }) {
  const plan = t.plan!
  const [included, setIncluded] = useState(() => new Set(plan.groups.filter((g) => g.included).map((g) => g.id)))
  const [answers, setAnswers] = useState<Record<string, string>>(
    () => Object.fromEntries(plan.questions.map((q) => [q.id, q.recommended])),
  )
  const [note, setNote] = useState('')
  const [error, setError] = useState('')

  function toggle(id: string) {
    const next = new Set(included)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setIncluded(next)
  }

  async function send(action: 'confirm' | 'replan') {
    const body = action === 'confirm' ? { included: [...included], answers, note } : { note }
    try {
      onChange(await api<TemplateView>(`/templates/${t.id}/${action}`, body))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="page stack">
      <span className="muted">Did I get this right?</span>
      <h1>{plan.title}</h1>
      <p>{plan.understanding}</p>

      <fieldset disabled={!canEdit} className="stack">
        {plan.groups.length > 0 && (
          <div className="options">
            {plan.groups.map((group) => (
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

        {plan.questions.map((question) => (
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
          <button className="primary grow" disabled={plan.groups.length > 0 && !included.size} onClick={() => send('confirm')}>
            Looks right, build it
          </button>
          <button disabled={!note.trim()} onClick={() => send('replan')}>Not what I meant</button>
        </div>
      </fieldset>

      <p className="muted small">
        {canEdit
          ? `Roughly ${plan.estimated_items} items. Building takes a few minutes, and you can leave and come back.`
          : `Waiting for ${t.ownerName} to confirm.`}
      </p>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
