import { useEffect, useState } from 'react'
import { Home } from './Home.tsx'
import { ListScreen } from './ListScreen.tsx'
import { Settings } from './Settings.tsx'
import { SharedScreen } from './SharedScreen.tsx'

function useHash() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    addEventListener('hashchange', update)
    return () => removeEventListener('hashchange', update)
  }, [])
  return hash
}

export function App() {
  const hash = useHash()
  const list = hash.match(/^#\/l\/(\w+)/)?.[1]
  if (list) return <ListScreen key={list} id={list} />
  const shared = hash.match(/^#\/s\/([\w-]+)/)?.[1]
  if (shared) return <SharedScreen key={shared} data={shared} />
  if (hash === '#/settings') return <Settings />
  return <Home />
}
