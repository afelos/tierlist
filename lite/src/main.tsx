import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/lilita-one/latin.css'
import '@fontsource-variable/nunito/index.css'
import '../../src/styles.css'
import { App } from './App.tsx'
import './lite.css'
import './paper.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(console.error)
}
// Ask the browser not to clear saved lists when the phone is low on space.
navigator.storage?.persist?.().catch(() => undefined)
