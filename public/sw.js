// Finished lists keep working offline: app shell, their data, and their pictures.
const SHELL = 'shell-v1'
const DATA = 'data-v1'
const IMAGES = 'images-v1'

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL)
    const page = await fetch('/', { cache: 'no-cache' })
    const html = await page.clone().text()
    await cache.put('/', page)
    const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1])
    await cache.addAll([...new Set(assets)])
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

async function cacheFirst(request, name) {
  const cache = await caches.open(name)
  const cached = await cache.match(request, { ignoreVary: true })
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok) await cache.put(request, response.clone())
  return response
}

async function networkFirst(request, name, key = request) {
  const cache = await caches.open(name)
  try {
    const response = await fetch(request)
    if (response.ok) await cache.put(key, response.clone())
    return response
  } catch (error) {
    const cached = await cache.match(key, { ignoreVary: true })
    if (cached) return cached
    throw error
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/img/')) event.respondWith(cacheFirst(request, IMAGES))
  else if (url.pathname.startsWith('/api/')) {
    if (!url.pathname.startsWith('/api/friends')) event.respondWith(networkFirst(request, DATA))
  } else if (request.mode === 'navigate') event.respondWith(networkFirst(request, SHELL, '/'))
  else if (url.pathname.startsWith('/assets/')) event.respondWith(cacheFirst(request, SHELL))
  else event.respondWith(networkFirst(request, SHELL))
})
