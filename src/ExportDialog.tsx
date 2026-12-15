import { useEffect, useState } from 'react'
import { arrange, type Rows } from '../shared/board.ts'
import type { Entry } from '../shared/slides.ts'
import type { BoardList } from './BoardView.tsx'
import { Dialog } from './Dialog.tsx'
import { renderImages } from './exportImages.ts'

type Props<T extends Entry> = {
  t: BoardList<T> & { title: string }
  rows: Rows
  by: string
  pictureOf: (item: T) => string | undefined
  onClose: () => void
}

export function ExportDialog<T extends Entry>({ t, rows, by, pictureOf, onClose }: Props<T>) {
  const [images, setImages] = useState<{ file: File; url: string }[]>()
  const [error, setError] = useState('')
  const { unranked } = arrange(rows, t.tiers, t.items)

  useEffect(() => {
    let urls: string[] = []
    let stale = false
    renderImages(t, rows, by, pictureOf).then((files) => {
      if (stale) return
      urls = files.map((file) => URL.createObjectURL(file))
      setImages(files.map((file, i) => ({ file, url: urls[i]! })))
    }, (e) => setError(e.message))
    return () => {
      stale = true
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [t, rows, by, pictureOf])

  const files = images?.map((i) => i.file)
  const shareable = !!files && navigator.canShare?.({ files })

  return (
    <Dialog title="Share your ranking" onClose={onClose}>
      <div className="stack">
        {unranked.length > 0 && <p className="muted small">{unranked.length} unranked items are left out.</p>}
        {!images && !error && <p>Drawing…</p>}
        {shareable && (
          <button className="primary" onClick={() => navigator.share({ files }).catch(() => undefined)}>
            Share {files.length > 1 ? `${files.length} images` : 'image'}
          </button>
        )}
        <div className="exports">
          {images?.map(({ file, url }) => (
            <a key={url} href={url} download={file.name} className="stack tight">
              <img src={url} alt={file.name} />
              <span className="small">Download</span>
            </a>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    </Dialog>
  )
}
