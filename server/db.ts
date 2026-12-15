import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Board, Friend, Template } from '../shared/types.ts'
import { config } from './config.ts'

mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(path.join(config.dataDir, 'app.db'))
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 3000;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL, invite TEXT UNIQUE NOT NULL,
    spend_limit REAL NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS revisions (
    n INTEGER PRIMARY KEY, template_id TEXT NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS boards (
    template_id TEXT NOT NULL, user_id TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (template_id, user_id));
  CREATE TABLE IF NOT EXISTS usage (user_id TEXT NOT NULL, cost REAL NOT NULL, at INTEGER NOT NULL);
`)

export type User = { id: string; name: string; admin: boolean; revoked: boolean; limit: number }

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const newId = () => randomBytes(8).toString('hex')
const secret = () => randomBytes(18).toString('base64url')
const monthStart = () => {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
}
const toUser = (r: any): User => ({
  id: r.id, name: r.name, admin: !!r.admin, revoked: !!r.revoked, limit: r.spend_limit,
})

export const users = {
  create(name: string, admin: boolean) {
    const id = newId()
    const code = secret()
    db.prepare('INSERT INTO users (id, name, admin, invite, spend_limit) VALUES (?, ?, ?, ?, ?)')
      .run(id, name, admin ? 1 : 0, hash(code), admin ? config.monthlyLimit : config.friendLimit)
    return { id, code }
  },
  login(code: string) {
    const row: any = db.prepare('SELECT id FROM users WHERE invite = ? AND revoked = 0').get(hash(code))
    if (!row) return undefined
    const token = secret()
    db.prepare('INSERT INTO sessions VALUES (?, ?)').run(hash(token), row.id)
    return token
  },
  bySession(token: string) {
    const row = db.prepare(
      'SELECT u.* FROM users u JOIN sessions s ON s.user_id = u.id WHERE s.hash = ? AND u.revoked = 0',
    ).get(hash(token))
    return row ? toUser(row) : undefined
  },
  logout(token: string) {
    db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash(token))
  },
  revoke(id: string) {
    db.prepare('UPDATE users SET revoked = 1 WHERE id = ? AND admin = 0').run(id)
  },
  setLimit(id: string, limit: number) {
    db.prepare('UPDATE users SET spend_limit = ? WHERE id = ?').run(limit, id)
  },
  list(): Friend[] {
    return db.prepare('SELECT * FROM users ORDER BY admin DESC, name').all()
      .map(toUser).map((u) => ({ ...u, spent: usage.spent(u.id) }))
  },
}

export const usage = {
  add(userId: string, cost: number) {
    db.prepare('INSERT INTO usage VALUES (?, ?, ?)').run(userId, cost, Date.now())
  },
  spent(userId?: string): number {
    const row: any = userId
      ? db.prepare('SELECT COALESCE(SUM(cost), 0) v FROM usage WHERE at >= ? AND user_id = ?').get(monthStart(), userId)
      : db.prepare('SELECT COALESCE(SUM(cost), 0) v FROM usage WHERE at >= ?').get(monthStart())
    return row.v
  },
}

export const templates = {
  get(id: string): Template | undefined {
    const row: any = db.prepare('SELECT body FROM templates WHERE id = ?').get(id)
    return row ? JSON.parse(row.body) : undefined
  },
  all(): Template[] {
    return db.prepare('SELECT body FROM templates ORDER BY updated DESC').all().map((r: any) => JSON.parse(r.body))
  },
  save(t: Template) {
    t.updatedAt = Date.now()
    db.prepare('INSERT OR REPLACE INTO templates VALUES (?, ?, ?)').run(t.id, t.updatedAt, JSON.stringify(t))
  },
  remove(id: string) {
    for (const table of ['revisions', 'boards']) db.prepare(`DELETE FROM ${table} WHERE template_id = ?`).run(id)
    db.prepare('DELETE FROM templates WHERE id = ?').run(id)
  },
  snapshot(t: Template) {
    db.prepare('INSERT INTO revisions (template_id, body) VALUES (?, ?)').run(t.id, JSON.stringify(t))
    db.prepare(`DELETE FROM revisions WHERE template_id = ? AND n NOT IN
      (SELECT n FROM revisions WHERE template_id = ? ORDER BY n DESC LIMIT 20)`).run(t.id, t.id)
  },
  canUndo(id: string) {
    return !!db.prepare('SELECT 1 FROM revisions WHERE template_id = ? LIMIT 1').get(id)
  },
  undo(id: string): Template | undefined {
    const row: any = db.prepare('SELECT n, body FROM revisions WHERE template_id = ? ORDER BY n DESC LIMIT 1').get(id)
    if (!row) return undefined
    const current = templates.get(id)
    const restored: Template = JSON.parse(row.body)
    // Ids are never reused, otherwise an undo could hand one item's ranking to another.
    restored.nextItem = Math.max(restored.nextItem, current?.nextItem ?? 0)
    db.prepare('DELETE FROM revisions WHERE n = ?').run(row.n)
    templates.save(restored)
    return restored
  },
}

export const boards = {
  get(templateId: string, userId: string): Board {
    const row: any = db.prepare('SELECT body FROM boards WHERE template_id = ? AND user_id = ?').get(templateId, userId)
    return row ? JSON.parse(row.body) : { rows: {}, updatedAt: 0 }
  },
  save(templateId: string, userId: string, board: Board) {
    if (boards.get(templateId, userId).updatedAt > board.updatedAt) return
    db.prepare('INSERT OR REPLACE INTO boards VALUES (?, ?, ?)').run(templateId, userId, JSON.stringify(board))
  },
}
