// The whole app works offline once opened: its files come from this cache, and lists and pictures live in IndexedDB.
const SHELL = 'lite-shell-v2'
const scope = new URL(self.registration.scope)

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL)
    const page = await fetch(scope, { cache: 'no-cache' })
    const html = await page.clone().text()
    await cache.put(scope, page)
    const assets = [...html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)].map((match) => new URL(match[1], scope).href)
    await cache.addAll([...new Set(assets)])
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== SHELL) await caches.delete(name)
    await self.clients.claim()
  })())
})

async function networkFirst(request, key) {
  const cache = await caches.open(SHELL)
  try {
    const response = await fetch(request)
    if (response.ok) await cache.put(key, response.clone())
    return response
  } catch (error) {
    const cached = await cache.match(key, { ignoreVary: true, ignoreSearch: true })
    if (cached) return cached
    throw error
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL)
  const cached = await cache.match(request)
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok) await cache.put(request, response.clone())
  return response
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  // Only the app's own files. The AI and picture sites are always asked directly.
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return
  if (request.mode === 'navigate') event.respondWith(networkFirst(request, scope.href))
  else if (url.pathname.startsWith(`${scope.pathname}assets/`)) event.respondWith(cacheFirst(request))
  else event.respondWith(networkFirst(request, request))
})
