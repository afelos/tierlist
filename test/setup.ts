import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'tierlist-test-'))
process.env.PUBLIC_URL = 'http://localhost:8787'
process.env.MONTHLY_LIMIT = '20'
process.env.FRIEND_MONTHLY_LIMIT = '4'
process.env.JOB_LIMIT = '3'
