import { knownLimit, resetTime, usageToday } from './store.ts'
import type { LiteList } from './types.ts'

export function duration(seconds: number) {
  if (seconds < 60) return `${seconds} s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return s ? `${m} min ${s} s` : `${m} min`
}

export const tokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString())

const requests = (n: number) => `${n} AI request${n === 1 ? '' : 's'}`

export function describeStats(stats: NonNullable<LiteList['stats']>) {
  const made = `made in ${duration(stats.seconds)} with ${requests(stats.requests)} (${tokens(stats.tokens)} tokens)`
  const f = stats.fixes
  if (!f?.count) return made
  return `${made}; ${f.count} fix${f.count === 1 ? '' : 'es'} used ${requests(f.requests)} (${tokens(f.tokens)} tokens)`
}

/** One line about today's AI use, with the daily limit when Google has told us what it is. */
export function todayLine() {
  const today = usageToday()
  if (!today.calls) return 'No AI requests used today.'
  const limits = Object.entries(today.models).flatMap(([model, use]) => {
    const limit = knownLimit(model)
    return limit ? [`${use.calls} of ${limit} on ${model}`] : []
  })
  return `AI used today: ${today.calls} request${today.calls === 1 ? '' : 's'}, ${tokens(today.tokens)} tokens${limits.length ? ` (${limits.join(', ')})` : ''}. Resets at ${resetTime().label}.`
}
