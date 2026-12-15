import { config } from './config.ts'
import { users } from './db.ts'

const admin = process.argv.includes('--admin')
const name = process.argv.slice(2).filter((arg) => arg !== '--admin').join(' ').trim()
if (!name) {
  console.error('Usage: npm run invite -- "Name" [--admin]')
  process.exit(1)
}
console.log(`${config.publicUrl}/#invite=${users.create(name, admin).code}`)
