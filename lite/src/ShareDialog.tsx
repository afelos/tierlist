import { useEffect, useMemo, useState } from 'react'
import { Dialog } from '../../src/Dialog.tsx'
import { shareFile, shareLink } from './share.ts'
import { settings } from './store.ts'
import type { LiteList } from './types.ts'

export function ShareDialog({ list, onRanking, onClose }: { list: LiteList; onRanking: () => void; onClose: () => void }) {
  const [link, setLink] = useState<string | null>()
  const [file, setFile] = useState<File>()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let stale = false
    shareLink(list, settings.name).then(async (made) => {
      if (stale) return
      setLink(made ?? null)
      if (!made) {
        const f = await shareFile(list, settings.name)
        if (!stale) setFile(f)
      }
    })
    return () => {
      stale = true
    }
  }, [list])

  const fileUrl = useMemo(() => (file ? URL.createObjectURL(file) : undefined), [file])
  useEffect(() => () => {
    if (fileUrl) URL.revokeObjectURL(fileUrl)
  }, [fileUrl])

  async function sendLink() {
    if (!link) return
    const data = { title: list.title, text: `Make your own ranking: ${list.title}`, url: link }
    if (navigator.canShare?.(data)) return navigator.share(data).catch(() => undefined)
    await navigator.clipboard.writeText(link)
    setCopied(true)
  }

  return (
    <Dialog title="Share" onClose={onClose}>
      <div className="stack">
        <section className="stack tight">
          <strong>Send this template</strong>
          <p className="muted small">They get the same items and pictures to rank their own way. No account or key needed.</p>
          {link === undefined && <p className="muted">Preparing…</p>}
          {link && (
            <>
              <button className="primary" onClick={sendLink}>Send link</button>
              {copied && <p className="small">Link copied. Paste it in a chat.</p>}
            </>
          )}
          {link === null && file && (
            <>
              <p className="small">This list is too big for a link, so it goes as a small file. They open it from the app's home screen.</p>
              {navigator.canShare?.({ files: [file] }) ? (
                <button className="primary" onClick={() => navigator.share({ files: [file], title: list.title }).catch(() => undefined)}>Send file</button>
              ) : (
                <a className="button primary" href={fileUrl} download={file.name}>Download file</a>
              )}
            </>
          )}
        </section>
        <section className="stack tight">
          <strong>Share your ranking</strong>
          <p className="muted small">As pictures, for chats and stories.</p>
          <button onClick={onRanking}>Make ranking pictures</button>
        </section>
      </div>
    </Dialog>
  )
}
