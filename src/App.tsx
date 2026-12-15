import { useCallback, useEffect, useState } from 'react'
import type { Me } from '../shared/types.ts'
import { api, ApiError } from './api.ts'
import { Friends } from './Friends.tsx'
import { Home } from './Home.tsx'
import { Login } from './Login.tsx'
import { TemplateScreen } from './TemplateScreen.tsx'

function useHash() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    addEventListener('hashchange', update)
    return () => removeEventListener('hashchange', update)
  }, [])
  return hash
}

// Read once, then take it out of the address bar and history.
let invite = location.hash.match(/^#invite=([\w-]+)/)?.[1]
if (invite) history.replaceState(null, '', '/')

export function App() {
  const hash = useHash()
  const [me, setMe] = useState<Me | null>()
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      setMe(await api<Me>('/me'))
      setError('')
    } catch (e) {
      if ((e as ApiError).status === 401) setMe(null)
      else setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    const code = invite
    invite = undefined
    if (code) {
      api('/login', { code }).catch((e) => setError(e.message)).finally(refresh)
    } else void refresh()
  }, [refresh])

  useEffect(() => {
    // An invite pasted into a tab that already has the app open.
    const code = hash.match(/^#invite=([\w-]+)/)?.[1]
    if (!code) return
    history.replaceState(null, '', '/')
    api('/login', { code }).then(refresh, (e) => setError(e.message))
  }, [hash, refresh])

  if (me === undefined) return <div className="center muted">{error || 'Loading…'}</div>
  if (me === null) return <Login initialError={error} onDone={refresh} />

  const id = hash.match(/^#\/l\/(\w+)/)?.[1]
  if (id) return <TemplateScreen key={id} id={id} me={me} />
  if (hash === '#/friends' && me.admin) return <Friends />
  return <Home me={me} onLogout={() => setMe(null)} />
}
