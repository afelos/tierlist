import {
  DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, rectIntersection,
  useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent,
} from '@dnd-kit/core'
import { useMemo, useState, type ReactNode } from 'react'
import { arrange, move, type Rows } from '../shared/board.ts'
import { makeSlides, type Entry } from '../shared/slides.ts'
import type { Tier } from '../shared/types.ts'

const TRAY = 'tray'
const EVERYTHING = -1

// An item under the pointer is a more precise target than the row behind it.
const collision: CollisionDetection = (args) => {
  const inside = pointerWithin(args)
  const hits = inside.length ? inside : rectIntersection(args)
  const item = hits.find((hit) => String(hit.id).startsWith('item:'))
  return item ? [item] : hits.slice(0, 1)
}

/** What a board needs from a list. Both apps' lists fit this. */
export type BoardList<T extends Entry> = { items: T[]; groups: string[]; tiers: Tier[]; slideSize: number }

type Props<T extends Entry> = {
  t: BoardList<T>
  rows: Rows
  update: (change: (rows: Rows) => Rows) => void
  /** URL of the item's picture, if it has one. */
  pictureOf: (item: T) => string | undefined
  onDetails: (item: T) => void
  /** Opens a tier editor, if the app has one. */
  onEditTiers?: () => void
}

export function BoardView<T extends Entry>({ t, rows, update, pictureOf, onDetails, onEditTiers }: Props<T>) {
  const slides = useMemo(() => makeSlides(t.items, t.groups, t.slideSize), [t.items, t.groups, t.slideSize])
  const [chosen, setChosen] = useState(0)
  const [selected, setSelected] = useState<string>()
  const [dragged, setDragged] = useState<T>()

  const index = chosen === EVERYTHING ? EVERYTHING : Math.min(chosen, slides.length - 1)
  const visible = index === EVERYTHING ? t.items : (slides[index]?.items ?? [])
  const visibleIds = new Set(visible.map((i) => i.id))
  const { ranked, placed } = arrange(rows, t.tiers, t.items)
  const unranked = visible.filter((i) => !placed.has(i.id))
  const current = visible.find((i) => i.id === selected)

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 170, tolerance: 8 } }),
  )

  function go(next: number) {
    setChosen(next)
    setSelected(undefined)
  }

  function place(item: T, tier: Tier | null) {
    update((r) => move(r, item.id, tier?.id ?? null))
    // Tapping through the tray is the one-at-a-time mode, so move on to the next one.
    const at = unranked.indexOf(item)
    setSelected(tier && at >= 0 ? (unranked[at + 1] ?? unranked.find((i) => i !== item))?.id : undefined)
  }

  function skip(item: T) {
    const at = unranked.indexOf(item)
    setSelected((unranked[at + 1] ?? unranked[0])?.id)
  }

  function drop({ active, over }: DragEndEvent) {
    setDragged(undefined)
    if (!over) return
    const id = String(active.id)
    const target = String(over.id)
    if (target === TRAY) update((r) => move(r, id, null))
    else if (target.startsWith('tier:')) update((r) => move(r, id, target.slice(5)))
    else {
      const before = target.slice(5)
      const row = ranked.find((r) => r.items.some((i) => i.id === before))
      update((r) => move(r, id, row?.tier.id ?? null, row ? before : undefined))
    }
    setSelected(undefined)
  }

  const tile = (item: T) => (
    <Tile key={item.id} item={item} picture={pictureOf(item)} selected={item.id === selected} onClick={() => setSelected(item.id === selected ? undefined : item.id)} />
  )

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={({ active }) => setDragged(t.items.find((i) => i.id === active.id))}
      onDragEnd={drop}
      onDragCancel={() => setDragged(undefined)}
    >
      <nav className="slides" aria-label="Slides">
        {slides.map((slide, i) => {
          const done = slide.items.filter((item) => placed.has(item.id)).length
          return (
            <button key={`${i}:${slide.label}`} className={`slide ${i === index ? 'on' : ''}`} aria-current={i === index} onClick={() => go(i)}>
              <span>{slide.label || `Slide ${i + 1}`}</span>
              <small>{done === slide.items.length ? '✓ done' : `${done}/${slide.items.length}`}</small>
            </button>
          )
        })}
        {slides.length > 1 && (
          <button className={`slide ${index === EVERYTHING ? 'on' : ''}`} onClick={() => go(EVERYTHING)}>
            <span>Everything</span>
            <small>{placed.size}/{t.items.length}</small>
          </button>
        )}
      </nav>

      <div className="board">
        {ranked.map(({ tier, items }) => (
          <Row key={tier.id} tier={tier} onPick={current ? () => place(current, tier) : onEditTiers}>
            {items.filter((i) => visibleIds.has(i.id)).map(tile)}
          </Row>
        ))}
      </div>

      <Tray>
        {current ? (
          <div className="picker">
            <div className="picked">
              {pictureOf(current) && <img src={pictureOf(current)} alt="" referrerPolicy="no-referrer" />}
              <span className="picked-name">
                <strong>{current.name}</strong>
                <small className="muted">{current.groups.join(', ')}</small>
              </span>
              {placed.has(current.id) ? (
                <button className="quiet" onClick={() => place(current, null)}>Unrank</button>
              ) : (
                unranked.length > 1 && <button className="quiet" onClick={() => skip(current)}>Skip</button>
              )}
              <button className="quiet" onClick={() => onDetails(current)}>Edit</button>
              <button onClick={() => setSelected(undefined)}>Done</button>
            </div>
            <div className="tier-buttons">
              {t.tiers.map((tier) => (
                <button key={tier.id} style={{ background: tier.color }} onClick={() => place(current, tier)}>{tier.label}</button>
              ))}
            </div>
          </div>
        ) : (
          <div className="tray-head">
            {unranked.length ? (
              <>
                <span className="muted small grow">{unranked.length} left. Drag, or tap one.</span>
                {onEditTiers && <button className="quiet" onClick={onEditTiers}>Tiers</button>}
                <button onClick={() => setSelected(unranked[0]!.id)}>One by one</button>
              </>
            ) : (
              <>
                <span className="grow">All ranked here.</span>
                {onEditTiers && <button className="quiet" onClick={onEditTiers}>Tiers</button>}
                {index >= 0 && index + 1 < slides.length && (
                  <button className="primary" onClick={() => go(index + 1)}>Next slide</button>
                )}
              </>
            )}
          </div>
        )}
        <div className="tray-items">{unranked.map(tile)}</div>
      </Tray>

      <DragOverlay dropAnimation={null}>
        {dragged && <div className="tile lifted"><Face item={dragged} picture={pictureOf(dragged)} /></div>}
      </DragOverlay>
    </DndContext>
  )
}

