import path from 'node:path'

function num(name: string, fallback: number) {
  const value = Number(process.env[name] || fallback)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`)
  return value
}

const port = num('PORT', 8787)

export const config = {
  port,
  host: process.env.HOST || '127.0.0.1',
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  dataDir: path.resolve(process.env.DATA_DIR || './data'),
  model: process.env.MODEL || 'claude-opus-5-5',
  monthlyLimit: num('MONTHLY_LIMIT', 95),
  friendLimit: num('FRIEND_MONTHLY_LIMIT', 10),
  jobLimit: num('JOB_LIMIT', 3),
  maxItems: 500,
  // Deliberately generic: no personal contact details are sent to the sites we read.
  userAgent: process.env.USER_AGENT || 'TierListMaker/0.1 (private hobby app)',
}
