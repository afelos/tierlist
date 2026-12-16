import { countCall, learnLimit, learnMinuteLimit, minuteLimit, pacificDay, resetTime, settings } from './store.ts'
import { within } from './signals.ts'

/**
 * Free models, best first. Each has its own daily limit, so when one runs out the next one takes over.
 * The list is checked against what the key can actually use.
 */
export const PREFERRED = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-flash-latest',
]

// Tests point this at a fake server. A link can't change it.
const base = () => localStorage.getItem('gemini-base') ?? 'https://generativelanguage.googleapis.com'

export class AIError extends Error {
  kind: 'key' | 'quota' | 'blocked' | 'network' | 'other'
  constructor(kind: AIError['kind'], message: string) {
    super(message)
    this.kind = kind
  }
}

export type Part = { text: string } | { inlineData: { mimeType: string; data: string } }

export type Ask = {
  system: string
  parts: Part[]
  /** Gemini's schema format (OpenAPI subset). */
  schema?: object
  /** Lets the model read the web pages whose URLs are in the prompt. */
  readUrls?: boolean
  maxTokens?: number
  signal?: AbortSignal
  /** Progress messages, such as waiting for a per-minute limit. */
  onWait?: (message: string) => void
  /** Told about every request made, for the list's statistics. */
  onUsage?: (tokens: number) => void
  /** The answer so far, as it arrives. */
  onText?: (text: string) => void
}

export type Answer<T> = { value: T; truncated: boolean; model: string; read: string[] }

/**
 * Answers arrive as a stream, so progress shows and a stuck request is told apart from a long answer: the app gives up
 * only when Google sends nothing for a while. Reading web pages and thinking happen before the first part arrives.
 */
const FIRST_PART = 150_000
const BETWEEN_PARTS = 90_000
const WHOLE_ANSWER = 12 * 60_000
// Tests shorten the waits for silence. A link can't change them.
const quiet = (normal: number) => Number(localStorage.getItem('test:quiet-ms')) || normal

/** Google sent nothing for too long. */
class Stalled extends Error {
  constructor() {
    super('stalled')
  }
}

type Reply = { status: number; data: any }

