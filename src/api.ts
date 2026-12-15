export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function api<T = { ok: true }>(path: string, body?: unknown, method?: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', 'x-tierlist': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError("You're offline.", 0)
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new ApiError(data.error ?? 'Something went wrong.', response.status)
  return data
}

export async function forgetEverything() {
  if ('caches' in window) {
    await Promise.all(['data-v1', 'images-v1'].map((name) => caches.delete(name)))
  }
  for (const key of Object.keys(localStorage)) if (key.startsWith('board:')) localStorage.removeItem(key)
}
