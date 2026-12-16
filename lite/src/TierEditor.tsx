import { useState } from 'react'
import { DEFAULT_TIERS, type Tier } from '../../shared/types.ts'
import { Dialog } from '../../src/Dialog.tsx'
import { setTiers } from './build.ts'
import { restyle, stylesFor } from './tierStyles.ts'
import type { LiteList } from './types.ts'

const NEW_COLORS = ['#f783ac', '#63e6be', '#e599f7', '#ced4da', '#ffc078', '#a9e34b', ...DEFAULT_TIERS.map((t) => t.color)]

export function TierEditor({ list, onClose }: { list: LiteList; onClose: () => void }) {
  const [tiers, setLocal] = useState<Tier[]>(list.tiers)

  const change = (i: number, patch: Partial<Tier>) => setLocal(tiers.map((t, n) => (n === i ? { ...t, ...patch } : t)))
  function moveTier(i: number, by: number) {
    const next = [...tiers]
    const [tier] = next.splice(i, 1)
    next.splice(i + by, 0, tier!)
    setLocal(next)
  }
  function add() {
    const id = `t${Date.now().toString(36)}`
    setLocal([...tiers, { id, label: 'New', color: NEW_COLORS[tiers.length % NEW_COLORS.length]! }])
  }
  async function save() {
    await setTiers(list.id, tiers.map((t) => ({ ...t, label: t.label.trim() || '?' })))
    onClose()
  }

  return (
    <Dialog title="Tiers" onClose={onClose}>
      <div className="stack">
        <div className="stack tight">
          {tiers.map((tier, i) => (
            <div className="tier-edit" key={tier.id}>
              <input type="color" value={tier.color} onChange={(e) => change(i, { color: e.target.value })} aria-label={`Color of ${tier.label}`} />
              <input value={tier.label} maxLength={24} onChange={(e) => change(i, { label: e.target.value })} aria-label="Tier name" />
              <button className="quiet" disabled={i === 0} onClick={() => moveTier(i, -1)} aria-label="Move up">↑</button>
              <button className="quiet" disabled={i === tiers.length - 1} onClick={() => moveTier(i, 1)} aria-label="Move down">↓</button>
              <button className="danger" disabled={tiers.length === 1} onClick={() => setLocal(tiers.filter((_, n) => n !== i))} aria-label={`Delete ${tier.label}`}>✕</button>
            </div>
          ))}
        </div>
        <div className="inline">
          <button disabled={tiers.length >= 12} onClick={add}>Add a tier</button>
        </div>
        <div className="stack tight">
          <span className="muted small">Rename them all, keeping what's ranked in each row:</span>
          <div className="chips">
            {stylesFor(list.plan).map((style) => (
              <button key={style.id} className="chip" onClick={() => setLocal(restyle(tiers, style.labels))}>
                {style.id === 'topic' ? `★ ${style.name}` : style.name}
              </button>
            ))}
          </div>
        </div>
        <p className="muted small">Things ranked in a deleted tier go back to the unranked tray. Undo is in "Fix it".</p>
        <button className="primary" onClick={save}>Save tiers</button>
      </div>
    </Dialog>
  )
}