async function call(model: string, body: object, signal?: AbortSignal, onText?: (text: string) => void): Promise<Reply> {
  const silence = new AbortController()
  let timer = setTimeout(() => silence.abort(new Stalled()), quiet(FIRST_PART))
  const heard = () => {
    clearTimeout(timer)
    timer = setTimeout(() => silence.abort(new Stalled()), quiet(BETWEEN_PARTS))
  }
  const failed = (error: unknown): never => {
    if (signal?.aborted) throw error
    if (silence.signal.aborted || (error as Error)?.name === 'TimeoutError') throw new Stalled()
    throw new AIError('network', "Couldn't reach the AI. Check the internet connection.")
  }
  try {
    let response: Response
    try {
      response = await fetch(`${base()}/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': settings.key },
        body: JSON.stringify(body),
        signal: within(WHOLE_ANSWER, signal, silence.signal),
      })
    } catch (error) {
      return failed(error)
    }
    if (!response.ok || !response.body) {
      const data = await response.json().catch(() => ({}))
      return { status: response.status, data }
    }
    // Server-sent events: each "data:" line is part of the answer. They're merged into one answer.
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    let text = ''
    const merged: any = { candidates: [{ content: { parts: [] } }] }
    const take = (chunk: any) => {
      if (chunk.error) {
        merged.error = chunk.error
        return
      }
      const candidate = chunk.candidates?.[0]
      for (const part of candidate?.content?.parts ?? []) {
        if (!part.thought && typeof part.text === 'string') text += part.text
      }
      if (candidate?.finishReason) merged.candidates[0].finishReason = candidate.finishReason
      if (candidate?.urlContextMetadata) merged.candidates[0].urlContextMetadata = candidate.urlContextMetadata
      if (chunk.usageMetadata) merged.usageMetadata = chunk.usageMetadata
      if (chunk.promptFeedback) merged.promptFeedback = chunk.promptFeedback
    }
    for (;;) {
      let next: ReadableStreamReadResult<string>
      try {
        next = await reader.read()
      } catch (error) {
        return failed(error)
      }
      if (next.done) break
      heard()
      buffer += next.value
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop() ?? ''
      for (const event of events) {
        const json = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('')
        if (!json) continue
        try {
          take(JSON.parse(json))
        } catch {
          // a malformed event; the answer is checked as a whole
        }
      }
      onText?.(text)
    }
    if (merged.error) return { status: Number(merged.error.code) || 500, data: { error: merged.error } }
    merged.candidates[0].content.parts.push({ text })
    if (!text && !merged.candidates[0].finishReason && !merged.promptFeedback) merged.candidates = []
    return { status: 200, data: merged }
  } finally {
    clearTimeout(timer)
  }
}

type Failure = { status: number; message: string; daily: boolean; retryAfter: number; limit?: number }

function failure(status: number, data: any): Failure {
  const error = data?.error ?? {}
  const details: any[] = error.details ?? []
  const quotaIds = details.flatMap((d) => d.violations ?? []).map((v: any) => `${v.quotaId ?? ''} ${v.quotaMetric ?? ''}`).join(' ')
  const delay = details.find((d) => d.retryDelay)?.retryDelay as string | undefined
  return {
    status,
    message: String(error.message ?? ''),
    daily: /per ?day|PerDay|daily/i.test(`${quotaIds} ${error.message ?? ''}`),
    retryAfter: delay ? Math.ceil(parseFloat(delay)) : 20,
    limit: (() => {
      const match = String(error.message ?? '').match(/limit: (\d+)/)
      return match ? Number(match[1]) : undefined
    })(),
  }
}

const exhaustedKey = (model: string) => `exhausted:${model}:${pacificDay()}`

/** Recent request times per model, to stay under the per-minute limit instead of being refused. */
const recent = new Map<string, number[]>()

async function pace(model: string, signal?: AbortSignal, onWait?: (message: string) => void) {
  const limit = minuteLimit(model)
  for (;;) {
    const now = Date.now()
    const times = (recent.get(model) ?? []).filter((t) => now - t < 60_000)
    recent.set(model, times)
    if (times.length < limit) {
      times.push(now)
      return
    }
    const wait = times[0]! + 60_500 - now
    onWait?.(`Waiting ${Math.ceil(wait / 1000)}s: the free plan allows ${limit} AI requests a minute`)
    await sleep(wait, signal)
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })

/** Models this key can use, in our order of preference. */
export async function availableModels(): Promise<string[]> {
  const cached = sessionStorage.getItem('models')
  if (cached) return JSON.parse(cached)
  let response: Response
  try {
    response = await fetch(`${base()}/v1beta/models?pageSize=1000`, { headers: { 'x-goog-api-key': settings.key } })
  } catch {
    throw new AIError('network', "Couldn't reach Google. Check the internet connection.")
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw keyError(failure(response.status, data))
  const names = new Set<string>(
    (data.models ?? [])
      .filter((m: any) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m: any) => String(m.name).replace(/^models\//, '')),
  )
  const models = PREFERRED.filter((m) => names.has(m))
  // A newer flash model we don't know yet is still better than nothing.
  if (!models.length) models.push(...[...names].filter((n) => /^gemini-[\d.]+-flash/.test(n) && !/image|tts|live|audio/.test(n)).sort().reverse())
  sessionStorage.setItem('models', JSON.stringify(models))
  return models
}

function keyError(f: Failure) {
  if (f.status === 400 && /api key/i.test(f.message)) return new AIError('key', 'That key was not accepted. Check it in Settings.')
  if (f.status === 401 || f.status === 403) return new AIError('key', 'That key was not accepted. Check it in Settings.')
  return new AIError('other', f.message || `The AI service answered with an error (${f.status}).`)
}

/** Asks Gemini for JSON, trying the next free model when one runs out of its daily limit. */
export async function ask<T>(request: Ask): Promise<Answer<T>> {
  if (!settings.key) throw new AIError('key', 'Add your Gemini key in Settings first.')
  const chosen = settings.model
  const models = chosen ? [chosen] : await availableModels()
  if (!models.length) throw new AIError('key', "This key can't use any of the free Gemini models.")

  // Models out of free requests are skipped (for good if they have none, else until the reset). One that was
  // overloaded in the last few minutes is tried last, since high demand tends to last a while.
  const usable = models.filter((m) => chosen || (!localStorage.getItem(exhaustedKey(m)) && !localStorage.getItem(`nofree:${m}`)))
  const order = [...usable.filter((m) => !busyLately(m)), ...usable.filter(busyLately)]
  let lastQuota = usable.length < models.length
  let said: string | undefined
  let overloaded = false
  for (const [n, model] of order.entries()) {
    const next = order[n + 1]
    try {
      return await askModel<T>(model, request, !!next)
    } catch (error) {
      if (!(error instanceof Skip)) throw error
      lastQuota ||= error.quota
      said = error.said ?? said
      overloaded ||= error.overloaded
      if (error.quota) localStorage.setItem(exhaustedKey(model), '1')
      if (next) request.onWait?.(`${error.overloaded ? `${model} is overloaded. ` : ''}Trying another free model (${next})`)
    }
  }
  if (said && overloaded) {
    throw new AIError('other', `Google's free AI is in high demand right now (${said}). Nothing is lost: try again in a few minutes.`)
  }
  if (said) {
    throw new AIError('other', `Google's AI isn't answering properly right now (${said}). Try again in a few minutes.`)
  }
  if (lastQuota) {
    const reset = resetTime()
    throw new AIError('quota', `The free AI limit for today is used up. It resets at ${reset.label} (in about ${reset.hours} hours).`)
  }
  throw new AIError('other', 'The AI is not available right now. Try again in a few minutes.')
}

/** Options a model has refused before, so they aren't sent again. */
type Quirks = { noThinking?: boolean; noSchema?: boolean; noSchemaWithTools?: boolean; noTools?: boolean; maxTokens?: number }

/** This model can't answer now; try the next one. */
class Skip extends Error {
  quota: boolean
  /** What Google said, for the message if every model fails. */
  said?: string
  /** The model is in high demand. */
  overloaded: boolean
  constructor(quota: boolean, said?: string, overloaded = false) {
    super('skip')
    this.quota = quota
    this.said = said
    this.overloaded = overloaded
  }
}

const firstSentence = (text: string) => {
  const sentence = text.match(/^.*?[.!?](\s|$)/)?.[0].trim() ?? text
  return sentence.length > 90 ? `${sentence.slice(0, 87)}…` : sentence
}

/** Ways an answer ends when the AI's tools (page reading) went wrong. */
const TOOL_TROUBLE = /TOO_MANY_TOOL_CALLS|MALFORMED_FUNCTION_CALL|UNEXPECTED_TOOL_CALL/

const BUSY_FOR = 10 * 60_000
const busyLately = (model: string) => Date.now() - Number(localStorage.getItem(`busy:${model}`) ?? 0) < BUSY_FOR
// Tests shorten the waits after server errors. A link can't change them.
const waitScale = () => Number(localStorage.getItem('test:wait-scale')) || 1

async function askModel<T>(model: string, request: Ask, hasOthers = false): Promise<Answer<T>> {
  // Some models reject some options. Each one is dropped if the model complains about it, and remembered,
  // because refused requests still count against the free limits.
  const quirks: Quirks = JSON.parse(localStorage.getItem(`quirks:${model}`) ?? '{}')
  const remember = (patch: Quirks) => {
    Object.assign(quirks, patch)
    localStorage.setItem(`quirks:${model}`, JSON.stringify(quirks))
  }
  let thinking = !quirks.noThinking
  let tools = !!request.readUrls && !quirks.noTools
  let schema = !!request.schema && !quirks.noSchema && !(tools && quirks.noSchemaWithTools)
  let maxTokens = Math.min(request.maxTokens ?? 32768, quirks.maxTokens ?? Infinity)
  let busy = 0
  let stalls = 0
  for (let attempt = 0; attempt < 8; attempt++) {
    const instructions = schema || !request.schema
      ? request.system
      : `${request.system}\n\nReply with one JSON object only, no other text, matching this schema:\n${JSON.stringify(request.schema)}`
    const body = {
      systemInstruction: { parts: [{ text: instructions }] },
      contents: [{ role: 'user', parts: request.parts }],
      tools: tools ? [{ urlContext: {} }] : undefined,
      generationConfig: {
        maxOutputTokens: maxTokens,
        ...(thinking ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
        ...(schema ? { responseMimeType: 'application/json', responseSchema: request.schema } : {}),
      },
    }
    await pace(model, request.signal, request.onWait)
    let reply: Reply
    try {
      reply = await call(model, body, request.signal, request.onText)
    } catch (error) {
      if (!(error instanceof Stalled)) throw error
      // Most often Google's page reader is stuck on a site; without reading pages the AI uses what it knows.
      if (++stalls > 1 || !tools) throw new Skip(false, 'no answer for minutes')
      tools = false
      request.onWait?.("Google's AI went quiet. Trying again without reading web pages")
      continue
    }
    const { status, data } = reply
    const tokens = Number(data?.usageMetadata?.totalTokenCount) || 0
    // Refused requests don't count against Google's limits, so only answered ones are counted.
    if (status === 200) {
      countCall(model, tokens)
      request.onUsage?.(tokens)
      // The AI wandered off reading page after page (TOO_MANY_TOOL_CALLS) and never answered. Asked again without
      // reading pages, it answers from what it knows and what the app put in the request.
      const candidate = data?.candidates?.[0]
      const answered = (candidate?.content?.parts ?? []).some((p: any) => !p.thought && p.text?.trim())
      if (tools && !answered && TOOL_TROUBLE.test(String(candidate?.finishReason ?? ''))) {
        tools = false
        request.onWait?.('The AI got lost reading web pages. Asking again without them')
        continue
      }
      return parseAnswer<T>(model, data, !!request.schema)
    }

    const f = failure(status, data)
    if (status === 429 && f.limit) (f.daily ? learnLimit : learnMinuteLimit)(model, f.limit)
    if (status === 429 && f.limit === 0) localStorage.setItem(`nofree:${model}`, '1')
    if (status === 404) throw new Skip(false)
    if (status === 429) {
      if (f.daily || f.retryAfter > 90) throw new Skip(true)
      request.onWait?.(`Waiting ${f.retryAfter}s for the free per-minute limit`)
      await sleep(f.retryAfter * 1000 + 500, request.signal)
      continue
    }
    if (status >= 500) {
      const said = `${status}${f.message ? `: ${firstSentence(f.message)}` : ''}`
      // Overloaded ("high demand"): Google advises waiting longer or using another model. Another free model has its
      // own capacity, so that's tried at once; with none, the waits are long.
      if (status === 503 || /overload|high demand|capacity|unavailable/i.test(f.message)) {
        localStorage.setItem(`busy:${model}`, String(Date.now()))
        if (hasOthers || ++busy > 3) throw new Skip(false, said, true)
        const wait = [10, 30, 60][busy - 1]!
        request.onWait?.(`Google's free AI is in high demand (${said}). Trying again in ${wait}s, ${busy} of 3`)
        await sleep(wait * 1000 * waitScale(), request.signal)
        continue
      }
      // Other server errors. Reading web pages is a common cause, so the second retry goes without it.
      if (++busy > 2) throw new Skip(false, said)
      if (busy === 2 && tools) tools = false
      const wait = busy === 1 ? 5 : 15
      request.onWait?.(`Google's AI had a problem (${said}). Trying again in ${wait}s, ${busy} of 2${tools ? '' : ', without reading pages'}`)
      await sleep(wait * 1000 * waitScale(), request.signal)
      continue
    }
    if (status === 400 && thinking && /think/i.test(f.message)) {
      thinking = false
      remember({ noThinking: true })
      continue
    }
    if (status === 400 && maxTokens > 8192 && /output.?tokens/i.test(f.message)) {
      maxTokens = 8192
      remember({ maxTokens })
      continue
    }
    if (status === 400 && schema && /schema|mime|json/i.test(f.message)) {
      schema = false
      remember(tools ? { noSchemaWithTools: true } : { noSchema: true })
      continue
    }
    if (status === 400 && tools && /tool|url.?context/i.test(f.message)) {
      // Without page reading the AI works from what it knows, which is still worth having.
      tools = false
      remember({ noTools: true })
      continue
    }
    if (status === 400 && /not (supported|found)|unsupported model/i.test(f.message)) throw new Skip(false)
    throw keyError(f)
  }
  throw new Skip(false)
}

function parseAnswer<T>(model: string, data: any, json: boolean): Answer<T> {
  const candidate = data.candidates?.[0]
  if (!candidate) {
    const reason = data.promptFeedback?.blockReason
    throw new AIError('blocked', reason ? `The AI refused this request (${reason}).` : 'The AI gave no answer.')
  }
  const text = (candidate.content?.parts ?? [])
    .filter((p: any) => !p.thought && typeof p.text === 'string')
    .map((p: any) => p.text)
    .join('')
  const truncated = candidate.finishReason === 'MAX_TOKENS'
  if (!text && candidate.finishReason && !['STOP', 'MAX_TOKENS'].includes(candidate.finishReason)) {
    const why = TOOL_TROUBLE.test(candidate.finishReason) ? ': it got lost reading web pages. Try again, or ask for less at once' : ''
    throw new AIError('blocked', `The AI stopped without an answer (${candidate.finishReason})${why}.`)
  }
  const read = (candidate.urlContextMetadata?.urlMetadata ?? [])
    .filter((u: any) => /SUCCESS/.test(u.urlRetrievalStatus ?? ''))
    .map((u: any) => String(u.retrievedUrl))
  if (!json) return { value: text as T, truncated, model, read }
  const value = parseJson(text)
  if (value === undefined) throw new AIError('other', "The AI's answer was cut off or malformed. Try again.")
  return { value: value as T, truncated, model, read }
}

/** Parses JSON from a model, including fenced JSON and answers cut off part way through a list. */
export function parseJson(text: string): unknown {
  const start = text.search(/[[{]/)
  if (start < 0) return undefined
  const body = text.slice(start).replace(/```\s*$/, '').trim()
  try {
    return JSON.parse(body)
  } catch {
    return salvage(body)
  }
}

/** Cuts a truncated JSON document back to its last complete list entry and closes it. */
function salvage(text: string): unknown {
  const stack: string[] = []
  let inString = false
  let escaped = false
  const cuts: { at: number; closers: string }[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '{') stack.push('}')
    else if (c === '[') stack.push(']')
    else if (c === '}' || c === ']') stack.pop()
    else if (c === ',' && stack.at(-1) === ']') cuts.push({ at: i, closers: [...stack].reverse().join('') })
  }
  for (const cut of cuts.reverse()) {
    try {
      return JSON.parse(text.slice(0, cut.at) + cut.closers)
    } catch {
      // try an earlier cut
    }
  }
  return undefined
}
