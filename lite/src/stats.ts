import { knownLimit, resetTime, usageToday } from './store.ts'

export function duration(seconds: number) {
  if (seconds < 60) return `${seconds} s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return s ? `${m} min ${s} s` : `${m} min`
}

export const tokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString())

export function describeStats(stats: { requests: number; tokens: number; seconds: number }) {
  return `made in ${duration(stats.seconds)} with ${stats.requests} AI request${stats.requests === 1 ? '' : 's'} (${tokens(stats.tokens)} tokens)`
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