function Row({ tier, onPick, children }: { tier: Tier; onPick?: () => void; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `tier:${tier.id}` })
  return (
    <div ref={setNodeRef} className={`row ${isOver ? 'over' : ''}`} data-tier={tier.id}>
      <button className={`tier-label ${labelSize(tier.label)}`} style={{ background: tier.color }} onClick={onPick}>{tier.label}</button>
      <div className="row-items">{children}</div>
    </div>
  )
}

function labelSize(label: string) {
  const longest = Math.max(...label.split(/\s+/).map((word) => word.length))
  return longest > 6 ? 'tiny' : longest > 2 ? 'word' : ''
}

function Tray({ children }: { children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: TRAY })
  return <div ref={setNodeRef} className={`tray ${isOver ? 'over' : ''}`}>{children}</div>
}

function Tile({ item, picture, selected, onClick }: { item: Entry; picture?: string; selected: boolean; onClick: () => void }) {
  const drag = useDraggable({ id: item.id })
  const target = useDroppable({ id: `item:${item.id}`, disabled: drag.isDragging })
  return (
    <button
      ref={(node) => {
        drag.setNodeRef(node)
        target.setNodeRef(node)
      }}
      className={`tile ${selected ? 'selected' : ''} ${drag.isDragging ? 'ghost' : ''} ${target.isOver ? 'before' : ''}`}
      title={item.name}
      {...drag.attributes}
      {...drag.listeners}
      onClick={onClick}
    >
      <Face item={item} picture={picture} />
    </button>
  )
}

function Face({ item, picture }: { item: Entry; picture?: string }) {
  if (!picture) return <span className="no-picture">{item.name}</span>
  return (
    <>
      <img src={picture} alt="" draggable={false} referrerPolicy="no-referrer" />
      <span className="caption">{item.name}</span>
    </>
  )
}
