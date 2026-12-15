import { useState } from 'react'
import { Dialog } from '../../src/Dialog.tsx'
import { edit } from './build.ts'
import { save, saveUpload } from './pictures.ts'
import type { LiteItem, LiteList } from './types.ts'

type Props = {
  list: LiteList
  item: LiteItem
  pictureOf: (item: LiteItem) => string | undefined
  onClose: () => void
  onAskAI?: () => void
}

export function ItemSheet({ list, item, pictureOf, onClose, onAskAI }: Props) {
  const [name, setName] = useState(item.name)
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const others = item.alts.filter((a) => a !== item.src && !item.rejected.includes(a)).slice(0, 8)

  async function change(work: (target: LiteItem) => void | Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await edit(list.id, async (l) => {
        const target = l.items.find((i) => i.id === item.id)
        if (target) await work(target)
      })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function usePicture(src: string) {
    const result = await save(src)
    if (result === 'failed') throw new Error("That picture didn't load.")
    await change((target) => {
      if (target.src && target.src !== src) target.rejected.push(target.src)
      target.src = src
      target.pic = result === 'remote' ? undefined : result
      if (!target.alts.includes(src)) target.alts.unshift(src)
    })
  }

  async function upload(file?: File) {
    if (!file) return
    try {
      const key = await saveUpload(file)
      await change((target) => {
        target.pic = key
        target.src = undefined
      })
    } catch {
      setError("That photo couldn't be used.")
    }
  }

  const picture = pictureOf(item)

  return (
    <Dialog title={item.name} onClose={onClose}>
      <fieldset className="stack" disabled={busy}>
        {picture ? <img className="large" src={picture} alt={item.name} referrerPolicy="no-referrer" /> : <p className="muted">No picture.</p>}

        {others.length > 0 && (
          <div className="stack tight">
            <span className="muted small">Other pictures found</span>
            <div className="alts">
              {others.map((src) => (
                <button key={src} className="alt" onClick={() => usePicture(src).catch((e) => setError(e.message))} aria-label="Use this picture">
                  <img src={src} alt="" referrerPolicy="no-referrer" loading="lazy" />
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="inline">
          <label className="button file-button grow">
            Use a photo from this phone
            <input type="file" accept="image/*" onChange={(e) => upload(e.target.files?.[0])} />
          </label>
          {picture && <button onClick={() => change((t) => {
            if (t.src) t.rejected.push(t.src)
            t.src = undefined
            t.pic = undefined
          })}>No picture</button>}
        </div>

        <form className="inline" onSubmit={(e) => {
          e.preventDefault()
          if (!/^https:\/\/\S+$/.test(link.trim())) return setError('Paste a link that starts with https://')
          usePicture(link.trim()).then(() => setLink(''), (err) => setError(err.message))
        }}>
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Or paste a picture link" aria-label="Picture link" inputMode="url" />
          <button disabled={!link.trim()}>Use</button>
        </form>

        <form className="inline" onSubmit={(e) => { e.preventDefault(); void change((t) => { t.name = name.trim() }) }}>
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-label="Name" />
          <button disabled={!name.trim() || name === item.name}>Rename</button>
        </form>

        <div className="inline">
          {onAskAI && <button className="primary grow" onClick={onAskAI}>Ask AI to fix it</button>}
          <button className="danger" onClick={async () => {
            await edit(list.id, (l) => {
              l.items = l.items.filter((i) => i.id !== item.id)
            })
            onClose()
          }}>Remove</button>
        </div>

        {item.page && (
          <a className="muted small" href={item.page} target="_blank" rel="noreferrer">Source: {new URL(item.page).host}</a>
        )}
        {error && <p className="error">{error}</p>}
      </fieldset>
    </Dialog>
  )
}
