import { useCallback, useEffect, useState } from 'react'
import type { Item, Me, TemplateView } from '../shared/types.ts'
import { api } from './api.ts'
import { BoardView } from './BoardView.tsx'
import { Confirm } from './Confirm.tsx'
import { ExportDialog } from './ExportDialog.tsx'
import { FixPanel } from './FixPanel.tsx'
import { ItemSheet } from './ItemSheet.tsx'
import { useBoard } from './useBoard.ts'

export function TemplateScreen({ id, me }: { id: string; me: Me }) {
  const [t, setT] = useState<TemplateView>()
  const [error, setError] = useState('')
  const [fix, setFix] = useState<string>()
  const [exporting, setExporting] = useState(false)
  const [details, setDetails] = useState<string>()
  const [rows, updateRows] = useBoard(me.id, id)

  const load = useCallback(async () => {
    try {
      setT(await api<TemplateView>(`/templates/${id}`))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }, [id])

  useEffect(() => {
    void load()
    addEventListener('focus', load)
    return () => removeEventListener('focus', load)
  }, [load])

  const working = !!t?.job
  useEffect(() => {
    if (!working) return
    const timer = setInterval(load, 1500)
    return () => clearInterval(timer)
  }, [working, load])

  // Fetch every picture once, so slides you haven't opened yet also work offline.
  const imageList = t?.status === 'ready' ? t.items.flatMap((i) => i.image ?? []).join() : ''
  useEffect(() => {
    if (!imageList || !navigator.serviceWorker?.controller) return
    for (const image of imageList.split(',')) fetch(`/img/${image}`).catch(() => undefined)
  }, [imageList])

  async function act(path: string, body: unknown = {}, method?: string) {
    try {
      await api(`/templates/${id}${path}`, body, method)
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }

  async function remove() {
    if (confirm('Delete this list for everyone?') && (await act('', undefined, 'DELETE'))) location.hash = '#/'
  }

  const canEdit = !!t && (t.ownerId === me.id || me.admin)
  const detailItem = t?.items.find((i) => i.id === details)

  return (
    <div className="screen">
      <header className="bar">
        <a className="button quiet" href="#/" aria-label="Back to all lists">←</a>
        <strong className="title">{t?.title ?? 'Loading…'}</strong>
        {t?.status === 'ready' && (
          <>
            <button onClick={() => setFix('')}>Fix it</button>
            <button className="primary" onClick={() => setExporting(true)}>Share</button>
          </>
        )}
        {canEdit && t.status !== 'ready' && <button className="quiet" onClick={remove}>Delete</button>}
      </header>

      {error && <p className="error banner">{error}</p>}

      {t?.status === 'ready' && t.job && (
        <div className="banner working" role="status">
          <span className="grow">{t.job.step}…</span>
          <button className="quiet" onClick={() => act('/cancel')}>Stop</button>
        </div>
      )}

      {(t?.status === 'planning' || t?.status === 'building') && (
        <div className="page stack progress" role="status">
          <div className="spinner" />
          <h2>{t.job?.step ?? 'Working'}…</h2>
          {t.items.length > 0 && <p>{t.items.length} items found</p>}
          <ul className="muted small log">
            {t.job?.log.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
          <div className="preview">
            {t.items.filter((i) => i.image).slice(-30).map((i) => <img key={i.id} src={`/img/${i.image}`} alt={i.name} />)}
          </div>
          <button onClick={() => act('/cancel')}>Stop</button>
        </div>
      )}

      {t?.status === 'confirm' && <Confirm key={t.updatedAt} t={t} canEdit={canEdit} onChange={setT} />}

      {t?.status === 'error' && (
        <div className="page stack">
          <h2>That didn't work</h2>
          <p>{t.error}</p>
          {canEdit && (
            <button className="primary" onClick={async () => (await act('/replan')) && load()}>Try again</button>
          )}
        </div>
      )}

      {t?.status === 'ready' && (
        <BoardView t={t} rows={rows} update={updateRows} pictureOf={pictureOf} onDetails={(item) => setDetails(item.id)} />
      )}

      {t && detailItem && (
        <ItemSheet
          t={t}
          item={detailItem}
          onChange={setT}
          onClose={() => setDetails(undefined)}
          onAskAI={() => {
            setDetails(undefined)
            setFix(`About "${detailItem.name}": `)
          }}
        />
      )}

      {t && fix !== undefined && (
        <FixPanel key={fix} t={t} draft={fix} onChange={setT} onClose={() => setFix(undefined)} onDelete={canEdit ? remove : undefined} />
      )}
      {t && exporting && <ExportDialog t={t} rows={rows} by={me.name} pictureOf={pictureOf} onClose={() => setExporting(false)} />}
    </div>
  )
}

const pictureOf = (item: Item) => (item.image ? `/img/${item.image}` : undefined)
