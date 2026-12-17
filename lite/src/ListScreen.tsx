import { useEffect, useRef, useState } from 'react'
import { BoardView } from '../../src/BoardView.tsx'
import { ExportDialog } from '../../src/ExportDialog.tsx'
import { build, finishEarly, finishPictures, plan, stop } from './build.ts'
import { Confirm } from './Confirm.tsx'
import { FixPanel } from './FixPanel.tsx'
import { Confetti, StarSpinner } from './Fun.tsx'
import { useBoard, useJob, useList, usePictures } from './hooks.ts'
import { ItemSheet } from './ItemSheet.tsx'
import { ShareDialog } from './ShareDialog.tsx'
import { TierEditor } from './TierEditor.tsx'
import { deleteList, settings } from './store.ts'

export function ListScreen({ id }: { id: string }) {
  const list = useList(id)
  const job = useJob(id)
  const pictureOf = usePictures(list?.items)
  const [rows, updateRows] = useBoard(id)
  const [fix, setFix] = useState<string>()
  const [sharing, setSharing] = useState<'menu' | 'ranking'>()
  const [details, setDetails] = useState<string>()
  const [editingTiers, setEditingTiers] = useState(false)
  const [celebrate, setCelebrate] = useState(false)
  // Confetti when a list being made here is done.
  // Picture finding resumes once per visit, so pressing Stop really stops it.
  const resumed = useRef(false)
  const was = useRef(list?.status)
  useEffect(() => {
    if (was.current === 'building' && list?.status === 'ready') {
      setCelebrate(true)
      resumed.current = true
    }
    was.current = list?.status
  }, [list?.status])
  // A list opened before its pictures were all found carries on finding them.
  const pending = list?.status === 'ready' && list.picturesPending && !job
  useEffect(() => {
    if (!pending || resumed.current) return
    resumed.current = true
    void finishPictures(id)
  }, [pending, id])

  if (list === null) {
    return (
      <div className="center stack">
        <p>This list isn't on this phone.</p>
        <a className="button" href="#/">All lists</a>
      </div>
    )
  }

  async function remove() {
    if (confirm('Delete this list?')) {
      stop(id)
      await deleteList(id)
      location.hash = '#/'
    }
  }

  const detailItem = list?.items.find((i) => i.id === details)
  const working = list && (list.status === 'planning' || list.status === 'building')

  return (
    <div className="screen">
      <header className="bar">
        <a className="button quiet" href="#/" aria-label="Back to all lists">←</a>
        <strong className="title">{list?.title ?? 'Loading…'}</strong>
        {list?.status === 'ready' && (
          <>
            <button onClick={() => setFix('')} disabled={!settings.key} title={settings.key ? undefined : 'Needs a Gemini key'}>Fix it</button>
            <button className="primary" onClick={() => setSharing('menu')}>Share</button>
          </>
        )}
        {list && list.status !== 'ready' && <button className="quiet" onClick={remove}>Delete</button>}
      </header>

      {list?.status === 'ready' && job && (
        <div className="banner working" role="status">
          <span className="grow">{job.step}…</span>
          <button className="quiet" onClick={() => stop(id)}>Stop</button>
        </div>
      )}

      {working && job && (
        <div className="page stack progress" role="status">
          <StarSpinner />
          <h2>{job.step}…</h2>
          {list.items.length > 0 && <p>{list.items.length} items so far</p>}
          <ul className="muted small log">
            {job.log.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
          <div className="preview">
            {list.items.filter((i) => i.pic || i.src).slice(-30).map((i) => (
              <img key={i.id} src={pictureOf(i)} alt={i.name} referrerPolicy="no-referrer" />
            ))}
          </div>
          <p className="muted small">Keep the app open until it's done. Bigger lists take a few minutes.</p>
          <button onClick={() => stop(id)}>Stop</button>
        </div>
      )}

      {working && !job && (
        <div className="page stack">
          <h2>This was interrupted</h2>
          <p>The app was closed before it finished. It can carry on from where it stopped.</p>
          <div className="inline">
            <button className="primary" onClick={() => (list.status === 'planning' ? plan(id) : build(id))}>Continue</button>
            {list.items.length > 0 && <button onClick={() => finishEarly(id)}>Use the {list.items.length} items found</button>}
          </div>
        </div>
      )}

      {list?.status === 'confirm' && !job && <Confirm key={list.updatedAt} list={list} />}

      {list?.status === 'error' && !job && (
        <div className="page stack">
          <h2>That didn't finish</h2>
          <p>{list.error}</p>
          <div className="inline">
            <button className="primary" onClick={() => (list.confirmation ? build(id) : plan(id))}>Try again</button>
            {list.items.length > 0 && <button onClick={() => finishEarly(id)}>Use the {list.items.length} items found</button>}
          </div>
        </div>
      )}

      {list?.status === 'ready' && (
        <BoardView
          t={list}
          rows={rows}
          update={updateRows}
          pictureOf={pictureOf}
          onDetails={(item) => setDetails(item.id)}
          onEditTiers={() => setEditingTiers(true)}
        />
      )}

      {list && detailItem && (
        <ItemSheet
          list={list}
          item={detailItem}
          pictureOf={pictureOf}
          onClose={() => setDetails(undefined)}
          onAskAI={settings.key ? () => {
            setDetails(undefined)
            setFix(`About "${detailItem.name}": `)
          } : undefined}
        />
      )}
      {list && fix !== undefined && (
        <FixPanel key={fix} list={list} busy={!!job} step={job?.step} draft={fix} onClose={() => setFix(undefined)} onDelete={remove} />
      )}
      {celebrate && <Confetti />}
      {list && editingTiers && <TierEditor list={list} onClose={() => setEditingTiers(false)} />}
      {list && sharing === 'menu' && <ShareDialog list={list} onRanking={() => setSharing('ranking')} onClose={() => setSharing(undefined)} />}
      {list && sharing === 'ranking' && (
        <ExportDialog t={list} rows={rows} by={settings.name} pictureOf={pictureOf} onClose={() => setSharing(undefined)} />
      )}
    </div>
  )
}
